import type { PoolClient } from 'pg';
import { z } from 'zod';
import { access } from '../access/index.ts';
import type { Access, Principal } from '../access/index.ts';
import {
  analysisChunks, bisectAnalysisChunk, boundedAnalysisResult, endTool, packAnalysis, quoteIn,
  ReviewModelError, runAnalysis
} from '../ai/index.ts';
import type {
  AnalysisBatchCounts, AnalysisChunk, AnalysisExecution, AnalysisOutcome, AnalysisRuntime, AnalysisStatus, ToolCall
} from '../ai/index.ts';
import { draftOpen, kind, uuid } from '../shared/index.ts';
import type { Database, Kind } from '../shared/index.ts';

const toolName = 'check_delete_coverage';
const tool = endTool(toolName, z.object({ candidates: z.array(uuid).max(5) }));
const reference = z.object({ page_id: uuid, rev: z.number().int(), space_id: uuid, kind });
const evidenceInput = z.object({ target: reference.pick({ page_id: true, rev: true }), candidates: z.array(reference) });
type EvidencePage = { id: string; rev: number; space_id: string; kind: Kind; title: string; body: string };
type Candidate = Omit<EvidencePage, 'body'> & { status: string; open: boolean };
type TargetDraft = { id: string; space_id: string; target_page_id: string; base_rev: number };
type Excluded = { page_id: string; reason: string };

const openRemoval = `exists (select 1 from draft d where d.id <> $3 and ${draftOpen}
  and ((d.op = 'delete' and d.target_page_id = p.id)
    or d.absorbed @> jsonb_build_array(jsonb_build_object('page_id', p.id))))`;
const metadata = `p.id, p.rev, p.space_id, p.kind, p.title, p.status, ${openRemoval} as open`;

const text = z.string().trim().min(1).refine(value => value.isWellFormed() && !value.includes('\u0000'));
const chunk = z.object({
  page_id: uuid, rev: z.number().int(), start: z.number().int(), end: z.number().int(),
  heading_path: z.string(), text: z.string()
});
const identifiedFact = z.object({ id: text, text, quote: text });
const extractionInput = z.object({ range_id: text, target: chunk });
const extractionOutput = z.union([
  z.strictObject({ range_id: text, facts: z.array(identifiedFact).min(1) }),
  z.strictObject({ range_id: text, empty_reason: text })
]);
const extract = {
  prompt: '../../prompts/delete-coverage-extract.md',
  name: 'submit_delete_facts',
  input: extractionInput,
  output: extractionOutput,
  expectedOutput({ target }: z.infer<typeof extractionInput>) {
    return 100 + 180 * Math.max(1, Math.ceil((target.end - target.start) / 160));
  },
  verify(input: z.infer<typeof extractionInput>, output: z.infer<typeof extractionOutput>) {
    if (output.range_id !== input.range_id) return;
    if ('facts' in output && (new Set(output.facts.map(fact => fact.id)).size !== output.facts.length
      || output.facts.some(fact => !quoteIn(input.target.text, fact.quote)))) return;
    return output;
  },
  split(input: z.infer<typeof extractionInput>) {
    return bisectAnalysisChunk(input.target)?.map((target, index) =>
      ({ ...input, target, range_id: 'r' + (Number(input.range_id.slice(1)) + index) }));
  }
};

const checkInput = z.object({
  range_id: text, target: chunk, facts: z.array(identifiedFact), fact_ids: z.array(text), candidates: z.array(chunk)
});
const item = z.object({
  fact_id: text, status: z.enum(['covered', 'partial', 'conflict', 'absent']),
  page_id: uuid.optional(), quote: text.optional(), missing: text.optional(), source_quote: text.optional()
});
const omission = z.object({ quote: text, note: text });
const checkOutput = z.object({ facts: z.array(item), omissions: z.array(omission) });
type CheckInput = z.infer<typeof checkInput>;
type Item = z.infer<typeof item>;
const check = {
  prompt: '../../prompts/delete-coverage-check.md',
  name: 'submit_delete_coverage',
  input: checkInput,
  output: checkOutput,
  expectedOutput: (input: CheckInput) => 256 + 320 * input.fact_ids.length,
  verify(input: CheckInput, output: z.infer<typeof checkOutput>) {
    const remaining = new Set(input.fact_ids);
    for (const { fact_id, status, page_id, quote, missing, source_quote } of output.facts) {
      if (!remaining.delete(fact_id)) return;
      if ((status === 'covered' || status === 'conflict' || page_id !== undefined || quote !== undefined)
        && (!page_id || !quote || !input.candidates.some(page => page.page_id === page_id && quoteIn(page.text, quote)))) return;
      if ((status === 'conflict' || source_quote !== undefined) && (!source_quote || !quoteIn(input.target.text, source_quote))) return;
      if (status === 'partial' && !missing) return;
    }
    if (remaining.size || output.omissions.some(({ quote }) => !quoteIn(input.target.text, quote))) return;
    return output;
  },
  split(input: CheckInput): CheckInput[] | undefined {
    const { candidates, fact_ids } = input;
    if (candidates.length > 1) {
      const middle = Math.ceil(candidates.length / 2);
      return [candidates.slice(0, middle), candidates.slice(middle)].map(candidates => ({ ...input, candidates }));
    }
    const pieces = bisectAnalysisChunk(candidates[0]);
    if (pieces) return pieces.map(piece => ({ ...input, candidates: [piece] }));
    if (fact_ids.length > 1) {
      const middle = Math.ceil(fact_ids.length / 2);
      return [fact_ids.slice(0, middle), fact_ids.slice(middle)].map(fact_ids => ({ ...input, fact_ids }));
    }
  }
};

