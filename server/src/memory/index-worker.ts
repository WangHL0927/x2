import type { Database } from '../shared/index.ts';
import { lockReviewWrites } from '../shared/index.ts';
import { embeddingBatchSize, chunkEmbeddingInput, loadEmbedding, EmbeddingError } from '../ai/index.ts';
import { splitMarkdown } from '../ai/index.ts';
import type { ChunkText } from '../ai/index.ts';
import { pendingEmbedding } from './index-state.ts';
import { recordModelUsage } from '../ai/index.ts';
import { jobs } from '../shared/index.ts';
import { log } from '../shared/index.ts';
import type { Kind } from '../shared/index.ts';
import type { Page } from './pages.ts';

const chunkBudget = 100;
const maxBackoffMs = 10 * 60 * 1000;
const embeddingNotConfigured = 'embedding_not_configured';
export const indexIntervalMs = 30_000;

type PendingPage = Pick<Page, 'id' | 'kind' | 'space_id' | 'rev' | 'title' | 'body'> & { tenant_id: string };
type Chunk = ChunkText & { ordinal: number; vector?: number[] };
type IndexPage = PendingPage & { chunks: Chunk[]; rejected?: string; skipped?: boolean };

export async function runIndexBatch(db: Database, env = process.env, signal = new AbortController().signal) {
  const key = "hashtextextended(current_schema() || ':page_index', 0)";
  const startedAt = new Date();
  const assigned = await db.query<{ tenant_id: string }>('select tenant_id from embedding_config');
  const configurations = new Map((await Promise.all(assigned.map(async ({ tenant_id }) => {
    const embedding = await loadEmbedding(db, tenant_id, env);
    const { modelLabel } = embedding;
    return modelLabel ? [[tenant_id, { embedding, modelLabel }] as const] : [];
  }))).flat());
  return db.withClient(async session => {
    const { rows: [claim] } = await session.query<{ acquired: boolean }>(
      `select pg_try_advisory_lock(${key}) as acquired`);
    if (!claim.acquired) return { processed: 0, error: null, retryAfterSeconds: null };
    try {
      await session.query(`delete from page_chunk c using page p
        where c.page_id = p.id and p.status <> 'active'`);
      if (!configurations.size) return { processed: 0, error: embeddingNotConfigured, retryAfterSeconds: null };
      const { rows } = await session.query<PendingPage>(`
        select p.id, p.kind, p.space_id, p.rev, p.title, p.body, s.tenant_id
        from page p join space s on s.id = p.space_id
        join unnest($1::uuid[], $2::text[]) as configured(tenant_id, model_label) on configured.tenant_id = s.tenant_id
        where ${pendingEmbedding('configured.model_label')} order by p.updated_at, p.id limit $3`,
      [[...configurations.keys()], [...configurations.values()].map(config => config.modelLabel), chunkBudget]);
      const tenants = new Map<string, IndexPage[]>();
      let budget = chunkBudget;
      for (const page of rows) {
        const chunks = splitMarkdown(page.body).map((chunk, ordinal) => ({ ...chunk, ordinal }));
        if (chunks.length > budget && budget !== chunkBudget) break;
        const pages = tenants.get(page.tenant_id) ?? [];
        pages.push({ ...page, chunks });
        tenants.set(page.tenant_id, pages);
        budget -= chunks.length;
        if (budget <= 0) break;
      }

      let processed = 0;
      for (const [tenant_id, pages] of tenants) {
        if (signal.aborted) break;
        const { embedding, modelLabel } = configurations.get(tenant_id)!;
        let saved = 0;
        let roundError: string | null = null;
        try {
          const work = pages.flatMap(page => page.chunks.map(chunk => ({ page, chunk })));
          let interrupted: EmbeddingError | undefined;
          try {
            for (let offset = 0; offset < work.length && !signal.aborted; offset += embeddingBatchSize) {
              await embedBatch(work.slice(offset, offset + embeddingBatchSize));
            }
          } catch (failure) {
            if (!(failure instanceof EmbeddingError)) throw failure;
            interrupted = failure;
            if (!signal.aborted) roundError = failure.code;
          }
          if (!signal.aborted) {
            for (const page of pages) {
              if (page.skipped) continue;
              if (page.rejected || page.chunks.every(chunk => chunk.vector)) {
                if (await saveIndexPage(db, page, modelLabel)) saved++;
              }
            }
          }
          processed += saved;
          if (interrupted) return { processed, error: signal.aborted ? null : interrupted.code,
            retryAfterSeconds: interrupted.retryAfterSeconds ?? 0 };

          async function embedBatch(batch: typeof work): Promise<void> {
            if (signal.aborted) return;
            const eligible = new Set(batch.map(({ page }) => page));
            for (const page of eligible) {
              if (page.rejected || page.skipped) continue;
              const current = await db.one<Pick<Page, 'status' | 'rev' | 'space_id'>>(
                'select status, rev, space_id from page where id = $1', [page.id]);
              if (current?.status !== 'active' || current.rev !== page.rev || current.space_id !== page.space_id) page.skipped = true;
            }
            const current = batch.filter(({ page }) => !page.rejected && !page.skipped);
            if (!current.length || signal.aborted) return;
            try {
              const vectors = await embedding.embed(current.map(({ page, chunk }) =>
                chunkEmbeddingInput(page.title, chunk)), signal,
              call => recordModelUsage(db, tenant_id, call));
              for (const [i, { chunk }] of current.entries()) chunk.vector = vectors[i];
            } catch (failure) {
              if (!(failure instanceof EmbeddingError) || failure.failure !== 'input') throw failure;
              if (current.length === 1) current[0].page.rejected = failure.code;
              else for (const entry of current) await embedBatch([entry]);
            }
          }
        } catch (failure) {
          roundError = 'index_batch_error';
          throw failure;
        } finally {
          await jobs.record(db, tenant_id, 'index', signal.aborted ? 'cancelled' : roundError ? 'failed' : 'succeeded',
            startedAt, roundError);
        }
      }
      return { processed, error: null, retryAfterSeconds: null };
    } finally {
      await session.query(`select pg_advisory_unlock(${key})`);
    }
  });
}

