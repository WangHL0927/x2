import type { Database } from '../shared/index.ts';
import type { Embedding } from '../ai/index.ts';
import { indexFailed, untaggedPagePredicate } from '../shared/index.ts';

const needsEmbedding = (model = '$1') =>
  `(p.embedding_rev is distinct from p.rev or p.embedding_model is distinct from ${model})`;
export const pendingEmbedding = (model = '$1') =>
  `p.status = 'active' and ${needsEmbedding(model)} and not ${indexFailed(model)}`;

type Counts = {
  pages_indexed: number; pages_pending_embedding: number; pages_index_failed: number;
  pages_untagged: number;
};

export async function retrievalStatus(db: Database, spaceIds: string[], embedding: Embedding) {
  const counts = await db.one<Counts>(`
    select count(*) filter (where not ${needsEmbedding()})::int as pages_indexed,
      count(*) filter (where ${pendingEmbedding()})::int as pages_pending_embedding,
      count(*) filter (where ${indexFailed()})::int as pages_index_failed,
      count(*) filter (where ${untaggedPagePredicate('p')})::int as pages_untagged
    from page p where p.status = 'active' and p.space_id = any($2::uuid[])`,
  [embedding.modelLabel, spaceIds]);
  return { embedding_configured: embedding.configured, embedding_model: embedding.modelLabel, ...counts! };
}