type FinalFact = { id: string; text: string; source_quote: string } & (
  { status: 'covered'; page_id: string; quote: string }
  | { status: 'conflict'; page_id: string; quote: string }
  | { status: 'gap'; missing: string }
);
type Omission = z.infer<typeof omission> & { range_id: string };
type CoverageResult = {
  facts: FinalFact[];
  ranges: { range_id: string; target: Omit<AnalysisChunk, 'text'>; verified: boolean; empty_reason?: string }[];
  gaps: (Extract<FinalFact, { status: 'gap' }> | Omission)[];
  conflicts: Item[];
  omissions: Omission[];
  excluded: Excluded[];
  batches?: { extraction: AnalysisBatchCounts; coverage: AnalysisBatchCounts };
  error?: string;
};

export function deleteCoverageTool(runtime: AnalysisRuntime, principal: Principal, draft: TargetDraft,
  seen: Map<string, { id: string; rev: number; space_id: string }>) {
  const targetRef = { page_id: draft.target_page_id, rev: draft.base_rev };
  return {
    agent: 'reviewer' as const,
    stage: 'review' as const,
    spec: tool.spec,
    execute(call: ToolCall) {
      return runAnalysis<CoverageResult>(runtime, call, {
        name: toolName,
        initial: { input: { target: targetRef, candidates: [] }, spaceIds: [draft.space_id] },
        async execute(run) {
          const result: CoverageResult = { facts: [], ranges: [], gaps: [], conflicts: [], omissions: [], excluded: [] };
          let ids: string[];
          try {
            ids = [...new Set(tool.parse(call).candidates.map(id => id.toLowerCase()))];
          } catch (error) {
            if (!(error instanceof ReviewModelError)) throw error;
            return { status: 'failed', result: { ...result, error: error.code } };
          }
          const evidence = await readCoverageEvidence(run, principal, draft, targetRef, ids, result.excluded);
          if ('error' in evidence) {
            return { status: evidence.error === 'source_changed' ? 'failed' : 'incomplete',
              result: { ...result, error: evidence.error } };
          }
          const { target, candidates } = evidence;
          for (const { id, rev, space_id } of [target, ...candidates]) seen.set(id, { id, rev, space_id });
          if (!candidates.length) return { status: 'incomplete', result: { ...result, error: 'no_candidates' } };
          return checkCoverage(run, target, candidates, result);
        },
        short: shortCoverage
      });
    }
  };
}

function readCoverageEvidence(run: AnalysisExecution, principal: Principal, draft: TargetDraft,
  targetRef: { page_id: string; rev: number }, ids: string[], excluded: Excluded[]) {
  return run.read(async tx => {
    const { read_space_ids } = await access(tx, principal);
    const { rows } = await tx.query<Candidate>(`select ${metadata}
      from page p where p.id = any($1::uuid[]) and p.space_id = any($2::uuid[])`,
    [[draft.target_page_id, ...ids], read_space_ids, draft.id]);
    const byId = new Map(rows.map(row => [row.id, row]));
    const target = byId.get(draft.target_page_id);
    const selected: Candidate[] = [];
    for (const id of ids) {
      const page = byId.get(id);
      const reason = id === draft.target_page_id ? 'source_page' : !page ? 'unreadable_or_missing'
        : page.status !== 'active' ? 'not_active' : page.space_id !== draft.space_id ? 'different_space'
        : page.open ? 'pending_removal' : undefined;
      if (reason) excluded.push({ page_id: id, reason });
      else if (page) selected.push(page);
    }
    const input = {
      target: targetRef, candidates: selected.map(({ id, rev, space_id, kind }) => ({ page_id: id, rev, space_id, kind }))
    };
    return {
      input, spaceIds: [draft.space_id],
      async read(tx) {
        if (!target || target.rev !== draft.base_rev || target.status !== 'active' || target.space_id !== draft.space_id) {
          return { error: 'source_changed' } as const;
        }
        if (!selected.length) return { error: 'no_candidates' } as const;
        const { read_space_ids } = await access(tx, principal);
        if (!read_space_ids.includes(draft.space_id)) return { error: 'source_changed' } as const;
        const all = [target, ...selected];
        const { rows } = await tx.query<EvidencePage>(`select p.id, p.rev, p.space_id, p.kind, p.title, p.body
          from page p join unnest($1::uuid[], $2::int[]) as fixed(id, rev) using (id, rev)
          where p.space_id = $3 and p.status = 'active'`,
        [all.map(page => page.id), all.map(page => page.rev), draft.space_id]);
        const byId = new Map(rows.map(page => [page.id, page]));
        const fixedTarget = byId.get(target.id);
        if (!fixedTarget) return { error: 'source_changed' } as const;
        const candidates = selected.flatMap(({ id }) => {
          const page = byId.get(id);
          if (page) return [page];
          excluded.push({ page_id: id, reason: 'candidate_changed' });
          return [];
        });
        return { target: fixedTarget, candidates };
      }
    };
  });
}

