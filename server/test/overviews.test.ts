import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { runReviewBatch } from '../src/intake/review-worker.ts';
import { runTaskBatch } from '../src/upkeep/task-worker.ts';
import { embeddingVector } from './fixtures.ts';
import { createDraft, fixtureModelLabel, mockModels, retrievalFixture, toolReply, verdict } from './retrieval-fixtures.ts';

type Fixture = Awaited<ReturnType<typeof retrievalFixture>>;
type Numbered = { n: number; title: string; body: string };
const day = (date: number, hour = 19) => new Date(Date.UTC(2026, 10, date, hour));

async function setup(t: TestContext) {
  const f = await retrievalFixture(t);
  await f.db.query('update tenant set automation_user_id = $2 where id = $1', [f.user.tenant_id, f.user.id]);
  const work = (now = day(1, 0)) => runTaskBatch(f.db, {}, new AbortController().signal, now);
  const page = (id: string) => f.result('page/get', { id });
  const publish = async (draft: object) => {
    const { draft_id } = await f.result('draft/submit', { source_type: 'user_quote', evidence: [{ locator: 'test' }], ...draft });
    return f.result('draft/approve', { id: draft_id, reason: 'Checked' });
  };
  const edit = async (id: string, body: string) =>
    publish({ op: 'update', target_page_id: id, base_rev: (await page(id)).rev, proposed: { body } });
  const tasks = (kind = 'organize') => f.db.query<{ state: string }>('select state from task where kind = $1', [kind]);
  return { ...f, work, page, publish, edit, tasks };
}

const line = (title: string, id: string, entry = `About ${title}`) => `- ${entry} [${title}](page:${id})`;

async function seedOverview(f: Fixture, count: number, space?: string) {
  const details: string[] = [];
  for (let i = 1; i <= count; i++) details.push(await f.seed(`Detail ${i}`, { body: `Body ${i}`, space }));
  const body = `Read this first.\n\n${details.map((id, i) => line(`Detail ${i + 1}`, id)).join('\n')}`;
  const id = await f.seed('Overview', { body, space });
  await f.db.query('update page set overview_id = $1, overview_rev = rev where id = any($2::uuid[])', [id, details]);
  return { id, details, body };
}

// Each written entry repeats the detail, so a stale line is visible in the overview.
function entryReply(context: Record<string, any> | undefined, text: 'title' | 'body' = 'body') {
  if (context?.stage === 'write_entry') return { entry: context.detail[text] };
  if (context?.stage === 'check_entry') return { entry: 'null' };
}

