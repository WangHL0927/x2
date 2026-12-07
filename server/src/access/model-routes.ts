import { clearRerankConfig, deleteModelProvider, getModelConfig, getModelProvider, listModelProviders, saveEmbeddingConfig,
  saveModelProvider, saveRerankConfig, testEmbeddingConfig, testModelProvider, testRerankConfig } from '../ai/index.ts';
import { done } from '../shared/index.ts';
import { requireUser } from './auth.ts';
import type { Routes } from './http.ts';

export const modelRoutes: Routes = (v1, { ctx }) => {
  v1.addHook('onRequest', async request => { requireUser(request.actor); });
  v1.post('/provider/list', request => listModelProviders(ctx(request)));
  v1.post('/provider/detail', request => getModelProvider(ctx(request), request.body));
  v1.post('/provider/save', request => saveModelProvider(ctx(request), request.body));
  v1.post('/provider/delete', request => done(deleteModelProvider(ctx(request), request.body)));
  v1.post('/provider/test', request => testModelProvider(ctx(request), request.body));
  v1.post('/embedding/get', request => getModelConfig(ctx(request), 'embedding'));
  v1.post('/embedding/save', request => saveEmbeddingConfig(ctx(request), request.body));
  v1.post('/embedding/test', request => testEmbeddingConfig(ctx(request), request.body));
  v1.post('/rerank/get', request => getModelConfig(ctx(request), 'rerank'));
  v1.post('/rerank/save', request => saveRerankConfig(ctx(request), request.body));
  v1.post('/rerank/test', request => testRerankConfig(ctx(request), request.body, request.signal));
  v1.post('/rerank/clear', request => done(clearRerankConfig(ctx(request))));
};
