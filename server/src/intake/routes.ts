import type { Routes } from '../access/index.ts';
import { listDrafts, readDraft, requeueDrafts, reviewDraft, submit } from './drafts.ts';

export const intakeRoutes: Routes = (v1, { ctx }) => {
  v1.post('/draft/submit', request => submit(ctx(request), request.body));
  v1.post('/draft/list', request => listDrafts(ctx(request), request.body === undefined ? {} : request.body));
  v1.post('/draft/get', request => readDraft(ctx(request), request.body));
  v1.post('/draft/requeue', request => requeueDrafts(ctx(request), request.body));
  for (const action of ['approve', 'reject', 'overrule'] as const) {
    v1.post('/draft/' + action, request => reviewDraft(ctx(request), request.body, action));
  }
};
