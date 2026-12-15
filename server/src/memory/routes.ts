import type { Routes } from '../access/index.ts';
import { feedback, query, read, relatedPages } from './pages.ts';
import { confirmPageReview } from './review.ts';
import { setPageTags } from './tags.ts';

export const memoryRoutes: Routes = (v1, { ctx, readContext }) => {
  v1.post('/memory/query', request => query(readContext(request), request.body === undefined ? {} : request.body));
  v1.post('/page/get', request => read(readContext(request), request.body));
  v1.post('/page/review/confirm', request => confirmPageReview(ctx(request), request.body));
  v1.post('/page/related', request => relatedPages(ctx(request), request.body));
  v1.post('/page/tags/set', request => setPageTags(ctx(request), request.body));
  v1.post('/feedback/submit', request => feedback(ctx(request), request.body));
};
