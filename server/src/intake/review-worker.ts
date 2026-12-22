import { events } from '../shared/index.ts';
import { access, builtinPrincipal, spaceName, submitterJoins, submitterName } from '../access/index.ts';
import type { Access, Actor, Principal } from '../access/index.ts';
import type { Database } from '../shared/index.ts';
import { lockReviewWrites } from '../shared/index.ts';
import { validateConsolidation } from './consolidation.ts';
import { organizeComparison, validateOrganize } from './overviews.ts';
import { decideDraft, decisionFields, isGenerated, reviewJudgmentLimit } from './drafts.ts';
import type { Draft } from './drafts.ts';
import type { Assessment } from '../ai/index.ts';
import { jobs } from '../shared/index.ts';
import { BuiltinInterrupted, builtinRunTimeMs, pageManifestColumns, relatedReviewPages } from '../memory/index.ts';
import { builtinProfile, deletionVerdictToolSpec, loadReviewer, mergeToolSpec, reviewAssessment, revisionToolSpec,
  RunBudget, RunBudgetError, runBudgetReasons, splitMarkdown, verdictToolSpec } from '../ai/index.ts';
import { positiveInteger } from '../shared/index.ts';
import type { ReviewFailure, ReviewVerdict } from '../ai/index.ts';
import type { ReviewError } from '../ai/index.ts';
import { loadEmbedding, EmbeddingError } from '../ai/index.ts';
import { tagVocabulary } from '../memory/index.ts';
import type { Page, PageManifest, TagState } from '../memory/index.ts';
import type { PoolClient } from 'pg';

import { startReviewConversation } from './review-conversations.ts';
import { approvedCoverage, coverageForVerdict, coverageRejection, currentCoverageReason } from './delete-coverage.ts';

type Target = PageManifest & Pick<Page, 'kind' | 'status'>;
type Candidate = Draft & {
  space: string;
  submitter_name: string;
  explicit: boolean;
  source_type: string;
  evidence: { locator: string; snippet?: string; observed_at?: string }[];
  target: Target | null;
  target_body: string | null;
  merge_retry_target_id: string | null;
  tags_expected: TagState | null;
};

const judgmentFailure = new Set<ReviewError>(['ai_invalid_json', 'ai_invalid_response', 'ai_invalid_references']);
const runBudgetFailure = new Set<ReviewError>(runBudgetReasons);
// 判断失败与容量、额度、依据过期都不转人工：退避重试，满 reviewJudgmentLimit 次后驳回（见 docs/decisions/07-builtin-agents.md）。
const rejectAfterRetries = new Set<ReviewError>([...judgmentFailure, ...runBudgetFailure,
  'context_budget', 'ai_context_exceeded', 'ai_output_truncated', 'delete_coverage_stale']);
const initialBackoffSeconds = 30;
const maxBackoffSeconds = 3600;
const mergeRetryLimit = 2;
const eligibleForReview = `d.state = 'pending' and (d.review_retry_at is null or d.review_retry_at <= now())`;
function rule(action: Assessment['action'], reason: string): Assessment {
  return { action, reason, reviewer_type: 'rule' };
}

function invalidAssessment({ model, prompt_version }: Assessment): ReviewFailure {
  return { error: 'ai_invalid_response', model, prompt_version };
}

function normalizeQuote(text: string) {
  return text.replace(/\s+/gu, ' ').trim();
}

async function validGrounds(query: (sql: string, params: unknown[]) => Promise<{ body: string }[]>,
  draft: Pick<Candidate, 'evidence'>, readPages: Map<string, {
  id: string; rev: number; space_id: string
}>, grounds: ReviewVerdict['grounds']) {
  if (!grounds?.length) return false;
  for (const { ref, quote } of grounds) {
    const normalized = normalizeQuote(quote);
    if (!normalized) return false;
    const evidenceIndex = /^evidence:(0|[1-9][0-9]*)$/.exec(ref)?.[1];
    let body = evidenceIndex === undefined ? undefined : draft.evidence[Number(evidenceIndex)]?.snippet;
    if (ref.startsWith('page:')) {
      const page = readPages.get(ref.slice(5).toLowerCase());
      if (page) {
        body = (await query(`
          select body from page where id = $1 and rev = $2 and space_id = $3 and status <> 'deleted'`,
        [page.id, page.rev, page.space_id]))[0]?.body;
      }
    }
    if (!body || !normalizeQuote(body).includes(normalized)) return false;
  }
  return true;
}

// Most pages belong to no overview, so the model input names only those that do.
function listed<T extends PageManifest>({ overview_id, is_overview, ...page }: T) {
  return { ...page, ...(overview_id && { overview_id }), ...(is_overview && { is_overview }) };
}

type MergeTarget = { id: string; space_id: string; rev: number };

