import type { Routes } from '../access/index.ts';
import { done } from '../shared/index.ts';
import { changeTask, createTask, listTasks } from './tasks.ts';

export const taskRoutes: Routes = (v1, { ctx }) => {
  v1.post('/task/list', request => listTasks(ctx(request), request.body === undefined ? {} : request.body));
  v1.post('/task/create', request => done(createTask(ctx(request), request.body)));
  v1.post('/task/retry', request => done(changeTask(ctx(request), request.body, 'retry')));
  v1.post('/task/dismiss', request => done(changeTask(ctx(request), request.body, 'dismiss')));
};
