import { spaceName } from '../access/index.ts';
import type { Actor } from '../access/index.ts';
import { deletionVerdictToolSpec, verdictToolSpec } from '../ai/index.ts';
import type { Embedding, RunBudget, runLoop } from '../ai/index.ts';
import { startBuiltinRun } from '../memory/index.ts';
import type { Database } from '../shared/index.ts';
import { deleteCoverageTool } from './delete-coverage.ts';

type ReviewedPage = { id: string; rev: number; space_id: string };
type Reviewer = Exclude<Awaited<ReturnType<typeof import('../ai/index.ts').loadReviewer>>, { unavailable: string }>;

export async function startReviewConversation(db: Database, actor: Actor, draftId: string, title: string,
  ai: Reviewer, embedding: Embedding, runBudget: RunBudget,
  { stage: firstStage = 'review', input, outline, draftBody, pages, spaces, deletion }: {
    stage?: keyof Reviewer['prompts']; input: Record<string, unknown>; outline?: () => Record<string, unknown>;
    draftBody?: string; pages: ReviewedPage[]; spaces: Map<string, string>;
    deletion?: Parameters<typeof deleteCoverageTool>[2];
  }) {
  const run = await db.tx(tx => startBuiltinRun(db, tx, {
    actor, owner: { column: 'draft_id', id: draftId }, title, ai, embedding, runBudget, channel: 'review',
    input: { ...input, stage: firstStage }, draftBody,
    draftOutline: outline && {
      input: () => ({ ...outline(), stage: 'review' }), system: ai.prompts.review,
      end: (deletion ? deletionVerdictToolSpec : verdictToolSpec).spec
    }
  }));
  const seen = new Map(pages.map(page => [page.id, page]));
  const readPages = new Map<string, ReviewedPage>();

  const coverage = deletion && deleteCoverageTool({
    db, tenantId: actor.tenant_id, runId: run.runId, ai, runBudget, lockRun: run.lockRun
  }, actor, deletion, seen);

  function stage<T>(stage: keyof Reviewer['prompts'], input: Record<string, unknown> | null,
    end: NonNullable<Parameters<typeof runLoop<T>>[0]['end']>) {
    return run.stage(stage, ai.prompts[stage], end, input ? { ...input, stage } : undefined, async (raw, tool) => {
      type Hit = { id: string; rev: number; space: string };
      const result = raw as Hit | { pinned: Hit[]; hits: Hit[] };
      for (const { id, rev, space } of 'hits' in result ? [...result.pinned, ...result.hits] : [result]) {
        const space_id = spaces.get(space) ?? (await db.one<{ id: string }>(
          `select s.id from space s where s.tenant_id = $1 and ${spaceName} = $2`, [actor.tenant_id, space]))?.id;
        if (space_id) {
          spaces.set(space, space_id);
          const page = { id, rev, space_id };
          if (!seen.has(id)) seen.set(id, page);
          if (tool === 'read') readPages.set(id, page);
        }
      }
    }, coverage?.agent === 'reviewer' && coverage.stage === stage ? [coverage] : []);
  }

  return { ...run, seen, readPages, stage };
}