type ReviewAttempt = {
  mergeTarget?: MergeTarget;
  deadline: number;
  budget?: RunBudget;
  promptVersion?: string;
  run?: Awaited<ReturnType<typeof startReviewConversation>>;
  stopHeartbeat?: () => void;
};

async function assess(db: Database, principal: Principal, rights: Access, draft: Candidate,
  signal: AbortSignal, attempt: ReviewAttempt): Promise<Assessment | ReviewFailure> {
  if (!rights.write_space_ids.includes(draft.space_id)) return rule('reject', 'submitter_lost_write');
  const group = draft.op === 'consolidate' ? await validateConsolidation(db, draft, rights.tenant_id) : undefined;
  // An invalid group is recorded by the locked decision path.
  if (draft.op === 'consolidate' && !group) return rule('reject', 'conflict');
  if (draft.op === 'organize') return assessOrganize(db, principal, rights, draft, signal, attempt);
  if (draft.op !== 'create' && !group) {
    if (draft.target?.status === 'archived' && draft.op === 'update') {
      return rule('reject', 'target_not_active');
    }
    if (!draft.target || draft.target.status === 'deleted') return rule('reject', 'target_not_found');
    if (draft.target.rev !== draft.base_rev) return rule('reject', 'conflict');
  }

  const target = group?.target ?? draft.target;
  const { reason, body, ...fields } = draft.proposed;
  const finalTitle = fields.title ?? target!.title;
  const profile = await builtinProfile(db, principal.tenant_id, 'reviewer');
  if (!profile) return { error: 'ai_not_configured' };
  const budget = attempt.budget = new RunBudget(attempt.deadline, profile.max_requests, signal);
  const ai = await loadReviewer(profile);
  if (ai.unavailable) return { error: ai.unavailable };
  attempt.promptVersion = ai.prompt_version;
  const embedding = await loadEmbedding(db, principal.tenant_id);
  let related: Awaited<ReturnType<typeof relatedReviewPages>> = [];
  if (!group) {
    try {
      related = await relatedReviewPages(db, rights, finalTitle, body ?? draft.target_body!, fields.tags ?? [],
        draft.target_page_id, embedding, budget);
    } catch (error) {
      if (!(error instanceof EmbeddingError)) throw error;
      return { error: error.code, retryAfterSeconds: error.retryAfterSeconds };
    }
  }

  const reviewRights = await access(db, principal);
  if (!reviewRights.write_space_ids.includes(draft.space_id)) return rule('reject', 'submitter_lost_write');
  // A corrected page may no longer match the original query or have an up-to-date index.
  if (draft.merge_retry_target_id) {
    const retry = await db.one<PageManifest & Pick<Page, 'kind' | 'space_id'>>(`
      select ${pageManifestColumns}, p.kind, p.space_id from page p
      where p.id = $1 and p.status = 'active' and p.space_id = any($2::uuid[])`,
    [draft.merge_retry_target_id, reviewRights.write_space_ids]);
    if (!retry) return rule('reject', 'conflict');
    attempt.mergeTarget = retry;
    related = [retry, ...related.filter(page => page.id !== retry.id)];
  }
  const spaces = new Map(reviewRights.spaces.map(({ space, id }) => [space, id]));
  related = related.filter(page => reviewRights.read_space_ids.includes(page.space_id));
  const relatedPages = related.map(({ space_id, ...page }) => ({
    ...listed(page), space: reviewRights.spaces.find(space => space.id === space_id)?.space,
    writable: reviewRights.write_space_ids.includes(space_id)
  }));
  const initialPages = group ? group.pages.map(({ id, rev }) => ({ id, rev, space_id: draft.space_id }))
    : [...related, ...(draft.target ? [{ id: draft.target.id, rev: draft.target.rev, space_id: draft.space_id }] : [])];
  const allowMerge = !group && !isGenerated(draft) && body !== undefined && draft.op !== 'delete';
  const evidence = draft.evidence.map(({ locator, observed_at, snippet }) => ({ locator, observed_at, snippet }));
  const tag_vocabulary = await tagVocabulary(db, draft.space_id);
  const input = (draftContent: { body?: string; headings?: string[] }) => ({
    draft: { op: draft.op, kind: fields.kind ?? target!.kind, space: draft.space,
      proposed: { ...fields, ...draftContent }, ...(draft.op === 'delete' && reason !== undefined && { reason }),
      ...(draft.explicit && { explicit: true }), source_type: draft.source_type, evidence },
    ...(group ? { original_pages: group.pages.map(({ body: _body, ...page }) => listed(page)), target: group.target.id }
      : { target: draft.target && listed(draft.target), related_pages: relatedPages }),
    ...(draft.merge_retry_target_id && { updated_merge_target: draft.merge_retry_target_id }),
    allow_merge: allowMerge, tag_vocabulary
  });
  const outline = body === undefined ? undefined : () => input({
    headings: [...new Set(splitMarkdown(body).map(chunk => chunk.heading_path).filter(Boolean))]
  });
  const actor: Actor = { ...principal, name: draft.submitter_name, key_id: draft.key_id ?? undefined };
  const review = attempt.run = await startReviewConversation(db, actor, draft.id, finalTitle, ai, embedding, budget,
    { input: group && outline ? outline() : input({ body }), outline: group ? undefined : outline,
      draftBody: body, pages: initialPages, spaces,
      deletion: draft.op === 'delete' && draft.target_page_id && draft.base_rev !== null ? {
        id: draft.id, target_page_id: draft.target_page_id, base_rev: draft.base_rev, space_id: draft.space_id
      } : undefined });
  attempt.stopHeartbeat = review.startHeartbeat();
  const contextSpaces = () => [...new Set([...review.seen.values()].map(page => page.space_id))];
  const verdict = await review.stage<ReviewVerdict>('review', null,
    draft.op === 'delete' ? deletionVerdictToolSpec : verdictToolSpec);
  if ('error' in verdict) return verdict;
  if (draft.merge_retry_target_id && !review.readPages.has(draft.merge_retry_target_id)) {
    return { error: 'ai_invalid_references', model: ai.model, prompt_version: ai.prompt_version };
  }
  const { data } = verdict;
  const grounds = data.basis === 'obsolete' ? data.grounds : undefined;
  if (data.basis === 'obsolete' && !await validGrounds(db.query, draft, review.readPages, grounds)) {
    return { error: 'ai_invalid_references', model: ai.model, prompt_version: ai.prompt_version };
  }
  const deletionFields = draft.op === 'delete' ? { basis: data.basis, grounds, result_id: data.result_id } : {};
  if (draft.op === 'delete' && (data.outcome === 'approve' || data.outcome === 'uncertain')) {
    const note = { reviewer_type: 'ai' as const, model: ai.model, prompt_version: ai.prompt_version,
      model_outcome: data.outcome, ...deletionFields, context_space_ids: contextSpaces() };
    if (data.outcome === 'approve' && data.basis === 'covered') {
      const coverage = data.result_id && approvedCoverage(await coverageForVerdict(db, review.runId, data.result_id));
      if (coverage) return {
        ...note, action: 'approve', reason: '',
        context_space_ids: [...new Set([...note.context_space_ids, ...coverage.spaceIds])]
      };
      const row = data.result_id ? await coverageForVerdict(db, review.runId, data.result_id) : undefined;
      return { ...note, action: 'reject', reason: coverageRejection(row),
        context_space_ids: [...new Set([...note.context_space_ids, ...row?.space_ids ?? []])] };
    }
    const checked = data.outcome === 'approve' && data.basis !== 'unused'
      ? await coverageForVerdict(db, review.runId) : undefined;
    if (checked) {
      return { ...note, action: 'reject', reason: coverageRejection(checked),
        context_space_ids: [...new Set([...note.context_space_ids, ...checked.space_ids])] };
    }
    // A task's own evidence restates the feedback that prompted it, so retiring a page needs a quote from another page.
    // That page must share the space: the task's reason names it, and everyone who can read the space sees the reason.
    const citesOtherPage = !!grounds?.some(({ ref }) => {
      const page = ref.startsWith('page:') ? review.readPages.get(ref.slice(5).toLowerCase()) : undefined;
      return page && page.id !== draft.target_page_id && page.space_id === draft.space_id;
    });
    const allowedBasis = draft.task_id ? data.basis === 'obsolete' && citesOtherPage
      : data.basis === 'obsolete' || (data.basis === 'unused' && draft.channel === 'curate');
    if (data.outcome !== 'approve' || !allowedBasis || data.duplicate_of) {
      return { ...note, action: 'reject', reason: `删除依据不明确，未删除。${data.reason}` };
    }
  }
  const publishConflicts = !group && draft.op !== 'delete';
  const classified = reviewAssessment(data, new Set(review.seen.keys()), ai.model, ai.prompt_version, !!group, publishConflicts);
  if ('error' in classified) return classified;
  const assessment: Assessment = {
    ...classified, ...deletionFields, context_space_ids: contextSpaces(), tags_expected: draft.tags_expected ?? undefined,
    // Retitling or demoting a page says nothing new about the pages it conflicts with.
    ...(publishConflicts && body !== undefined && {
      conflict_pages: data.conflicts_with.flatMap(id => review.readPages.get(id) ?? [])
    })
  };
  if (group) return assessment;
  if (!allowMerge && (assessment.model_outcome === 'merge' || assessment.model_outcome === 'supersede')) {
    return invalidAssessment(assessment);
  }
  if (assessment.action === 'merge' && !signal.aborted) {
    review.requireStageBudget();
    const relatedTarget = review.seen.get(assessment.target_page_id!)!;
    const mergeRights = await access(db, principal);
    if (!mergeRights.write_space_ids.includes(relatedTarget.space_id)
        || !mergeRights.write_space_ids.includes(draft.space_id)) return invalidAssessment(assessment);
    attempt.mergeTarget = relatedTarget;
    const target = await db.one<PageManifest>(`
      select ${pageManifestColumns} from page p where p.id = $1 and p.space_id = $2 and p.rev = $3
        and p.status = 'active'`, [relatedTarget.id, relatedTarget.space_id, relatedTarget.rev]);
    if (!target) return rule('reject', 'conflict');
    if (target.is_overview) return { error: 'ai_invalid_references', model: ai.model, prompt_version: ai.prompt_version };
    const merged = await review.stage('merge', {
      outcome: assessment.model_outcome, target: listed(target), tag_vocabulary: await tagVocabulary(db, relatedTarget.space_id)
    }, {
      spec: mergeToolSpec.spec,
      async parse(call) {
        const data = mergeToolSpec.parse(call);
        return { title: data.title, tags: data.tags, body: await review.submissionBody(data) };
      }
    });
    if ('error' in merged) return merged;
    return { ...assessment, context_space_ids: contextSpaces(), merge: { ...merged.data, target_space_id: relatedTarget.space_id, base_rev: relatedTarget.rev } };
  }
  if (assessment.model_outcome !== 'revise' || assessment.action !== 'approve' || signal.aborted) return assessment;
  if (body === undefined || draft.op === 'delete') return invalidAssessment(assessment);
  review.requireStageBudget();
  const revisionRights = await access(db, principal);
  if (!revisionRights.write_space_ids.includes(draft.space_id)) return invalidAssessment(assessment);
  const destinations = [];
  for (const space of revisionRights.spaces) {
    if (space.access !== 'write' || (draft.op !== 'create' && space.id !== draft.space_id)) continue;
    destinations.push({ ...space, vocabulary: await tagVocabulary(db, space.id) });
  }
  const revised = await review.stage('revise', {
    writable_spaces: destinations.map(space => space.space),
    tag_vocabularies: Object.fromEntries(destinations.map(space => [space.space, space.vocabulary]))
  }, {
    spec: revisionToolSpec.spec,
    async parse(call) {
      const data = revisionToolSpec.parse(call);
      return { title: data.title, kind: data.kind, target_space: data.target_space,
        tags: data.tags, body: await review.submissionBody(data) };
    }
  });
  if ('error' in revised) return revised;
  const destination = destinations.find(space => space.space === (revised.data.target_space ?? draft.space));
  if (!destination) return invalidAssessment(assessment);
  return { ...assessment, context_space_ids: contextSpaces(), tags: revised.data.tags, tag_model: ai.model, revision: {
    title: revised.data.title, kind: revised.data.kind, body: revised.data.body,
    target_space: destination.space, target_space_id: destination.id
  } };
}