async function saveIndexPage(db: Database, page: IndexPage, modelLabel: string) {
  return db.tx(async tx => {
    await lockReviewWrites(tx);
    const { rows: [current] } = await tx.query<Pick<Page, 'status' | 'rev' | 'space_id'>>(
      'select status, rev, space_id from page where id = $1 for update', [page.id]);
    if (current?.status !== 'active' || current.rev !== page.rev || current.space_id !== page.space_id) return false;
    if (page.rejected) {
      await tx.query(`
        update page set index_attempts = case when index_error_rev = rev and index_error_model = $2
          then index_attempts + 1 else 1 end, index_error_rev = rev, index_error_model = $2
        where id = $1`, [page.id, modelLabel]);
      log.warn('index_page_failed', { page_id: page.id, rev: page.rev, model: modelLabel, reason: page.rejected });
      return false;
    }
    await tx.query('delete from page_chunk where page_id = $1', [page.id]);
    await tx.query(`
      insert into page_chunk (page_id, ordinal, heading_path, text, embedding)
      select $1, ordinal, heading_path, text, embedding::public.vector
      from jsonb_to_recordset($2::jsonb) as chunk(ordinal int, heading_path text, text text, embedding text)`,
    [page.id, JSON.stringify(page.chunks.map(({ vector, ...chunk }) => ({ ...chunk, embedding: JSON.stringify(vector) })))]);
    await tx.query(`
      update page set embedding_model = $2, embedding_rev = rev, index_attempts = 0,
        index_error_rev = null, index_error_model = null where id = $1`, [page.id, modelLabel]);
    return true;
  });
}

export function indexRetryDelayMs(interval: number, failures: number, retryAfterSeconds: number) {
  return Math.min(maxBackoffMs, Math.max(interval * 2 ** (failures - 1), retryAfterSeconds * 1000));
}