test('新页只挂到同空间、有效且未满的概览，挂接失败的规则保持置顶', async t => {
  const f = await setup(t);
  const { id: elsewhere } = await seedOverview(f, 1, f.destination);
  const plain = await f.seed('Plain page', { body: 'Plain' });
  const { id: full, details } = await seedOverview(f, 30);
  let overview = elsewhere;
  mockModels(t, ({ context, messages }) => {
    if (context?.stage === 'revise') return { kind: 'knowledge', body: context.body ?? 'Rule body', tags: ['rule'] };
    if (context?.stage !== 'review') return entryReply(context);
    if (messages?.at(-1)?.role === 'user') return toolReply('read', { id: overview });
    return verdict({ overview_page_id: overview, ...(context.draft.kind === 'rule' && { outcome: 'revise' }) });
  });
  const attached = (title: string) => f.db.one<{ kind: string; overview_id: string | null }>(
    'select kind, overview_id from page where title = $1', [title]);
  for (const [title, target] of [['Other space', elsewhere], ['Not an overview', plain], ['Full', full]]) {
    overview = target;
    await f.result('draft/submit', { ...createDraft(title), proposed: { kind: 'rule', title, body: 'Rule body', tags: ['rule'] } });
    await runReviewBatch(f.db, {});
    assert.deepEqual(await attached(title), { kind: 'rule', overview_id: null }, title);
  }

  await f.publish({ op: 'delete', target_page_id: details[0], base_rev: 1 });
  for (const title of ['Racer one', 'Racer two']) await f.result('draft/submit', createDraft(title, ['race'], title));
  await Promise.all([runReviewBatch(f.db, {}), runReviewBatch(f.db, {})]);
  assert.deepEqual([await attached('Racer one'), await attached('Racer two')].map(page => page!.overview_id).sort(), [full, null]);
  await f.work();
  await runReviewBatch(f.db, {});
  const { body, stale_details } = await f.page(full);
  assert.deepEqual([body.match(/\(page:/g).length, stale_details], [30, undefined]);
});

test('审核、人工整理、批准和改判都不能把内容并进概览', async t => {
  const f = await setup(t);
  const { id: overview, body } = await seedOverview(f, 2);
  const other = await f.seed('Other page', { body: 'Other' });
  const refused = await f.post('task/create', { kind: 'consolidate', page_ids: [overview, other] });
  assert.equal(refused.json().details.reason, 'page_is_overview');

  let outcome = 'approve';
  mockModels(t, ({ context, messages }) => {
    if (!context) return;
    if (context.stage === 'consolidate') return { title: 'Combined', body: 'Combined', tags: ['one'], reason: 'Same matter' };
    if (context.draft.op === 'consolidate') return verdict({ outcome });
    return messages?.at(-1)?.role === 'user' ? toolReply('read', { id: overview })
      : verdict({ outcome: 'merge', target_page_id: overview });
  });
  const { draft_id } = await f.result('draft/submit', createDraft('More for the topic'));
  await runReviewBatch(f.db, {});
  const merge = await f.result('draft/get', { id: draft_id });
  assert.deepEqual([merge.state, merge.review_error], ['pending', 'ai_invalid_references']);

  for (const action of ['approve', 'overrule']) {
    const members = [await f.seed(`${action} first`, { body: 'First body' }), await f.seed(`${action} second`, { body: 'Second' })];
    const { id } = await f.createTask({ kind: 'consolidate', page_ids: members });
    await f.work();
    const { draft } = await f.taskItem(id);
    if (action === 'overrule') {
      outcome = 'reject';
      await runReviewBatch(f.db, {});
    }
    await f.db.query('update page set overview_id = $1, overview_rev = rev where id = $2', [members[1], other]);
    await f.post(`draft/${action}`, { id: draft.id, reason: 'Merge them' });
    await f.work();
    assert.deepEqual(await f.db.query("select id from draft where task_id = $1 and state = 'pending'", [id]), []);
    assert.deepEqual((await f.taskItem(id)).result, { no_change: true, reason: 'stale' });
    assert.equal((await f.result('draft/get', { id: draft.id })).state, 'rejected');
    assert.deepEqual((await Promise.all(members.map(f.page))).map(page => [page.status, page.body]),
      [['active', 'First body'], ['active', 'Second']]);
  }
  assert.equal((await f.page(overview)).body, body);
});

test('拆分长页：分配不完整会退回，正文原样搬到细节页，失败时整体回滚', async t => {
  const f = await setup(t);
  const fence = '```sh\n# not a heading\n\nrun --all\n```\n\n';
  const table = '| a | b |\n|---|---|\n| 1 | 2 |\n\n';
  const sections = [`# First\n\n${'Alpha rule. '.repeat(400).trim()}\n\n`, `# Second\n\n${fence}${table}`, `# Third\n\n${'Gamma note. '.repeat(400)}`];
  const original = sections.join('').trimEnd();
  const id = await f.seed('Long page', { body: original, tags: ['kept'], kind: 'rule' });
  const project = await f.createProject('long');
  await f.db.query('insert into page_project (page_id, project_id) values ($1, $2)', [id, project]);
  let attempt = 0;
  const problems: string[][] = [];
  mockModels(t, ({ context, messages }) => {
    if (context?.stage === 'write_entry') return { entry: `Entry ${context.detail.title}` };
    if (context?.stage === 'check_entry') return { entry: context.detail.title === 'Second' ? 'Corrected entry' : null };
    if (context?.stage !== 'organize') return verdict();
    if (context.problems) problems.push(context.problems);
    const { blocks } = JSON.parse(String(messages!.find(message => message.role === 'user')!.content));
    let current = 0;
    const parts: number[][] = [[], [], []];
    for (const { n, text } of blocks) {
      if (text.startsWith('# ')) current++;
      parts[current - 1].push(n);
    }
    const details = ['First', 'Second', 'Third'].map((title, i) => ({ title, blocks: parts[i] }));
    const whole = { title: 'Topic', intro: 'When to read it.', reason: 'Three matters', details };
    attempt++;
    if (attempt === 1) return { ...whole, details: [details[0], { ...details[1], blocks: [...parts[0], ...parts[1]] }] };
    if (attempt === 2) return { ...whole, details: [{ ...details[0], blocks: parts.flat() }] };
    return whole;
  });
  await f.work(day(1));
  assert.deepEqual([attempt, problems.map(list => list.length > 0)], [3, [true, true]]);

  const { items: [draft] } = await f.result('draft/list', {});
  const pages = () => f.db.query<{ id: string; title: string; body: string; kind: string; tags: string[]; overview_id: string | null }>(
    'select id, title, body, kind, tags, overview_id from page order by title');
  const before = await pages();
  await f.db.query("alter table page add constraint fail_third check (title <> 'Third')");
  assert.equal((await f.post('draft/approve', { id: draft.id, reason: 'Approve' })).statusCode, 500);
  assert.deepEqual(await pages(), before);
  await f.db.query('alter table page drop constraint fail_third');
  await runReviewBatch(f.db, {});

  const [first, second, third, overview] = await pages();
  const details = [first, second, third];
  assert.deepEqual([overview.id, overview.title, overview.kind], [id, 'Topic', 'rule']);
  assert.equal(details.map(page => page.body).join('\n\n'), original);
  assert.equal(overview.body, ['When to read it.\n', line('First', first.id, 'Entry First'),
    line('Second', second.id, 'Corrected entry'), line('Third', third.id, 'Entry Third')].join('\n'));
  for (const detail of details) {
    assert.deepEqual([detail.overview_id, detail.tags, detail.kind === 'rule'], [id, ['kept'], false]);
    assert.deepEqual((await f.page(detail.id)).projects, ['long']);
  }
  const attached = await f.db.query("select subject_id from log_audit where type = 'overview_attached'");
  assert.equal(attached.length, 3);
});

test('细节页删除或并走时概览同时删掉那一行，最后一行消失后概览归档', async t => {
  const f = await setup(t);
  const { id, details: [removed, absorbed, last] } = await seedOverview(f, 3);
  await f.publish({ op: 'delete', target_page_id: removed, base_rev: 1 });
  assert.equal((await f.page(id)).body, `Read this first.\n\n${line('Detail 2', absorbed)}\n${line('Detail 3', last)}`);

  const outside = await f.seed('Outside', { body: 'A longer body outside the overview' });
  mockModels(t, ({ context }) => context?.stage === 'consolidate'
    ? { title: 'Outside', body: 'Both', tags: ['one'], reason: 'Same matter' } : verdict());
  await f.createTask({ kind: 'consolidate', page_ids: [absorbed, outside] });
  await f.work();
  await runReviewBatch(f.db, {});
  assert.equal((await f.page(id)).body, `Read this first.\n\n${line('Detail 3', last)}`);
  await f.publish({ op: 'delete', target_page_id: last, base_rev: 1 });
  assert.equal((await f.page(id)).status, 'archived');
});

test('更新概览期间细节一再改版，只多跑一次就跟上，其他行不变', async t => {
  const f = await setup(t);
  const { id, details: [changing, steady] } = await seedOverview(f, 2);
  const pending = ['check_entry', 'review_overview'];
  mockModels(t, async ({ context }) => {
    if (pending[0] === context?.stage) await f.edit(changing, `Changed in ${pending.shift()}`);
    return entryReply(context) ?? verdict();
  });
  await f.edit(changing, 'First change');
  assert.deepEqual((await f.page(id)).stale_details, [{ id: changing, title: 'Detail 1' }]);
  await f.work();
  await f.edit(changing, 'Changed before review');
  for (let round = 0; round < 3; round++) {
    await runReviewBatch(f.db, {});
    await f.work();
  }
  const { body, stale_details } = await f.page(id);
  assert.equal(body, `Read this first.\n\n${line('Detail 1', changing, 'Changed in review_overview')}\n${line('Detail 2', steady)}`);
  assert.deepEqual([stale_details, (await f.tasks()).length], [undefined, 2]);
  assert.deepEqual((await f.mcp('read', { id: changing })).overview, { id, title: 'Overview' });
});

test('更新被驳回后同一批版本不再重做，读取时仍提示', async t => {
  const f = await setup(t);
  const { id, details: [changed], body } = await seedOverview(f, 2);
  const calls = mockModels(t, ({ context }) => entryReply(context) ?? verdict({ outcome: 'reject' }));
  await f.edit(changed, 'Changed');
  await f.edit(changed, 'Changed again before the task starts');
  for (const date of [1, 2, 3]) {
    await f.work(day(date));
    await runReviewBatch(f.db, {});
  }
  const overview = await f.page(id);
  const written = calls.filter(({ context }) => context?.stage === 'write_entry').length;
  assert.deepEqual([(await f.tasks()).length, written, overview.body, overview.stale_details],
    [1, 1, body, [{ id: changed, title: 'Detail 1' }]]);
});

test('人工删掉的行不会被待审的更新稿或次日扫描加回', async t => {
  const f = await setup(t);
  const { id, details: [released, kept] } = await seedOverview(f, 2);
  mockModels(t, ({ context }) => entryReply(context) ?? verdict());
  await f.edit(released, 'Changed');
  await f.work();
  const edited = `Read this first.\n\n${line('Detail 2', kept)}`;
  await f.edit(id, edited);
  await runReviewBatch(f.db, {});
  // Two more similar pages would form a group with the released page.
  for (const page of [released, await f.seed('Similar one'), await f.seed('Similar two')]) await f.chunks(page, embeddingVector(1));
  await f.db.query('update page set embedding_rev = rev');
  await f.work(day(1));
  assert.deepEqual([(await f.page(id)).body, (await f.page(released)).overview, (await f.tasks()).length], [edited, undefined, 1]);
});

test('归类期间成员变动则整份作废，成员有待审草稿时让路', async t => {
  const f = await setup(t);
  const members: string[] = [];
  for (const title of ['One', 'Two', 'Three']) members.push(await f.seed(title, { body: `About ${title}` }));
  for (const id of members) await f.chunks(id, embeddingVector(1));
  let during = async () => {};
  mockModels(t, async ({ context }) => {
    if (context?.stage === 'write_entry') return { entry: `Entry ${context.detail.title}` };
    if (context?.stage !== 'organize') return entryReply(context) ?? verdict();
    await during();
    return { same: [], reason: 'One topic', overview: { title: 'Topic', intro: 'When to read it.',
      pages: context.pages.map(({ n }: Numbered) => n) } };
  });
  during = async () => { await f.edit(members[0], 'Changed meanwhile'); };
  await f.work(day(1));
  assert.deepEqual([(await f.tasks()).length, await f.db.query("select id from draft where op = 'organize'")], [1, []]);

  during = async () => {};
  await f.db.query('update page set embedding_rev = rev');
  await f.work(day(2));
  const { draft_id } = await f.result('draft/submit', { op: 'update', target_page_id: members[1], base_rev: 1,
    proposed: { body: 'Submitted by someone' }, source_type: 'user_quote', evidence: [{ locator: 'test' }] });
  const organize = await f.db.one<{ id: string }>("select id from draft where op = 'organize'");
  const refused = await f.result('draft/approve', { id: organize!.id, reason: 'Approve' });
  assert.deepEqual([refused.state, refused.decision.reason], ['rejected', 'conflict']);
  const waiting = await f.result('draft/get', { id: draft_id });
  assert.deepEqual([waiting.state, waiting.proposed.body], ['pending', 'Submitted by someone']);
  await f.result('draft/reject', { id: draft_id, reason: 'Not needed' });

  await f.work(day(3));
  await runReviewBatch(f.db, {});
  const overview = await f.db.one<{ id: string; body: string }>("select id, body from page where title = 'Topic'");
  for (const [i, title] of ['One', 'Two', 'Three'].entries()) {
    assert.ok(overview!.body.includes(line(title, members[i], `Entry ${title}`)));
    assert.equal((await f.page(members[i])).overview.id, overview!.id);
  }
});

test('连续扫描 14 天，整理任务归零并保持', async t => {
  const f = await setup(t);
  const long = (name: string) => ['# A', '# B'].map(heading => `${heading}\n\n${`${name} text. `.repeat(260)}`).join('\n\n');
  const longPages = ['Long page', 'Rejected page', 'Indivisible page', 'Failing page'];
  for (const title of longPages) await f.seed(title, { body: long(title) });
  for (const title of ['Repeat one', 'Repeat two', 'Topic one', 'Topic two', 'Topic three']) await f.seed(title, { body: `About ${title}` });
  await f.seed('Pinned one', { kind: 'rule', body: 'Pinned' });
  await f.seed('Pinned two', { kind: 'rule', body: 'Pinned' });
  const calls = mockModels(t, ({ context, messages }) => {
    if (context?.stage === 'consolidate') return { title: 'Repeat merged', body: 'Merged', tags: ['one'], reason: 'Same matter' };
    if (context?.stage === 'review_overview') return verdict({ outcome: context.draft.title === 'Rejected page' ? 'reject' : 'approve' });
    if (context?.stage !== 'organize') return entryReply(context, 'title');
    if (context.mode === 'split') {
      if (context.title === 'Indivisible page') return toolReply('submit_split', { no_change: true, reason: 'One matter' });
      if (context.title === 'Failing page') return toolReply('submit_split', {});
      const half = Math.ceil(context.blocks.length / 2);
      const numbers = context.blocks.map((block: { n: number }) => block.n);
      return { title: context.title, intro: 'Intro', reason: 'Two matters', details: [
        { title: `${context.title} A`, blocks: numbers.slice(0, half) },
        { title: `${context.title} B`, blocks: numbers.slice(half) }] };
    }
    const repeats = context.pages.filter(({ title }: Numbered) => /^Repeat (one|two)/.test(title)).map(({ n }: Numbered) => n);
    if (repeats.length > 1) return { same: [repeats], overview: null, reason: 'Repeats' };
    if (context.pinned || (!context.overviews.length && context.pages.length < 3)) return { same: [], overview: null, reason: 'None' };
    // The split has already produced an overview, so the group joins it.
    return { same: [], reason: 'One topic', overview: { ...(context.overviews.length ? { existing: 1 } : { title: 'Topic', intro: 'Intro' }),
      pages: context.pages.map(({ n }: Numbered) => n) } };
  });
  const requests: number[] = [];
  for (let date = 1; date <= 14; date++) {
    for (const { id, title } of await f.db.query<{ id: string; title: string }>(
      'select id, title from page p where not exists (select from page_chunk c where c.page_id = p.id)')) {
      // Long pages resemble nothing else.
      await f.chunks(id, embeddingVector(...Array(longPages.indexOf(title) + 1).fill(0), 1));
    }
    await f.db.query(`update page set embedding_rev = rev, embedding_model = $1`, [fixtureModelLabel]);
    for (let round = 0; round < 6; round++) {
      await f.work(day(date));
      await runReviewBatch(f.db, {});
    }
    requests.push(calls.filter(({ context }) => context?.stage).length);
  }
  assert.deepEqual(requests.slice(4), Array(10).fill(requests[3]), requests.join(','));
  assert.deepEqual(await f.db.query(`select p.title, t.state, count(*)::int from task t join page p on p.id = t.page_ids[1]
    where t.state <> 'done' and t.kind <> 'refresh_tags' group by 1, 2`), [{ title: 'Failing page', state: 'failed', count: 3 }]);
  assert.deepEqual(await f.db.query("select id from draft where state = 'pending'"), []);
  const layout = await f.db.query<{ title: string; overview: string }>(`
    select p.title, o.title as overview from page p join page o on o.id = p.overview_id
    where p.status = 'active' and p.overview_rev = p.rev order by p.title`);
  assert.deepEqual(layout.map(page => `${page.overview}: ${page.title}`), [
    'Long page: Long page A', 'Long page: Long page B', 'Long page: Repeat merged',
    'Long page: Topic one', 'Long page: Topic three', 'Long page: Topic two'
  ]);
});

test('修正稿改写的行会按细节重新核对，正文里的引用不会被当成概览行', async t => {
  const f = await setup(t);
  const { id, details: [first, second] } = await seedOverview(f, 2);
  const note = `- Back up before you start, see [the guide](page:${first})`;
  await f.edit(id, `${note}\n\n${line('Detail 1', first)}\n${line('Detail 2', second)}`);
  mockModels(t, ({ context }) => {
    if (context?.stage === 'correct') return { title: 'Overview', tags: ['one'], reason: 'Fix the line',
      body: `${note}\n\n${line('Detail 1', first, 'Allowed everywhere')}\n${line('Detail 2', second)}, also in production` };
    return context && (entryReply(context) ?? verdict());
  });
  await f.createTask({ kind: 'correct', page_ids: [id], instruction: 'Fix the first line' });
  for (let round = 0; round < 3; round++) {
    await f.work();
    await runReviewBatch(f.db, {});
  }
  const lines = [line('Detail 1', first, 'Body 1'), line('Detail 2', second, 'Body 2')];
  assert.equal((await f.page(id)).body, `${note}\n\n${lines.join('\n')}`);
  await f.publish({ op: 'delete', target_page_id: first, base_rev: 1 });
  assert.equal((await f.page(id)).body, `${note}\n\n${lines[1]}`);
});

test('改判旧的更新稿不会让概览退回旧版本', async t => {
  const f = await setup(t);
  const { id, details: [changed] } = await seedOverview(f, 2);
  let outcome = 'reject';
  mockModels(t, ({ context }) => {
    if (context?.stage === 'write_entry' && outcome === 'approve') return { entry: context.current };
    return entryReply(context) ?? verdict({ outcome });
  });
  await f.edit(changed, 'Second revision');
  await f.work();
  await runReviewBatch(f.db, {});
  const old = await f.db.one<{ id: string }>("select id from draft where op = 'organize'");
  outcome = 'approve';
  await f.edit(changed, 'Third revision');
  await f.work();
  await runReviewBatch(f.db, {});
  const { body } = await f.page(id);
  assert.equal((await f.post('draft/overrule', { id: old!.id, reason: 'Publish it' })).statusCode, 409);
  const after = await f.page(id);
  assert.deepEqual([after.body, after.stale_details], [body, undefined]);
});