async function assessOrganize(db: Database, principal: Principal, rights: Access, draft: Candidate,
  signal: AbortSignal, attempt: ReviewAttempt): Promise<Assessment | ReviewFailure> {
  const valid = await validateOrganize(db, draft, rights.tenant_id);
  if (!valid) return rule('reject', 'conflict');
  const profile = await builtinProfile(db, principal.tenant_id, 'reviewer');
  if (!profile) return { error: 'ai_not_configured' };
  const budget = attempt.budget = new RunBudget(attempt.deadline, profile.max_requests, signal);
  const ai = await loadReviewer(profile);
  if (ai.unavailable) return { error: ai.unavailable };
  attempt.promptVersion = ai.prompt_version;
  const { target, pages } = valid;
  const { mode, intro, entries } = await organizeComparison(db, draft);
  const title = draft.proposed.title ?? target!.title;
  const actor: Actor = { ...principal, name: draft.submitter_name };
  const review = attempt.run = await startReviewConversation(db, actor, draft.id, title, ai,
    await loadEmbedding(db, principal.tenant_id), budget, {
      stage: 'review_overview', input: {
        draft: { mode, title, intro, entries },
        ...(target && { target: { id: target.id, title: target.title, ...(mode !== 'split' && { body: target.body }) } })
      },
      pages: [...pages, ...(target ? [target] : [])].map(({ id, rev }) => ({ id, rev, space_id: draft.space_id })),
      spaces: new Map(rights.spaces.map(({ space, id }) => [space, id]))
    });
  attempt.stopHeartbeat = review.startHeartbeat();
  const verdict = await review.stage<ReviewVerdict>('review_overview', null, verdictToolSpec);
  if ('error' in verdict) return verdict;
  const assessment = reviewAssessment(verdict.data, new Set(review.seen.keys()), ai.model, ai.prompt_version, true, false);
  return 'error' in assessment ? assessment
    : { ...assessment, context_space_ids: [...new Set([...review.seen.values()].map(page => page.space_id))] };
}