async function checkCoverage(run: AnalysisExecution, target: EvidencePage, candidates: EvidencePage[],
  result: CoverageResult): Promise<AnalysisOutcome<CoverageResult>> {
  const extraction = await run.stage(extract);
  const coverage = await run.stage(check);
  const templateFact = { id: 'r000.f000', text: '', quote: '' };
  const sampleCandidate = { page_id: candidates[0].id, rev: candidates[0].rev, start: 0, end: 1,
    heading_path: '', text: candidates[0].body[Symbol.iterator]().next().value ?? '' };
  const rangeTemplate = { range_id: 'r000', facts: [templateFact], fact_ids: [templateFact.id], candidates: [sampleCandidate] };
  function targetFits(target: AnalysisChunk, room: number) {
    const input = { range_id: rangeTemplate.range_id, target };
    return extraction.fits(input) && coverage.fits({ ...rangeTemplate, target }, room + extract.expectedOutput(input));
  }
  const planned = analysisChunks(target,
    part => targetFits(part, Math.max(512, Math.floor(coverage.available / 2))),
    part => targetFits(part, 512));
  const extracted: Awaited<ReturnType<typeof extraction.run>> = [];
  for (const target of planned) {
    extracted.push(...await extraction.run({ range_id: 'r' + (extracted.length + 1), target }));
  }

  const candidatesById = new Map(candidates.map(page => [page.id, page]));
  for (const { input: { target: range, range_id }, data: output } of extracted) {
    const { text: _body, ...location } = range;
    result.ranges.push({ range_id, target: location, verified: !!output,
      ...(output && 'empty_reason' in output && { empty_reason: output.empty_reason }) });
    if (!output) continue;
    const facts = 'facts' in output
      ? output.facts.map((fact, index) => ({ ...fact, id: range_id + '.f' + (index + 1) })) : [];
    const base = { range_id, target: range, facts };
    const fits = (fact_ids: string[], candidates: AnalysisChunk[]) => coverage.fits({ ...base, fact_ids, candidates });
    const factBatches = facts.length ? packAnalysis(facts.map(fact => fact.id), ids => fits(ids, [sampleCandidate])) : [[]];
    const findings = new Map<string, Item[]>();
    const omissions = new Map<string, Omission>();
    for (const fact_ids of factBatches) {
      const chunks = candidates.flatMap(page => analysisChunks(page, chunk => fits(fact_ids, [chunk])));
      for (const candidates of packAnalysis(chunks, chunks => fits(fact_ids, chunks))) {
        for (const { data: verified } of await coverage.run({ ...base, fact_ids, candidates })) {
          if (!verified) continue;
          for (const item of verified.facts) {
            const items = findings.get(item.fact_id) ?? [];
            items.push(item);
            findings.set(item.fact_id, items);
          }
          for (const item of verified.omissions) omissions.set(item.quote, { ...item, range_id });
        }
      }
    }
    mergeFacts(result, facts, findings, target.kind, candidatesById);
    result.omissions.push(...omissions.values());
    result.gaps.push(...omissions.values());
  }

  const counts = [extraction.counts, coverage.counts];
  result.batches = { extraction: extraction.counts, coverage: coverage.counts };
  const complete = result.facts.length > 0 && counts.every(count => count.planned === count.complete);
  return { status: complete ? 'complete' : 'incomplete', result };
}

