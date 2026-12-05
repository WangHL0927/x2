import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Database } from '../shared/index.ts';
import type { Actor, Context } from './auth.ts';

declare module 'fastify' {
  interface FastifyRequest {
    actor: Actor;
  }
  interface FastifyContextConfig {
    publicLogin?: boolean;
  }
}

export type RouteDeps = {
  db: Database;
  cookieSecure: boolean;
  ctx: (request: FastifyRequest, channel?: Context['channel']) => Context;
  // A caller may reuse a trace header. Feedback needs an identifier for one actual result.
  readContext: (request: FastifyRequest) => Context;
};

export type Routes = (v1: FastifyInstance, deps: RouteDeps) => void;