// 审核失败都不转人工：判断、容量、额度、依据过期类累计满 reviewJudgmentLimit 次驳回；
// 配置错误与临时错误不算判断，留在 pending 按封顶的指数退避一直重试。
async function recordReviewFailure(tx: PoolClient, draft: Draft, failure: ReviewFailure) {
  const count = draft.review_attempts + 1;
  const judgmentCount = draft.review_judgment_failures + Number(rejectAfterRetries.has(failure.error));
  const reject = judgmentCount >= reviewJudgmentLimit;
  const backoff = reject ? null : Math.max(
    Math.min(initialBackoffSeconds * 2 ** Math.min(count - 1, 20), maxBackoffSeconds), failure.retryAfterSeconds ?? 0);
  await tx.query(`update draft set review_attempts = $2, review_error = $3,
    review_retry_at = now() + $4::int * interval '1 second', review_judgment_failures = $5 where id = $1`,
  [draft.id, count, failure.error, backoff, judgmentCount]);
  return reject;
}

// Only automatic merges can be replayed. Reassess the original contribution, never
// transplant a replacement body from an older revision onto the winning page.
async function recoverStaleMerge(tx: PoolClient, rights: Access, current: Draft, attempt: ReviewAttempt) {
  const parentId = current.generated_from_draft_id;
  const target = parentId && current.target_page_id && current.base_rev !== null
    ? { id: current.target_page_id, space_id: current.space_id, rev: current.base_rev }
    : attempt.mergeTarget;
  if (!target || !rights.write_space_ids.includes(current.space_id)) return;
  if (!rights.write_space_ids.includes(target.space_id)) return 'submitter_lost_write';

  const { rows: [page] } = await tx.query<{ rev: number; status: string }>(
    'select rev, status from page where id = $1 and space_id = $2 for update', [target.id, target.space_id]);
  if (page?.status !== 'active') return page?.status === 'archived' ? 'target_not_active' : 'target_not_found';
  if (page.rev === target.rev) return;

  const { rows: [source] } = await tx.query<Draft & { merge_retries: number }>(`
    select * from draft where id = $1 and state = $2 and principal_type = $3 and principal_id = $4
      and space_id = any($5::uuid[]) and task_id is null and generated_from_draft_id is null
      and (op = 'create' or (op = 'update' and exists (
        select from page p where p.id = draft.target_page_id and p.space_id = draft.space_id
          and p.status = 'active' and p.rev = draft.base_rev)))
    for update`, [parentId ?? current.id, parentId ? 'merged' : 'pending',
    current.principal_type, current.principal_id, rights.write_space_ids]);
  if (!source) return 'conflict';

  const reviewer = await builtinPrincipal(tx, rights.tenant_id, 'reviewer');
  if (source.merge_retries >= mergeRetryLimit) {
    if (parentId) await decideDraft(tx, rights, source, rule('reject', 'conflict'), reviewer, 'review');
    return 'conflict';
  }
  if (parentId) {
    await decideDraft(tx, rights, current, { ...rule('reject', 'conflict'), run_id: attempt.run?.runId },
      reviewer, 'review');
    await tx.query('update draft set merge_obsolete = true where id = $1', [current.id]);
  }
  await tx.query(`
    update draft set state = 'pending', decision = null, decided_at = null,
      merge_retries = merge_retries + 1, merge_retry_target_id = $2, review_error = 'conflict',
      review_attempts = review_attempts + 1, review_retry_at = now() + $3 * interval '1 second'
    where id = $1`, [source.id, target.id, initialBackoffSeconds * 2 ** source.merge_retries]);
  await events.write('audit', {
    tenant_id: rights.tenant_id, space_id: source.space_id, type: 'requeue', subject_id: source.id,
    principal_type: reviewer.type, principal_id: reviewer.id, channel: 'review',
    fields: { object_type: 'draft', event: 'requeue', reason: 'conflict',
      before: { state: source.state, decision: source.decision, run_id: attempt.run?.runId },
      after: { state: 'pending', merge_retries: source.merge_retries + 1 } }
  }, tx);
  return 'requeued';
}

