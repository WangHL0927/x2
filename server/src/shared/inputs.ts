import { z } from 'zod';
import type { FieldError } from './errors.ts';
import { ApiError } from './errors.ts';

export const text = (max: number) => z.string().min(1).max(max).regex(/^[^\u0000]*$/u);
export const nameInput = text(255).trim().min(1).transform(value => value.toLowerCase());
export const spaceInput = text(512).regex(/^(?:global|(?:user|agent|team):.+)$/su);
export const uuid = z.uuid();
export const rev = z.number().int().min(1).max(2147483647);
export const offset = z.number().int().min(0).max(2147483647);
export const kind = z.enum(['rule', 'knowledge', 'fragment']);
export const proposedKind = kind.exclude(['fragment']);
export type ProposedKind = z.infer<typeof proposedKind>;
export type Kind = z.infer<typeof kind>;
export const pageNumber = z.number().int().min(1).max(2147483647).default(1);
export const listRows = z.number().int().min(1).max(1000).default(100);
export const listPagination = z.object({ page: pageNumber, rows: listRows });
export const filterValues = <T extends z.ZodType>(value: T) => z.union([value, z.array(value).min(1).max(100)]);

export const idInput = z.object({ id: uuid });

function fieldPath(path: PropertyKey[]) {
  return path.map((key, index) => typeof key === 'number' ? `[${key}]` : `${index ? '.' : ''}${String(key)}`).join('');
}

export function fieldErrors(error: z.ZodError): FieldError[] {
  return error.issues.map(issue => ({
    field: fieldPath(issue.path) || 'request',
    reason: issue.code === 'invalid_type' && 'input' in issue && issue.input === undefined ? 'required' : 'invalid',
    message: issue.message
  }));
}

export function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw, { reportInput: true });
  if (!result.success) throw new ApiError('invalid_input', 'Invalid input', fieldErrors(result.error));
  return result.data;
}
