import { done, emptyResult, idInput, parse } from '../shared/index.ts';
import { listAgents, manageAgent, saveAgentModel, testAgentModel } from './agents.ts';
import { listUserKeys, requireUser, revokeKey } from './auth.ts';
import type { Routes } from './http.ts';
import { createSessionActions, deleteSession, readSessionToken, requireSessionUser, sessionCookie } from './sessions.ts';

export const accessRoutes: Routes = (v1, { db, cookieSecure, ctx }) => {
  const { login, changePassword } = createSessionActions(db);
  v1.post('/auth/login', { config: { publicLogin: true } }, async (request, reply) => {
    const { token, user } = await login(request.ip, request.body, readSessionToken(request.headers.cookie));
    reply.header('Set-Cookie', sessionCookie(token, cookieSecure));
    return user;
  });
  v1.post('/auth/logout', async (request, reply) => {
    requireSessionUser(request.actor);
    await deleteSession(db, readSessionToken(request.headers.cookie)!);
    reply.header('Set-Cookie', sessionCookie('', cookieSecure));
    return emptyResult;
  });
  v1.post('/auth/me', request => ({ ...requireSessionUser(request.actor), id: request.actor.id }));
  v1.post('/auth/password', request => {
    requireSessionUser(request.actor);
    return done(changePassword(request.ip, request.actor, readSessionToken(request.headers.cookie)!, request.body));
  });

  v1.post('/auth/key-list', request => listUserKeys(ctx(request)));
  v1.post('/auth/key-revoke', request => {
    requireUser(request.actor);
    return done(revokeKey(db, request.actor, parse(idInput, request.body).id));
  });

  v1.post('/agent/list', request => listAgents(ctx(request)));
  v1.post('/agent/model/save', request => done(saveAgentModel(ctx(request), request.body)));
  v1.post('/agent/model/test', request => testAgentModel(ctx(request), request.body));
  for (const action of ['create', 'update', 'grant', 'revoke-grant', 'key-create', 'key-revoke'] as const) {
    v1.post('/agent/' + action, (request, reply) => {
      if (action !== 'key-create') return done(manageAgent(ctx(request), request.body, action));
      reply.header('Cache-Control', 'no-store');
      return manageAgent(ctx(request), request.body, action);
    });
  }
};