function publishAssessment(db: Database, principal: Principal, id: string, attempt: ReviewAttempt,
  signal: AbortSignal, assessment: Assessment | ReviewFailure) {
  const { run: review, budget } = attempt;
  return db.tx(async tx => {
    await lockReviewWrites(tx);
    const currentRights = await access(tx, principal);
    const { rows: [current] } = await tx.query<Draft & Pick<Candidate, 'evidence'>>(
      `select d.* from draft d join space s on s.id = d.space_id
        where d.id = $1 and d.state = 'pending' and s.tenant_id = $2 for update of d`, [id, principal.tenant_id]);
    if (signal.aborted) return;
    const deadlineFailure = 'error' in assessment && assessment.error === 'run_deadline';
    budget?.checkCancellation();
    if (!deadlineFailure) budget?.checkActive();
    if (!current) {
      await review?.finish(tx, deadlineFailure ? 'run_deadline' : null, true);
      return;
    }

    if (!currentRights.write_space_ids.includes(current.space_id)) {
      assessment = rule('reject', 'submitter_lost_write');
    }
    if (!('error' in assessment)) {
      const destination = assessment.revision?.target_space_id ?? assessment.merge?.target_space_id;
      if (destination && !currentRights.write_space_ids.includes(destination)) {
        assessment = invalidAssessment(assessment);
      }
    }
    const recovery = await recoverStaleMerge(tx, currentRights, current, attempt);
    if (recovery === 'requeued') {
      if (review) await review.finish(tx, deadlineFailure ? 'run_deadline' : 'conflict');
      else budget?.checkCancellation();
      return {};
    }
    if (recovery) assessment = rule('reject', recovery);
    const failure = 'error' in assessment ? assessment.error : null;
    let recordedFailure: ReviewError | undefined;
    let decision: Assessment | undefined;
    if ('error' in assessment) {
      const invalidated = !runBudgetFailure.has(assessment.error) && (
        (current.op === 'consolidate' && !await validateConsolidation(tx, current, principal.tenant_id, true))
        || (current.op === 'organize' && !await validateOrganize(tx, current, principal.tenant_id, true)));
      if (invalidated) {
        await decideDraft(tx, currentRights, current, rule('reject', 'conflict'),
          await builtinPrincipal(tx, principal.tenant_id, 'reviewer'), 'review');
      } else {
        recordedFailure = assessment.error;
        if (await recordReviewFailure(tx, current, assessment)) {
          decision = { action: 'reject', reviewer_type: 'ai', reason: 'ai_failed',
            failure: { category: assessment.error }, model: assessment.model,
            prompt_version: assessment.prompt_version ?? attempt.promptVersion };
        }
      }
    } else {
      decision = assessment;
      if (current.op === 'delete' && decision.action === 'approve'
          && (decision.basis === 'covered' || decision.basis === 'obsolete')) {
        let reason: string | undefined;
        if (decision.basis === 'obsolete') {
          const query = async (sql: string, params: unknown[]) => (await tx.query<{ body: string }>(sql, params)).rows;
          if (review && await validGrounds(query, current, review.readPages, decision.grounds)) reason = decision.reason;
        } else {
          const coverage = review && decision.result_id
            && approvedCoverage(await coverageForVerdict(tx, review.runId, decision.result_id));
          if (coverage && current.target_page_id && current.base_rev !== null) {
            reason = await currentCoverageReason(tx, currentRights, {
              ...current, target_page_id: current.target_page_id, base_rev: current.base_rev
            }, coverage);
          }
        }
        if (reason) decision = { ...decision, reason };
        else {
          // 取证后依据变了：留在 pending 退避重审，不当场裁决。
          const stale: ReviewFailure = { error: 'delete_coverage_stale', model: decision.model,
            prompt_version: decision.prompt_version };
          recordedFailure = stale.error;
          decision = await recordReviewFailure(tx, current, stale) ? { action: 'reject',
            reviewer_type: 'ai', reason: 'ai_failed', failure: { category: stale.error }, model: stale.model,
            prompt_version: stale.prompt_version } : undefined;
        }
      }
      if (current.op === 'delete' && decision?.action === 'approve' && decision.basis === 'unused') {
        const { rows: [fresh] } = await tx.query(`
          select p.id from page p
          where p.id = $1 and p.space_id = $2 and p.kind = 'fragment'
            and not exists (select from metric_page m
              where m.name = 'page_recalls' and m.value > 0
                and m.labels = jsonb_build_object('tenant_id', $3::uuid, 'page_id', p.id)
                and m.time >= public.time_bucket('1 hour', now() - interval '30 days'))
          for update of p`, [current.target_page_id, current.space_id, currentRights.tenant_id]);
        if (!fresh) decision = { ...decision, action: 'reject', reason: 'unused_stale' };
      }
    }
    if (decision) {
      await decideDraft(tx, currentRights, current, { ...decision, ...(review && { run_id: review.runId }) },
        await builtinPrincipal(tx, principal.tenant_id, 'reviewer'), 'review');
    }
    if (review) await review.finish(tx, deadlineFailure ? 'run_deadline' : recordedFailure ?? failure);
    else {
      budget?.checkCancellation();
      if (!deadlineFailure) budget?.checkActive();
    }
    return { error: recordedFailure };
  });
}

