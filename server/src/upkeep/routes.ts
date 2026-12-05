import type { Routes } from '../access/index.ts';
import { taskSummary } from './consolidate-scan.ts';

export const upkeepRoutes: Routes = (v1, { ctx }) => {
  v1.post('/task/summary', request => taskSummary(ctx(request)));
};
