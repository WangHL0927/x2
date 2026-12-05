import { access, requireUser } from '../access/index.ts';
import type { Routes } from '../access/index.ts';
import { events, parse } from '../shared/index.ts';
import { logListInput, parseStatusInput } from './inputs.ts';
import { consoleStatus } from './status-metrics.ts';

export const observeRoutes: Routes = (v1, { db, ctx }) => {
  v1.post('/status/get', request =>
    consoleStatus(ctx(request), parseStatusInput(request.body ?? {})));
  v1.post('/log/list', async request => {
    const actor = request.actor;
    requireUser(actor);
    const { stream, ...filters } = parse(logListInput, request.body);
    return events.query(db, stream, { ...filters,
      access: await access(db, actor), actorId: actor.id });
  });
};