async function expireReviewRuns(db: Database, limit: number) {
  return db.tx(async tx => {
    await lockReviewWrites(tx);
    const { rows } = await tx.query<{ id: string; draft_id: string; tenant_id: string; conversation_id: string }>(`
      with expired as (
        select r.id, c.draft_id, c.tenant_id, c.id as conversation_id
        from agent_run r join conversation c on c.id = r.conversation_id
        where c.draft_id is not null and r.status = 'running' and r.lease_until <= clock_timestamp()
        order by r.lease_until, r.id limit $1 for update of r
      )
      update agent_run r set status = 'failed', error = 'interrupted', finished_at = now(), lease_until = null
      from expired e where r.id = e.id returning r.id, e.draft_id, e.tenant_id, e.conversation_id`, [limit]);
    for (const { id, draft_id, conversation_id } of rows) {
      await tx.query(`update agent_result set status = 'incomplete', updated_at = now()
        where run_id = $1 and status = 'running'`, [id]);
      await tx.query('update conversation set updated_at = now() where id = $1', [conversation_id]);
      const { rows: [draft] } = await tx.query<Draft>(`
        select * from draft where id = $1 and state = 'pending' for update`, [draft_id]);
      if (draft) await recordReviewFailure(tx, draft, { error: 'interrupted' });
    }
    return rows.map(row => row.tenant_id);
  });
}

