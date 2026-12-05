import Fastify from 'fastify';

export const runtimeLogger = Fastify({ logger: true }).log;

export const log = {
  warn(event: string, fields: object = {}) { runtimeLogger.warn({ ...fields, event }); },
  error(event: string, fields: object = {}) { runtimeLogger.error({ ...fields, event }); }
};

export function sqlstate(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? { sqlstate: code } : {};
}
