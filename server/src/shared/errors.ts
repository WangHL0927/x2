import { errorCodes } from './error-codes.ts';
import type { ErrorReason } from './error-codes.ts';

export type FieldError = { field: string; reason: 'required' | 'unsupported' | 'empty_patch' | 'invalid'; message?: string };

export class ApiError extends Error {
  readonly status: (typeof errorCodes)[ErrorReason]['status'];
  readonly body: {
    code: number;
    message: string;
    details: {
      reason: ErrorReason;
      fields?: FieldError[];
      context?: Record<string, unknown>;
      retry_after_seconds?: number;
    };
  };

  constructor(reason: ErrorReason, message: string, fields?: FieldError[]) {
    super(message);
    const { code, status } = errorCodes[reason];
    this.status = status;
    this.body = { code, message, details: { reason, ...(fields && { fields }) } };
  }

  toObject() {
    const { code, message, details: { reason, fields, context } } = this.body;
    return { code, message, reason, ...(fields && { fields }), ...(context && { context }) };
  }
}

export function invalidField(field: string, message: string, reason: ErrorReason = 'invalid_input') {
  return new ApiError(reason, message, [{ field, reason: 'invalid' }]);
}

export function notFound(): never {
  throw new ApiError('not_found', 'Resource not found');
}

export function errorResponse(error: unknown) {
  if (error instanceof ApiError) return error;
  const { code, statusCode, message } = error as { code?: string; statusCode?: number; message?: string } ?? {};
  if (statusCode === 400) return new ApiError('invalid_input', 'Invalid request');
  if (statusCode === 413) return new ApiError('body_too_large', 'Invalid request');
  if (statusCode === 415) return new ApiError('unsupported_media_type', 'Invalid request');
  if (code?.startsWith('08') || ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', '57P01', '57P02', '57P03']
    .includes(code ?? '') || /^(Connection terminated|timeout exceeded when trying to connect)/.test(message ?? '')) {
    return new ApiError('database_unavailable', 'Database unavailable');
  }
  return new ApiError('internal_error', 'Internal server error');
}