type ReviewRun = { error?: string };

async function rejectDisabledAgentDrafts(db: Database, limit: number, signal: AbortSignal) {
  const note = decisionFields({ ...rule('reject', 'submitter_disabled'), reviewer: null });
  return db.tx(async client => {
    await lockReviewWrites(client);
    if (signal.aborted) return [];
    const { rows: pending } = await client.query<Pick<Draft, 'id' | 'decision' | 'space_id'> & { tenant_id: string }>(`
      select d.id, d.decision, d.space_id, s.tenant_id from draft d
      join space s on s.id = d.space_id
      join agent a on d.principal_type = 'agent' and a.id = d.principal_id and a.tenant_id = s.tenant_id
      where d.state = 'pending' and a.disabled_at is not null
      order by d.created_at, d.id limit $1 for update of d`, [limit]);
    if (!pending.length) return [];
    const counts = new Map<string, number>();
    for (const { id, tenant_id, space_id, decision } of pending) {
      const next = decision ? { ...note, prior_review: decisionFields(decision) } : note;
      await client.query("update draft set state = 'rejected', decided_at = now(), decision = $2, review_retry_at = null where id = $1",
        [id, next]);
      const reviewer = await builtinPrincipal(client, tenant_id, 'reviewer');
      await events.write('audit', { tenant_id, space_id, type: 'reject', subject_id: id,
        principal_type: reviewer.type, principal_id: reviewer.id, channel: 'review',
        fields: { object_type: 'draft', event: 'reject', reason: note.reason, before: { state: 'pending' },
          after: { state: 'rejected', decision: next } } }, client);
      counts.set(tenant_id, (counts.get(tenant_id) ?? 0) + 1);
    }
    return [...counts].map(([tenant_id, count]) => ({ tenant_id, count }));
  });
}

export async function runReviewBatch(db: Database, env: NodeJS.ProcessEnv = process.env,
  signal = new AbortController().signal) {
  return (await reviewBatch(db, env, signal)).processed;
}

