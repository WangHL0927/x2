import { randomUUID } from 'node:crypto';
import Fastify, { LogController } from 'fastify';
import type { FastifyRequest } from 'fastify';
import { accessRoutes, assertSameOrigin, authenticate, authenticateSession, modelRoutes, readSessionToken } from './access/index.ts';
import type { Context, RouteDeps } from './access/index.ts';
import { conversationRoutes } from './agent/index.ts';
import { readIntakeInstructions } from './ai/index.ts';
import { boardRoutes } from './board/index.ts';
import { catalogRoutes } from './catalog/index.ts';
import { intakeRoutes, reviewBatch, reviewIntervalMs } from './intake/index.ts';
import { handleMcp } from './mcp.ts';
import { indexIntervalMs, indexRetryDelayMs, memoryRoutes, runIndexBatch } from './memory/index.ts';
import { metricsIntervalMs, observeRoutes, runMetricsBatch } from './observe/index.ts';
import { ApiError, createPool, database, emptyResult, errorResponse, jobs, log, notFound, positiveInteger,
  runtimeLogger, sqlstate } from './shared/index.ts';
import type { Database } from './shared/index.ts';
import { taskRoutes } from './tasks/index.ts';
import { runTaskBatch, taskIntervalMs, upkeepRoutes } from './upkeep/index.ts';

function responseMetadata(request: FastifyRequest) {
  return { request_id: request.id };
}

export function buildServer(db: Database, logger = false,
  { cookieSecure = process.env.COOKIE_SECURE !== 'false' } = {}) {
  const trustedProxies = process.env.TRUST_PROXY?.split(',').map(ip => ip.trim()).filter(Boolean);
  const app = Fastify({
    ...(logger && { loggerInstance: runtimeLogger }),
    trustProxy: trustedProxies?.length ? trustedProxies : false,
    genReqId: () => randomUUID(),
    requestIdHeader: 'x-request-id',
    logController: new LogController({ requestIdLogLabel: 'request_id' })
  });

  app.decorateRequest('actor');
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Request-Id', request.id);
    if (request.routeOptions.url?.startsWith('/v1/auth/')) reply.header('Cache-Control', 'no-store');
    if (request.routeOptions.config.publicLogin) {
      if (request.headers.origin !== undefined) assertSameOrigin(request, cookieSecure);
      return;
    }

    const { authorization, cookie } = request.headers;
    const token = authorization === undefined && request.url.startsWith('/v1/')
      ? readSessionToken(cookie) : null;
    if (!token) {
      request.actor = await authenticate(db, authorization);
      return;
    }
    if (request.method === 'POST') assertSameOrigin(request, cookieSecure);
    request.actor = await authenticateSession(db, token);
  });

  app.setNotFoundHandler(() => notFound());
  app.setErrorHandler((error, request, reply) => {
    const response = errorResponse(error);
    if (response.status === 401) reply.header('WWW-Authenticate', 'Bearer');
    if (response.body.details.retry_after_seconds) {
      reply.header('Retry-After', String(response.body.details.retry_after_seconds));
    }
    if (response.status >= 500) request.log.error({ event: 'request_failed', reason: response.body.details.reason });
    const body = request.routeOptions.url === '/mcp' ? { message: response.message } : response.body;
    return reply.code(response.status).send({ ...body, ...responseMetadata(request) });
  });

  const ctx = (request: FastifyRequest, channel: Context['channel'] = request.actor?.key_id ? 'api' : 'console'): Context => ({
    db,
    actor: request.actor,
    request_id: request.id,
    channel
  });
  const readContext = (request: FastifyRequest): Context => ({
    ...ctx(request), request_id: request.headers['x-request-id'] ? randomUUID() : request.id
  });

  const deps: RouteDeps = { db, cookieSecure, ctx, readContext };

  app.register(async v1 => {
    v1.addHook('preValidation', async request => {
      if (Object.keys(request.query as object).length) {
        throw new ApiError('invalid_input', 'Send parameters in the JSON body');
      }
    });
    v1.addHook('preSerialization', async (request, reply, payload) => {
      if (reply.statusCode >= 400) return payload;
      return { code: 0, message: 'ok', ...responseMetadata(request), result: payload === emptyResult ? null : (payload ?? null) };
    });
    for (const routes of [accessRoutes, catalogRoutes, boardRoutes, taskRoutes, memoryRoutes, intakeRoutes, upkeepRoutes, observeRoutes, conversationRoutes]) {
      routes(v1, deps);
    }
    v1.register(async models => modelRoutes(models, deps));
  }, { prefix: '/v1' });

  app.post('/mcp', (request, reply) => handleMcp(ctx(request, 'mcp'), request, reply));
  app.route({ method: ['GET', 'DELETE'], url: '/mcp', handler: (_request, reply) =>
    reply.header('Allow', 'POST').code(405).send({
      jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Method not allowed' }
    }) });
  return app;
}

if (import.meta.main) {
  const port = Number(process.env.PORT || 18787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('PORT must be an integer between 0 and 65535');
  }
  await readIntakeInstructions();
  const pool = createPool();
  const db = database(pool);
  const server = buildServer(db, true);
  const stops: Array<ReturnType<typeof jobs.every>> = [];
  server.addHook('onClose', async () => {
    try {
      await Promise.all(stops.map(stop => stop?.()));
    } finally {
      await pool.end();
    }
  });
  try {
    await db.query(`update agent_run set status = 'failed', error = 'interrupted', finished_at = now()
      where status = 'running' and lease_until is null`);
    await server.listen({ host: process.env.HOST || '127.0.0.1', port });
    const env = process.env;
    const indexInterval = positiveInteger(env.INDEX_INTERVAL_MS, indexIntervalMs);
    let indexFailures = 0;
    stops.push(jobs.every('review', { enabled: env.REVIEW_WORKER_ENABLED !== 'false',
      intervalMs: positiveInteger(env.REVIEW_INTERVAL_MS, reviewIntervalMs) }, async signal => {
      const { lastError } = await reviewBatch(db, env, signal);
      return { error: lastError ?? undefined };
    }));
    stops.push(jobs.every('metrics', { enabled: true, intervalMs: metricsIntervalMs },
      signal => runMetricsBatch(db, signal)));
    stops.push(jobs.every('index', { enabled: env.INDEX_WORKER_ENABLED !== 'false',
      intervalMs: indexInterval }, async signal => {
      try {
        const { error, retryAfterSeconds } = await runIndexBatch(db, env, signal);
        if (retryAfterSeconds === null) indexFailures = 0;
        if (error === 'embedding_not_configured') return { skipped: error };
        return { error: error ?? undefined, nextDelayMs: retryAfterSeconds === null ? undefined
          : indexRetryDelayMs(indexInterval, ++indexFailures, retryAfterSeconds) };
      } catch (error) {
        log.error('job_round_failed', { name: 'index', error: 'index_batch_error', ...sqlstate(error) });
        return { error: 'index_batch_error', nextDelayMs: indexRetryDelayMs(indexInterval, ++indexFailures, 0) };
      }
    }));
    stops.push(jobs.every('task', { enabled: env.TASK_WORKER_ENABLED !== 'false',
      intervalMs: positiveInteger(env.TASK_INTERVAL_MS, taskIntervalMs) }, async signal => ({
      error: (await runTaskBatch(db, env, signal)) ?? undefined
    })));
  } catch (error) {
    await server.close();
    throw error;
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => { void server.close(); });
  }
}