function mergeFacts(result: CoverageResult, facts: CheckInput['facts'], findings: Map<string, Item[]>,
  sourceKind: Kind, candidates: Map<string, EvidencePage>) {
  for (const { quote: source_quote, ...fact } of facts) {
    const items = findings.get(fact.id) ?? [];
    const conflicts = items.filter(item => item.status === 'conflict');
    const covered = items.filter(item => item.status === 'covered');
    const destination = covered.find(item => sourceKind !== 'rule' || candidates.get(item.page_id!)?.kind === 'rule');
    const finding = conflicts[0] ?? destination;
    const final: FinalFact = finding ? {
      ...fact, source_quote, status: finding.status === 'conflict' ? 'conflict' : 'covered',
      page_id: finding.page_id!, quote: finding.quote!
    } : {
      ...fact, source_quote, status: 'gap', missing: covered.length ? 'pinned_source'
        : items.find(item => item.status === 'partial')?.missing ?? (items.length ? 'absent' : 'unverified')
    };
    result.facts.push(final);
    if (final.status === 'gap') result.gaps.push(final);
    result.conflicts.push(...conflicts);
  }
}

function shortCoverage(result_id: string, { status, result }: AnalysisOutcome<CoverageResult>) {
  const preview = (value: string) => Array.from(value).slice(0, 80).join('');
  return boundedAnalysisResult({
    result_id, status, facts: result.facts.length, gaps: result.gaps.length, conflicts: result.conflicts.length,
    ...(result.error && { error: result.error }), batches: result.batches
  }, {
    excluded: result.excluded,
    unresolved: [...result.gaps.map(gap => preview('note' in gap ? gap.note : gap.missing)),
      ...result.conflicts.map(conflict => preview(conflict.source_quote!))].slice(0, 3),
    evidence: result.facts.filter(fact => fact.status !== 'gap').slice(0, 3).map(fact =>
      ({ page_id: fact.page_id, quote: preview(fact.quote) }))
  });
}

export async function coverageForVerdict(db: Database | PoolClient, runId: string, resultId?: string | null) {
  const sql = 'select input, status, result, space_ids from agent_result where run_id = $1 and tool = $2';
  type Row = { input: unknown; status: AnalysisStatus; result: CoverageResult | null; space_ids: string[] };
  const params = resultId === undefined ? [runId, toolName] : [runId, toolName, resultId];
  const query = sql + (resultId === undefined ? ' limit 1' : ' and tool_call_id = $3');
  return 'one' in db ? db.one<Row>(query, params) : (await db.query<Row>(query, params)).rows[0];
}

export function approvedCoverage(row: Awaited<ReturnType<typeof coverageForVerdict>>) {
  if (row?.status !== 'complete' || !row.result?.facts.length || row.result.gaps.length || row.result.conflicts.length) return;
  const facts = row.result.facts.filter(fact => fact.status === 'covered');
  if (facts.length !== row.result.facts.length) return;
  const input = evidenceInput.safeParse(row.input);
  if (!input.success) return;
  return { input: input.data, facts, spaceIds: row.space_ids };
}

export function coverageRejection(row: Awaited<ReturnType<typeof coverageForVerdict>> | undefined) {
  if (!row) return '删除未通过：未做覆盖核对，不能确认源页内容已有去处。';
  const result = row.result;
  if (row.status !== 'complete' || !result) {
    return `删除未通过：覆盖核对未完成（${result?.error ?? row.status}），不能确认源页内容已有去处。`;
  }
  const lines = [
    ...result.conflicts.map(item => `冲突：${item.source_quote ?? item.fact_id}`),
    ...result.gaps.map(gap => 'note' in gap ? `未抽取：${gap.quote}（${gap.note}）`
      : `未覆盖：${gap.text}（${gap.missing}）`)
  ];
  const head = '删除未通过：以下内容在候选页中没有去处，先并入存续页再提交删除。\n';
  return Array.from(head + lines.join('\n')).slice(0, 4096).join('');
}

export async function currentCoverageReason(tx: PoolClient, rights: Access, draft: TargetDraft,
  coverage: NonNullable<ReturnType<typeof approvedCoverage>>) {
  const { input, facts, spaceIds } = coverage;
  if (input.target.page_id !== draft.target_page_id || input.target.rev !== draft.base_rev
    || spaceIds.some(id => !rights.read_space_ids.includes(id))) return;
  const used = new Set(facts.map(fact => fact.page_id));
  const candidates = input.candidates.filter(page => used.has(page.page_id));
  if (used.size !== candidates.length) return;
  const refs = [input.target, ...candidates];
  const { rows } = await tx.query<Candidate>(`select ${metadata}
    from page p where p.id = any($1::uuid[]) and p.space_id = any($2::uuid[]) for update`,
  [refs.map(page => page.page_id), rights.read_space_ids, draft.id]);
  const pages = new Map(rows.map(page => [page.id, page]));
  if (refs.some(ref => {
    const page = pages.get(ref.page_id);
    return !page || page.rev !== ref.rev || page.status !== 'active' || page.open || page.space_id !== draft.space_id;
  })) return;
  return Array.from(facts.map(fact => `${fact.text} → ${pages.get(fact.page_id)!.title}`).join('\n')).slice(0, 4096).join('');
}