export async function reviewBatch(db: Database, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const startedAt = new Date();
  const runs = new Map<string, ReviewRun>();
  let tenantInProgress: string | undefined;
  let batchFailed = false;
  let lastError: ReviewError | null = null;
  try {
    const processed = await processBatch();
    return { processed, lastError };
  } catch (error) {
    if (tenantInProgress) ensureRun(tenantInProgress).error ??= 'review_batch_error';
    else batchFailed = true;
    throw error;
  } finally {
    await Promise.all([...runs].map(([tenantId, run]) => {
      const error = run.error ?? (batchFailed ? 'review_batch_error' : null);
      return jobs.record(db, tenantId, 'review', error ? 'failed' : signal.aborted ? 'cancelled' : 'succeeded', startedAt, error);
    }));
  }

  function ensureRun(tenantId: string) {
    let run = runs.get(tenantId);
    if (!run) {
      run = {};
      runs.set(tenantId, run);
    }
    return run;
  }

  async function processBatch() {
    const limit = positiveInteger(env.REVIEW_BATCH_SIZE, 20);
    if (signal.aborted) return 0;
    let processed = 0;
    for (const tenantId of await expireReviewRuns(db, limit)) {
      ensureRun(tenantId).error ??= 'interrupted';
      lastError = 'interrupted';
      processed++;
    }
    for (const { tenant_id, count } of await rejectDisabledAgentDrafts(db, limit - processed, signal)) {
      ensureRun(tenant_id);
      processed += count;
    }
    const remaining = limit - processed;
    if (!remaining || signal.aborted) return processed;
    const principals = await db.query<Principal>(`
      select id, tenant_id, 'user' as principal_type from app_user
      union all select id, tenant_id, 'agent' from agent where disabled_at is null and not builtin`);
    const candidates: { id: string; background: boolean; created_at: Date; review_retry_at: Date | null; principal: Principal }[] = [];
    for (const principal of principals) {
      if (signal.aborted) return processed;
      tenantInProgress = principal.tenant_id;
      const drafts = await db.query<Omit<typeof candidates[number], 'principal'>>(`
        select d.id, d.channel is not distinct from 'curate' as background, d.created_at, d.review_retry_at from draft d join space s on s.id = d.space_id
        where s.tenant_id = $3 and ${eligibleForReview} and d.principal_id = $1 and d.principal_type = $2
        order by background, d.review_retry_at nulls first, d.created_at, d.id limit $4`,
      [principal.id, principal.principal_type, principal.tenant_id, remaining]);
      candidates.push(...drafts.map(draft => ({ ...draft, principal })));
    }
    // Submitted drafts go before the curator's. New drafts go first so a retrying batch does not hold up the rest.
    const checkedAt = (draft: typeof candidates[number]) => draft.review_retry_at?.getTime() ?? 0;
    candidates.sort((a, b) => Number(a.background) - Number(b.background) || checkedAt(a) - checkedAt(b)
      || a.created_at.getTime() - b.created_at.getTime() || a.id.localeCompare(b.id));
    if (!candidates.length || signal.aborted) return processed;
    tenantInProgress = undefined;
    for (const { id, principal } of candidates.slice(0, remaining)) {
      if (signal.aborted) break;
      tenantInProgress = principal.tenant_id;
      const handled = await db.withClient(async client => {
        // A session lock excludes other workers without holding row locks during the HTTP request.
        const key = "hashtextextended(current_schema() || ':draft_review:' || $1::text, 0)";
        const { rows: [claim] } = await client.query<{ acquired: boolean }>(
          `select pg_try_advisory_lock(${key}) as acquired`, [id]);
        if (!claim.acquired) return false;
        try {
          const rights = await access(db, principal);
          const draft = await db.one<Candidate>(`
            select d.*, ${spaceName} as space, ${submitterName} as submitter_name, p.body as target_body,
              case when p.id is not null then
                (select row_to_json(m) from (select ${pageManifestColumns}, p.kind, p.status) m) end as target,
              case when p.id is not null then jsonb_build_object('tags', p.tags, 'tags_locked', p.tags_locked)
              end as tags_expected
            from draft d join space s on s.id = d.space_id
            ${submitterJoins}
            left join page p on p.id = d.target_page_id and p.space_id = d.space_id
            where d.id = $1 and ${eligibleForReview} and s.tenant_id = $2
              and not exists (select 1 from conversation c join agent_run r on r.conversation_id = c.id
                where c.draft_id = d.id and r.status = 'running')`,
          [id, principal.tenant_id]);
          if (!draft || signal.aborted) return false;
          const job = ensureRun(principal.tenant_id);
          const attempt: ReviewAttempt = { deadline: Date.now() + builtinRunTimeMs };
          try {
            let assessment: Assessment | ReviewFailure;
            try {
              assessment = await assess(db, principal, rights, draft, signal, attempt);
            } catch (error) {
              if (signal.aborted || error instanceof BuiltinInterrupted) return false;
              if (!(error instanceof RunBudgetError)) throw error;
              assessment = { error: error.code };
            }

            let result;
            try {
              result = await publishAssessment(db, principal, id, attempt, signal, assessment);
            } catch (error) {
              if (!(error instanceof RunBudgetError) || error.code !== 'run_deadline') throw error;
              result = await publishAssessment(db, principal, id, attempt, signal, { error: error.code });
            }
            if (result?.error) {
              lastError = result.error;
              job.error ??= result.error;
            }
            return !!result;
          } catch (error) {
            if (signal.aborted || error instanceof BuiltinInterrupted) return false;
            throw error;
          } finally {
            attempt.stopHeartbeat?.();
            attempt.budget?.close();
          }
        } finally {
          await client.query(`select pg_advisory_unlock(${key})`, [id]);
        }
      });
      if (handled) processed++;
    }
    return processed;
  }
}

export const reviewIntervalMs = 30_000;
