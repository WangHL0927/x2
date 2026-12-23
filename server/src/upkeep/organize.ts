import type { PoolClient } from 'pg';
import { checkEntryTool, organizeTools, shortBodyLimit, writeEntryTool } from '../ai/index.ts';
import type { loadOrganizer, ReviewFailure, ToolCall } from '../ai/index.ts';
import { maxOverviewEntries } from '../intake/index.ts';
import type { OrganizePlan } from '../intake/index.ts';
import { blockProblems, detailBody, markdownBlocks, overviewEntries } from '../memory/index.ts';
import type { startBuiltinRun } from '../memory/index.ts';
import { isOverview, staleDetail, unarrangedPage } from '../shared/index.ts';
import type { Kind } from '../shared/index.ts';
import type { Task } from '../tasks/index.ts';

type Text = { id: string; rev: number; title: string; body: string };
type Overview = Text & { slots: number };
type Material = { title: string; pinned: boolean } & (
  | { mode: 'split'; page: Text; blocks: string[] }
  | { mode: 'group'; pages: Text[]; overviews: Overview[] }
  | { mode: 'refresh'; overview: Text; details: (Text & { before: string | null })[] });
export type Arrangement = { plan: OrganizePlan; target?: { id: string; rev: number };
  title?: string; kind?: Kind; reason: string };
export type ArrangeOutcome = Arrangement | { duplicates: string[][] } | { no_change: true; reason: string } | ReviewFailure;
type Organizer = Exclude<Awaited<ReturnType<typeof loadOrganizer>>, { unavailable: string }>;
type Run = Awaited<ReturnType<typeof startBuiltinRun>>;

const submitAttempts = 3;
const titleLimit = 40;
const nearbyOverviews = 3;
const entryRetries = ['ai_call_failed', 'ai_output_truncated', 'ai_invalid_json', 'ai_invalid_response'];

export async function readMaterial(client: PoolClient, task: Task): Promise<Material | undefined> {
  const { mode } = task.input;
  const { rows: pages } = await client.query<Text & { kind: Kind; oversized: boolean; arranged: boolean }>(`
    select p.id, p.rev, p.title, p.body, p.kind, char_length(p.body) > $3 as oversized, not (${unarrangedPage}) as arranged
    from page p where p.space_id = $1 and p.id = any($2::uuid[]) and p.status = 'active' order by p.id`,
  [task.space_id, task.page_ids, shortBodyLimit]);
  const [first] = pages;
  if (pages.length !== task.page_ids.length) return;
  const pinned = first.kind === 'rule';
  const text = ({ id, rev, title, body }: Text) => ({ id, rev, title, body });
  if (mode === 'refresh') {
    const lines = overviewEntries(first.body);
    const { rows: details } = await client.query<Text>(`
      select p.id, p.rev, p.title, p.body from page p
      where p.overview_id = $1 and ${staleDetail('p')} order by p.id`, [first.id]);
    if (!details.length) return;
    return { mode, title: first.title, pinned, overview: text(first),
      details: details.map(page => ({ ...page, before: lines.get(page.id)?.entry ?? null })) };
  }
  // A retry may find pages that no longer need this, or that no longer belong together.
  if (pages.some(page => page.arranged || (page.kind === 'rule') !== pinned)) return;
  if (mode === 'split') return !first.oversized ? undefined : { mode, title: first.title, pinned, page: text(first), blocks: markdownBlocks(first.body) };
  const { rows: overviews } = pinned ? { rows: [] } : await client.query<Overview>(`
    select o.id, o.rev, o.title, o.body,
      $3::int - (select count(*)::int from page member where member.overview_id = o.id) as slots
    from page o join page_chunk near on near.page_id = o.id
    join page_chunk own on own.page_id = any($2::uuid[])
    where o.space_id = $1 and o.status = 'active' and ${isOverview('o')}
      and (select count(*) from page member where member.overview_id = o.id) < $3
    group by o.id order by min(near.embedding operator(public.<=>) own.embedding), o.id limit $4`,
  [task.space_id, task.page_ids, maxOverviewEntries, nearbyOverviews]);
  return { mode: 'group', title: first.title, pinned, pages: pages.map(text), overviews };
}

export function materialInput(material: Material) {
  if (material.mode === 'split') {
    return { title: material.title, blocks: material.blocks.map((text, index) => ({ n: index + 1, text })) };
  }
  const numbered = (pages: Text[]) => pages.map(({ title, body }, index) => ({ n: index + 1, title, body }));
  if (material.mode === 'group') {
    return { pages: numbered(material.pages), overviews: numbered(material.overviews),
      ...(material.pinned && { pinned: true }) };
  }
  return { title: material.title };
}

function numberProblems(numbers: number[], count: number) {
  return [
    ...(numbers.some(number => number < 1 || number > count) ? [`Page numbers go from 1 to ${count}`] : []),
    ...(new Set(numbers).size < numbers.length ? ['List each page once'] : [])
  ];
}

function titleProblems(titles: string[]) {
  return titles.flatMap(title => Array.from(title).length > titleLimit
    ? [`Title exceeds ${titleLimit} characters: ${title}`] : []);
}

type Submitted<T extends keyof typeof organizeTools> = ReturnType<typeof organizeTools[T]['parse']>;

