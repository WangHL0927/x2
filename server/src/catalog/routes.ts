import type { Routes } from '../access/index.ts';
import { done, listPagination, parse } from '../shared/index.ts';
import { listProjects, saveProject } from './projects.ts';
import { listSpaces } from './spaces.ts';

export const catalogRoutes: Routes = (v1, { ctx }) => {
  v1.post('/space/list', request =>
    listSpaces(ctx(request), parse(listPagination, request.body === undefined ? {} : request.body)));
  v1.post('/project/list', request => listProjects(ctx(request)));
  v1.post('/project/create', request => done(saveProject(ctx(request), request.body)));
  v1.post('/project/rename', request => done(saveProject(ctx(request), request.body, true)));
};