async function submit<T extends keyof typeof organizeTools>(run: Run, { prompts, model, prompt_version }: Organizer,
  mode: T, check: (data: Submitted<T>) => string[]): Promise<{ data: Submitted<T> } | ReviewFailure> {
  let problems: string[] | undefined;
  for (let attempt = 0; attempt < submitAttempts; attempt++) {
    const result = await run.stage<Submitted<T>>('organize', prompts[mode], organizeTools[mode] as {
      spec: typeof organizeTools[T]['spec']; parse(call: ToolCall): Submitted<T> },
    problems && { problems, stage: 'organize' }, undefined, [], []);
    if ('error' in result) return result;
    problems = check(result.data);
    if (!problems.length) return result;
  }
  return { error: 'ai_invalid_response', model, prompt_version };
}

type Topic = { title: string; intro?: string | null };
type Detail = { title: string; body: string; current?: string | null };

// Each entry gets its own two requests. Written together with the structure, the reasoning outgrew the output limit,
// and checking a whole overview at once missed most of the entries that had lost a condition.
async function writeEntries(run: Run, { prompts }: Organizer, topic: Topic, details: Detail[]):
  Promise<{ entries: string[] } | ReviewFailure> {
  async function ask<T>(...request: Parameters<typeof run.ask<T>>) {
    const result = await run.ask(...request);
    return 'error' in result && entryRetries.includes(result.error) ? run.ask(...request) : result;
  }
  const entries = [];
  for (const { title, body, current } of details) {
    const detail = { title, body };
    const written = await ask('write_entry', prompts.write, writeEntryTool, { topic, detail, ...(current && { current }) });
    if ('error' in written) return written;
    const { entry } = written.data;
    const checked = await ask('check_entry', prompts.check, checkEntryTool, { entry, detail });
    if ('error' in checked) return checked;
    entries.push(checked.data.entry ?? entry);
  }
  return { entries };
}

export async function arrange(run: Run, organizer: Organizer, material: Material): Promise<ArrangeOutcome> {
  if (material.mode === 'split') {
    const { page, blocks } = material;
    const result = await submit(run, organizer, 'split', data => 'no_change' in data ? [] : [
      ...blockProblems(blocks.length, data.details), ...titleProblems([data.title, ...data.details.map(detail => detail.title)]),
      ...(data.details.length > maxOverviewEntries ? [`A split allows at most ${maxOverviewEntries} details`] : [])
    ]);
    if ('error' in result) return result;
    if ('no_change' in result.data) return result.data;
    const { title, intro, details, reason } = result.data;
    const written = await writeEntries(run, organizer, { title, intro },
      details.map(detail => ({ title: detail.title, body: detailBody(blocks, detail.blocks) })));
    if ('error' in written) return written;
    return { target: page, title, kind: material.pinned ? 'rule' : 'knowledge', reason,
      plan: { mode: 'split', intro, details: details.map((detail, index) => ({ ...detail, entry: written.entries[index] })) } };
  }

  if (material.mode === 'refresh') {
    const { overview, details } = material;
    const written = await writeEntries(run, organizer, { title: overview.title },
      details.map(({ title, body, before }) => ({ title, body, current: before })));
    if ('error' in written) return written;
    return { target: overview, reason: details.map(page => page.title).join('、'),
      plan: { mode: 'refresh', entries: details.map(({ id, rev, before }, index) =>
        ({ page_id: id, rev, before, entry: written.entries[index] })) } };
  }

  const { pages, overviews, pinned } = material;
  const result = await submit(run, organizer, 'group', ({ same, overview }) =>
    groupProblems(same, overview, pages.length, overviews, pinned));
  if ('error' in result) return result;
  const { same, overview, reason } = result.data;
  if (same.length) return { duplicates: same.map(numbers => numbers.map(number => pages[number - 1].id)) };
  if (!overview) return { no_change: true, reason };
  const members = [...new Set(overview.pages)].map(number => pages[number - 1]);
  const target = 'existing' in overview ? overviews[overview.existing - 1] : undefined;
  const topic = 'existing' in overview ? { title: target!.title } : { title: overview.title, intro: overview.intro };
  const written = await writeEntries(run, organizer, topic, members);
  if ('error' in written) return written;
  return { target, reason, ...(!target && { title: topic.title, kind: 'knowledge' as const }),
    plan: { mode: 'group', intro: topic.intro ?? '', entries: members.map(({ id, rev }, index) =>
      ({ page_id: id, rev, entry: written.entries[index] })) } };
}

function groupProblems(same: number[][], overview: Submitted<'group'>['overview'], count: number,
  overviews: Overview[], pinned: boolean) {
  const problems = numberProblems(same.flat(), count);
  if (same.some(set => set.length < 2)) problems.push('A set in `same` needs at least two pages');
  if (!overview) return problems;
  if (same.length || pinned) return [...problems, '`overview` must be null here'];
  const pages = [...new Set(overview.pages)];
  problems.push(...numberProblems(pages, count));
  if ('existing' in overview) {
    const target = overviews[overview.existing - 1];
    if (!target) problems.push(`Overview ${overview.existing} does not exist`);
    else if (pages.length > target.slots) problems.push(`Overview ${overview.existing} has room for ${target.slots} more`);
    if (!pages.length) problems.push('List at least one page, or set `overview` to null');
  } else {
    if (pages.length < 3) problems.push('A new overview needs at least three pages');
    problems.push(...titleProblems([overview.title]));
  }
  return problems;
}
