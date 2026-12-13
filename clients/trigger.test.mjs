import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./intake/trigger.mjs', import.meta.url));
const execHeader = 'Script completed\nWall time 0.0 seconds\nOutput:\n';
const submitReceipt = { draft_id: 'draft-demo' };
const mcpContent = value => [{ type: 'text', text: JSON.stringify(value) }];
const codexTurn = text => ({ type: 'response_item', payload: { type: 'message', role: 'user',
  content: [{ type: 'input_text', text }] } });
const execCall = (call_id, input) => ({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id, input } });
const execOutput = (call_id, ...blocks) => ({ type: 'response_item', payload: { type: 'custom_tool_call_output', call_id,
  output: blocks.map(text => ({ type: 'input_text', text })) } });
const wrapped = (callId, input, ...outputs) => [execCall(callId, input), execOutput(callId, execHeader, ...outputs.map(value => JSON.stringify(value)))];

async function fixture(t, host = 'claude', server = 'x2') {
  const dir = await mkdtemp(join(tmpdir(), 'x2-trigger-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { ...process.env, PATH: dir, ORCA_CLI_BIN_DIR: '', CLAUDE_CONFIG_DIR: join(dir, 'claude'),
    CODEX_HOME: join(dir, 'codex'), X2_INTAKE_TRIGGER: '', X2_INTAKE_EVERY_TURNS: '', X2_INTAKE_CONTEXT_TOKENS: '' };
  const statePath = id => join(env[host === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'], 'x2-intake', 'state', `${id}.json`);
  const transcript = join(dir, 'transcript.jsonl');
  const orca = async (shell, bin = dir) => {
    await writeFile(join(bin, 'orca'), '#!/bin/sh\n' + shell + '\n', { mode: 0o700 });
  };
  await orca('printf \'%s\\n\' \'{"result":{"automations":[]}}\'');
  const invoke = (id, hook_event_name, fields = {}) => {
    const result = spawnSync(process.execPath, [script, host, server], {
      input: JSON.stringify({ session_id: id, hook_event_name, ...fields }), encoding: 'utf8', env
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    return result.stdout.trim();
  };
  const stop = (id, fields = {}) => invoke(id, 'Stop', { stop_hook_active: false, ...fields });
  const check = (id, fields, prompt = '请看这段实现') => {
    assert.equal(stop(id, fields), '');
    const { hookSpecificOutput } = JSON.parse(invoke(id, 'UserPromptSubmit', { prompt }));
    assert.equal(hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    return hookSpecificOutput.additionalContext;
  };
  return {
    dir, env, orca, statePath, transcript, invoke, stop, check,
    state: async id => JSON.parse(await readFile(statePath(id), 'utf8')),
    records: records => writeFile(transcript, records.map(record => JSON.stringify(record)).join('\n')),
    prompt: (id, prompt = '请看这段实现', fields = {}) => assert.equal(invoke(id, 'UserPromptSubmit', { prompt, ...fields }), ''),
    compact: (id, fields = {}) => invoke(id, 'PreCompact', fields)
  };
}

test('classifies first prompt markers once and keeps ordinary Orca conversations interactive', async t => {
  const f = await fixture(t);
  const skipped = [
    ['worker', 'You are working inside Orca, a multi-agent IDE. You are a dispatched worker.', 'orca-worker'],
    ['dispatch', 'Context first.\nYour task ID is: task_abc123\nRun orca orchestration send --task-id task_abc123 --dispatch-id ctx_def456', 'orca-worker'],
    ['scheduled', '<scheduled-task source="desktop">', 'automation:<scheduled-task']
  ];
  for (const [id, prompt, reason] of skipped) {
    f.prompt(id, prompt);
    f.prompt(id, '记住这个决定');
    assert.deepEqual(await f.state(id), { classification: 'skip', reason, turnsSinceCheck: 0, signal: false, lastCheckAt: null });
    assert.equal(f.stop(id), '');
    assert.equal(f.compact(id), '');
  }
  f.prompt('interactive', '请检查这个接口', { entrypoint: 'orca' });
  f.prompt('interactive', 'Task ID 出现在普通对话的第二轮');
  f.prompt('coordinator', 'hello 这里启动的会话需要协调后续工作', { entrypoint: 'orca', promptSource: 'sdk' });
  assert.equal((await f.state('interactive')).turnsSinceCheck, 2);
  assert.equal((await f.state('coordinator')).classification, 'interactive');
  f.prompt('mentions-ids', '帮我看下这个 Task ID 和 Dispatch ID 是什么意思', { entrypoint: 'orca' });
  assert.equal((await f.state('mentions-ids')).classification, 'interactive');
});

test('matches normalized Orca automation prompts and keeps the first-turn classification', async t => {
  const f = await fixture(t);
  const start = '今天进行定时审核 '.repeat(8);
  const automations = { result: { automations: [
    { name: 'scheduled review', prompt: `  \r\n${start}  接着核对其他内容` },
    { name: 'short prompt', prompt: '  检查\r\n 归档  ' }
  ] } };
  await f.orca(`test "$*" = 'automations list --json' || exit 1\nprintf '%s\\n' '${JSON.stringify(automations)}'`);
  f.prompt('long', `${start.slice(0, 60).replaceAll(' ', ' \n ')} 这是 Orca 附加内容`);
  f.prompt('long', '后来的一条普通消息');
  f.prompt('short', '检查\n 归档 追加说明');
  f.prompt('other', '检查这个项目');
  assert.equal((await f.state('long')).reason, 'automation:scheduled review');
  assert.equal((await f.state('short')).reason, 'automation:short prompt');
  assert.equal((await f.state('other')).classification, 'interactive');
});

test('falls back to the generic scheduled task marker when Orca lookup fails', async t => {
  const f = await fixture(t);
  await f.orca('exit 127');
  f.prompt('fallback', '<scheduled-task>');
  f.prompt('unmatched', '<scheduled-task-example>');
  assert.equal((await f.state('fallback')).reason, 'automation:<scheduled-task');
  assert.equal((await f.state('unmatched')).classification, 'interactive');
  await f.orca('printf not-json');
  f.prompt('invalid-json', '<scheduled-task trigger="auto">');
  assert.equal((await f.state('invalid-json')).reason, 'automation:<scheduled-task');

  const bin = join(f.dir, 'alternate-bin');
  await mkdir(bin);
  f.env.ORCA_CLI_BIN_DIR = bin;
  await rm(join(f.dir, 'orca'));
  await f.orca('printf \'%s\\n\' \'{"result":{"items":[{"name":"alternate","prompt":"检查总结"}]}}\'', bin);
  f.prompt('alternate', '检查总结\r\n开始');
  assert.equal((await f.state('alternate')).reason, 'automation:alternate');
});

test('times out Orca lookup and still recognizes the generic scheduled task marker', async t => {
  const f = await fixture(t);
  await f.orca('exec /bin/sleep 5');
  f.prompt('timeout', '<scheduled-task trigger="auto">');
  assert.equal((await f.state('timeout')).reason, 'automation:<scheduled-task');
});

const user = (content, metadata) => ({ type: 'user', message: { role: 'user', content }, ...metadata });

test('uses transcript metadata, skips resume injections and honors the global off switch', async t => {
  const f = await fixture(t);
  await f.records([
    user('Task ID, host-only', { turnOrigin: 'host_synthetic', promptSource: 'system' }),
    user('This session is being continued. Task ID happened in a different chat.', { promptSource: 'system' }),
    user([{ type: 'text', text: '定时关闭前检查' }], { promptSource: 'system', isMeta: true })
  ]);
  f.prompt('system', '继续这段对话', { transcript_path: f.transcript });
  assert.equal((await f.state('system')).reason, 'promptSource:system');

  await f.records([user('第一条', { entrypoint: 'sdk-cli' })]);
  assert.equal(f.stop('headless', { transcript_path: f.transcript }), '');
  assert.equal((await f.state('headless')).reason, 'entrypoint:sdk-cli');
  f.prompt('other-entrypoint', '以后都这样', { entrypoint: 'other' });
  assert.equal((await f.state('other-entrypoint')).reason, 'entrypoint:other');

  f.prompt('late-transcript', '记住这条', { transcript_path: join(f.dir, 'not-written-yet.jsonl') });
  await f.records([user('记住这条', { entrypoint: 'sdk-cli' })]);
  assert.equal(f.stop('late-transcript', { transcript_path: f.transcript }), '');
  assert.equal((await f.state('late-transcript')).reason, 'entrypoint:sdk-cli');

  f.prompt('already-interactive', '记住这个决定');
  f.env.X2_INTAKE_TRIGGER = 'off';
  f.prompt('disabled', '以后都这样');
  assert.equal((await f.state('disabled')).reason, 'disabled');
  assert.equal(f.stop('already-interactive'), '');
  assert.equal(f.compact('already-interactive'), '');
  assert.equal((await f.state('already-interactive')).turnsSinceCheck, 1);
});

test('a signal queues one check for the next user prompt and active Stop preserves the count', async t => {
  const f = await fixture(t, 'codex');
  f.prompt('signal', 'Please REMEMBER this convention');
  assert.equal(f.stop('signal', { stop_hook_active: true }), '');
  assert.equal((await f.state('signal')).turnsSinceCheck, 1);
  assert.equal(f.stop('signal'), '');
  const state = await f.state('signal');
  assert.equal(state.turnsSinceCheck, 0);
  assert.equal(state.signal, false);
  assert.equal(state.lastCheckAt, new Date(state.lastCheckAt).toISOString());
  f.prompt('signal', 'Task ID, host-only', { turnOrigin: 'host_synthetic' });
  assert.deepEqual(await f.state('signal'), state);
  const { hookSpecificOutput } = JSON.parse(f.invoke('signal', 'UserPromptSubmit', { prompt: '下一轮' }));
  assert.equal(hookSpecificOutput.hookEventName, 'UserPromptSubmit');
  assert.match(hookSpecificOutput.additionalContext, /先调用 intake_standard/);
  assert.equal((await f.state('signal')).turnsSinceCheck, 1);
  f.prompt('signal', '再下一轮');
});

test('Stop applies the default six turns and accepts a positive integer override', async t => {
  const f = await fixture(t);
  f.env.X2_INTAKE_EVERY_TURNS = '2.5';
  for (let i = 1; i <= 5; i++) {
    f.prompt('turns');
    assert.equal(f.stop('turns'), '');
  }
  f.prompt('turns');
  f.check('turns');
  assert.equal(f.stop('turns'), '');

  f.env.X2_INTAKE_EVERY_TURNS = '2';
  f.prompt('override');
  assert.equal(f.stop('override'), '');
  f.prompt('override');
  f.check('override');
});

test('Claude context trigger counts growth since the last check from the latest request', async t => {
  const f = await fixture(t);
  const assistant = usage => ({ type: 'assistant', message: { usage, content: '跨分块'.repeat(30_000) } });
  const tokens = n => assistant({ input_tokens: n - 114_000, cache_read_input_tokens: 108_000, cache_creation_input_tokens: 6_000 });
  await f.records([user('第一条'), tokens(130_000), { type: 'assistant', message: {} }, { type: 'system' }]);
  f.env.X2_INTAKE_CONTEXT_TOKENS = 'not-an-integer';
  f.prompt('context', '第一条', { transcript_path: f.transcript });
  assert.equal(f.stop('context', { transcript_path: f.transcript }), '');
  assert.equal((await f.state('context')).contextAtCheck, 130_000);
  // A large fixed prompt alone no longer triggers once two turns have passed.
  f.prompt('context');
  assert.equal(f.stop('context', { transcript_path: f.transcript }), '');
  await f.records([user('第一条'), tokens(209_999)]);
  assert.equal(f.stop('context', { transcript_path: f.transcript }), '');
  assert.equal((await f.state('context')).pendingCheck, undefined);
  await f.records([user('第一条'), tokens(210_000)]);
  f.check('context', { transcript_path: f.transcript });
  assert.equal((await f.state('context')).contextAtCheck, 210_000);

  f.env.X2_INTAKE_CONTEXT_TOKENS = '4000';
  await f.records([user('第一条'), assistant({ input_tokens: 300_000 })]);
  assert.equal(f.stop('context', { transcript_path: f.transcript }), '');
  assert.equal((await f.state('context')).pendingCheck, undefined);
  // After compaction the context shrinks; growth is measured from the smaller size.
  f.prompt('context');
  await f.records([user('第一条'), assistant({ input_tokens: 10_000 })]);
  assert.equal(f.stop('context', { transcript_path: f.transcript }), '');
  assert.equal((await f.state('context')).contextAtCheck, 10_000);
  await f.records([user('第一条'), assistant({ input_tokens: 13_999 })]);
  assert.equal(f.stop('context', { transcript_path: f.transcript }), '');
  assert.equal((await f.state('context')).pendingCheck, undefined);
  await f.records([user('第一条'), assistant({ input_tokens: 14_000 })]);
  f.check('context', { transcript_path: f.transcript });
});

test('Codex recovers the first prompt and measures last request usage growth without adding cached input again', async t => {
  const f = await fixture(t, 'codex');
  const message = (text, metadata) => ({ type: 'response_item', payload: { role: 'user',
    content: [{ type: 'input_text', text }] }, ...metadata });
  const usage = input_tokens => ({ type: 'event_msg', payload: { type: 'token_count', info: {
    total_token_usage: { input_tokens: 900_000 }, last_token_usage: { input_tokens, cached_input_tokens: 110_000 }
  } } });
  const injected = message('# AGENTS.md instructions\nTask ID', { turnOrigin: 'host_synthetic' });
  await f.records([injected, message('You are working inside Orca'), message('记住这条')]);
  f.prompt('resume', '记住这条', { transcript_path: f.transcript });
  assert.equal((await f.state('resume')).reason, 'orca-worker');

  await f.records([injected, message('hello 这里启动的会话'), usage(119_999)]);
  f.prompt('codex-context', '继续处理', { transcript_path: f.transcript });
  f.prompt('codex-context');
  assert.equal(f.stop('codex-context', { transcript_path: f.transcript }), '');
  await f.records([message('普通请求'), usage(199_998), { type: 'event_msg', payload: { type: 'token_count', info: null } }]);
  assert.equal(f.stop('codex-context', { transcript_path: f.transcript }), '');
  assert.equal((await f.state('codex-context')).pendingCheck, undefined);
  await f.records([message('普通请求'), usage(199_999), { type: 'event_msg', payload: { type: 'token_count', info: null } }]);
  f.check('codex-context', { transcript_path: f.transcript });
  assert.equal(f.compact('codex-context'), '');
});

test('Claude PreCompact preserves evidence, malformed state allows hooks through, and stale state is removed', async t => {
  const f = await fixture(t);
  const stale = f.statePath('stale');
  await mkdir(dirname(stale), { recursive: true });
  await writeFile(stale, '{}');
  const expired = new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000);
  await utimes(stale, expired, expired);

  await f.records([user('请检查设计')]);
  assert.ok(f.compact('interactive', { transcript_path: f.transcript }));
  await assert.rejects(readFile(stale), { code: 'ENOENT' });
  await writeFile(f.statePath('corrupt'), '{');
  f.prompt('corrupt', '记住这条');
  assert.equal(f.stop('corrupt', { transcript_path: f.transcript }), '');
  assert.equal(f.compact('corrupt', { transcript_path: f.transcript }), '');
  assert.equal(await readFile(f.statePath('corrupt'), 'utf8'), '{');
  assert.equal(f.stop('../invalid-session'), '');
  const blockedHome = join(f.dir, 'blocked-home');
  await writeFile(blockedHome, 'not a directory');
  f.env.CLAUDE_CONFIG_DIR = blockedHome;
  f.prompt('unwritable', '记住这条');
  assert.equal(f.stop('unwritable', { transcript_path: f.transcript }), '');
  assert.equal(f.compact('unwritable', { transcript_path: f.transcript }), '');
});

test('Claude Stop skips the check when the same-turn submit call has a matching success receipt', async t => {
  const f = await fixture(t);
  const record = value => JSON.stringify(value) + '\n';
  await writeFile(f.transcript, record({ type: 'user', message: { content: '记住这个约定' } })
    + record({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_submit', name: 'mcp__x2__submit', input: {} }] } })
    + record({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_submit', content: mcpContent(submitReceipt) }] } }));
  f.prompt('submitted', '记住这个约定');
  assert.equal(f.stop('submitted', { transcript_path: f.transcript }), '');
  const state = await f.state('submitted');
  assert.equal(state.turnsSinceCheck, 0);
  assert.equal(state.signal, false);
  assert.equal(state.pendingCheck, undefined);
});

test('PostToolUse confirms submit only with a success receipt, even before the transcript shows the call', async t => {
  const f = await fixture(t);
  f.prompt('unconfirmed');
  assert.equal(f.invoke('unconfirmed', 'PostToolUse', { tool_name: 'mcp__x2__submit' }), '');
  assert.equal(f.stop('unconfirmed'), '');
  assert.equal((await f.state('unconfirmed')).turnsSinceCheck, 1);
  f.prompt('noted', '记住这个约定');
  assert.equal(f.invoke('noted', 'PostToolUse', { tool_name: 'mcp__x2__submit', tool_response: mcpContent(submitReceipt) }), '');
  assert.equal(f.stop('noted'), '');
  assert.equal((await f.state('noted')).turnsSinceCheck, 0);
  f.prompt('noted', '下一轮');
  assert.equal((await f.state('noted')).submittedThisTurn, false);
});

test('Claude injects prioritized reads and up to 10 candidates from the configured server', async t => {
  const f = await fixture(t, 'claude', 'memory');
  // Claude Code rollout shape with redacted tool_use, tool_result and MCP text payloads.
  const reply = (id, tool, input, result, is_error = false) => [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id, name: `mcp__${tool}`, input,
      caller: { type: 'direct' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, ...(is_error && { is_error }),
      content: [{ type: 'text', text: JSON.stringify(result) }] }] } }
  ];
  const prompt = id => f.prompt(id, '记住这条');
  const nextCheck = () => f.check('feedback', { transcript_path: f.transcript }, '记住这条');
  const hit = { id: 'hit', rev: 3, title: '命中的页' };
  const hits = Array.from({ length: 20 }, (_, i) => ({ id: `hit-${i}`, rev: 1, title: `命中页 ${i}` }));
  const query = { request_id: 'q-1', hits: [
    { id: 'p1', rev: 2, title: '搜索里的版本', snippet: '不要附正文' }, ...hits, hit
  ] };
  const page = { id: 'p1', rev: 1, title: '读过的版本', body: '不要附正文', request_id: 'read-1' };
  prompt('feedback');
  await f.records([
    ...reply('toolu_read', 'memory__read', { id: 'p1', rev: 1 }, page),
    ...reply('toolu_query', 'memory__query', { q: '示例' }, query),
    ...reply('toolu_other', 'elsewhere__read', { id: 'foreign' }, { ...page, id: 'foreign' }),
    ...reply('toolu_failed', 'memory__read', { id: 'failed' }, { ...page, id: 'failed' }, true)
  ]);
  const check = nextCheck();
  assert.match(check, /session_id "feedback"/);
  assert.deepEqual(JSON.parse(check.split('\n').at(-1)), [
    { id: 'p1', title: '读过的版本', rev: 1, request_id: 'read-1' },
    ...[...hits.slice(-8), hit].map(item => ({ ...item, request_id: 'q-1' }))
  ]);
  assert.doesNotMatch(nextCheck(), /^\[/m);

  const later = reply('toolu_later', 'memory__read', { id: 'p1', rev: 2 },
    { ...page, rev: 2, title: '后来读到的版本', request_id: 'read-2' });
  await appendFile(f.transcript, '\n' + later.map(row => JSON.stringify(row)).join('\n') + '\n');
  assert.deepEqual(JSON.parse(nextCheck().split('\n').at(-1)), [
    { id: 'p1', title: '后来读到的版本', rev: 2, request_id: 'read-2' }
  ]);
});

test('Codex injects pinned and regular search hits and excludes browse results from feedback', async t => {
  const f = await fixture(t, 'codex');
  const page = (id, title) => ({ id, title, rev: 1 });
  const pinned = page('pinned', '置顶页');
  const hit = page('hit', '命中页');
  f.prompt('feedback', 'Remember this');
  await f.records([
    ...wrapped('browse', 'text(await tools.mcp__x2__query({ q: "" }));',
      { request_id: 'q-browse', browse: true, hits: [page('browse', '浏览页')] }),
    ...wrapped('search', 'text(await tools.mcp__x2__query({ q: "demo" }));',
      { request_id: 'q-search', pinned: [pinned], hits: [hit] })
  ]);
  const check = f.check('feedback', { transcript_path: f.transcript });
  const candidates = JSON.parse(check.split('\n').at(-1));
  assert.deepEqual(new Set(candidates.map(({ id }) => id)), new Set([pinned.id, hit.id]));
});

test('Codex injects page reads from paired transcript tool calls', async t => {
  const f = await fixture(t, 'codex');
  f.prompt('feedback', 'Remember this');
  const result = { id: 'p1', request_id: 'r-1', rev: 2, title: '当前版本' };
  await f.records([
    { type: 'response_item', payload: { type: 'function_call', namespace: 'mcp__x2', name: 'read', call_id: 'read' } },
    { type: 'response_item', payload: { type: 'function_call_output', call_id: 'other', output: JSON.stringify(result) } },
    { type: 'response_item', payload: { type: 'function_call_output', call_id: 'read', output: [
      { type: 'input_text', text: 'Wall time: 0.0114 seconds\nOutput:' },
      { type: 'input_text', text: JSON.stringify(result) }
    ] } }
  ]);
  const check = f.check('feedback', { transcript_path: f.transcript });
  assert.deepEqual(JSON.parse(check.split('\n').at(-1)), [
    { id: 'p1', title: '当前版本', rev: 2, request_id: 'r-1' }
  ]);
  assert.equal(f.stop('feedback', { transcript_path: f.transcript, stop_hook_active: true }), '');
});

test('Codex exec recognizes submit and carries wrapped query and read results to the next normal check', async t => {
  const f = await fixture(t, 'codex', 'memory');
  // Codex rollout shape: JavaScript input with MCP envelopes or bare JSON in exec text blocks.
  const read = { id: 'p1', rev: 2, title: '已读页', body: '不要附正文', request_id: 'r-1' };
  const query = { request_id: 'q-1', hits: [{ id: 'p2', rev: 1, title: '命中页' }] };
  f.prompt('exec', 'Remember this');
  const rows = [codexTurn('Remember this'),
    ...wrapped('call_lookup', 'const results = await Promise.all([tools["mcp__memory__query"]({q: "demo"}), tools.mcp__memory__read({id: "p1"})]);\nfor (const r of results) text(r);',
      { content: mcpContent(query) }, read),
    ...wrapped('call_submit', 'const result = await tools.mcp__memory__submit({});\ntext(result);',
      { content: mcpContent(submitReceipt) })];
  await f.records(rows);
  const stop = () => f.stop('exec', { transcript_path: f.transcript });
  assert.equal(stop(), '');
  assert.equal((await f.state('exec')).turnsSinceCheck, 0);
  assert.equal((await f.state('exec')).signal, false);

  f.prompt('exec', '普通的一轮');
  rows.push(codexTurn('普通的一轮'));
  await f.records(rows);
  assert.equal(stop(), '');

  f.prompt('exec', 'Remember the other detail');
  rows.push(codexTurn('Remember the other detail'), ...wrapped('call_other',
    '// tools.mcp__memory__submit({})\ntext("tools.mcp__memory__submit({})");\nawait tools.mcp__elsewhere__submit({});', {}));
  await f.records(rows);
  const check = f.check('exec', { transcript_path: f.transcript }, 'Remember one more detail');
  assert.deepEqual(JSON.parse(check.split('\n').at(-1)), [
    { id: 'p1', title: '已读页', rev: 2, request_id: 'r-1' },
    { id: 'p2', title: '命中页', rev: 1, request_id: 'q-1' }
  ]);
  rows.push(codexTurn('Remember one more detail'));
  await f.records(rows);
  const next = f.check('exec', { transcript_path: f.transcript });
  assert.doesNotMatch(next, /^\[/m);

  for (const [id, field, output] of [
    ['exec-content', 'content', mcpContent(submitReceipt)],
    ['exec-text', 'content[0].text', submitReceipt]
  ]) {
    await f.records([codexTurn('Remember this'), ...wrapped(id,
      'text((await tools.mcp__memory__submit({})).' + field + ');', output)]);
    f.prompt(id, 'Remember this');
    assert.equal(f.stop(id, { transcript_path: f.transcript }), '');
    const state = await f.state(id);
    assert.equal(state.pendingCheck, undefined);
    assert.equal(state.turnsSinceCheck, 0);
  }
});

test('Codex exec recognizes complete same-block JSON and skips truncated and unattributable mixed results', async t => {
  const f = await fixture(t, 'codex');
  const input = 'text(await tools.mcp__x2__read({}));';
  const read = id => ({ id, rev: 2, title: id, request_id: `request-${id}` });
  const envelope = id => JSON.stringify({ content: mcpContent(read(id)) });
  await f.records([
    execCall('complete', input), execOutput('complete', execHeader + envelope('complete')),
    execCall('truncated', input), execOutput('truncated', execHeader + envelope('truncated').slice(0, -1)),
    execCall('trailing', input), execOutput('trailing', execHeader + envelope('trailing') + '\n[output truncated]'),
    ...wrapped('mixed', `${input}\ntext(await tools.mcp__elsewhere__read({}));`, read('unattributed'), read('foreign')),
    ...wrapped('dynamic', `${input}\ntext(await tools[other]({}));`, read('dynamic-unattributed'))
  ]);
  f.prompt('same-block', 'Remember the result');
  const check = f.check('same-block', { transcript_path: f.transcript });
  assert.deepEqual(JSON.parse(check.split('\n').at(-1)), [read('complete')]);
});

test('Codex does not reset the turn count for an untaken submit branch or an unattributed or failed receipt', async t => {
  const f = await fixture(t, 'codex');
  const input = 'text(await tools.mcp__x2__submit({}));';
  const receipt = { content: mcpContent(submitReceipt) };
  await f.records([codexTurn('ordinary prompt'),
    ...wrapped('untaken', `if (false) { ${input} } text({ skipped: true });`, { skipped: true }),
    ...wrapped('printed-only', `if (false) { ${input} } text(${JSON.stringify(receipt)});`, receipt),
    execCall('unpaired', input), execOutput('wrong-id', JSON.stringify(receipt)),
    ...wrapped('mixed', `if (false) { ${input} } text(await tools.mcp__elsewhere__submit({}));`, receipt),
    ...wrapped('failed', input, { ...receipt, isError: true }),
    ...wrapped('failed-content', 'text((await tools.mcp__x2__submit({})).content);', mcpContent({ error: 'failed' })),
    ...wrapped('sliced-content', 'text((await tools.mcp__x2__submit({})).content[0].text.slice(0, 500));', submitReceipt)
  ]);
  f.prompt('submit-confirmation');
  assert.equal(f.stop('submit-confirmation', { transcript_path: f.transcript }), '');
  assert.equal((await f.state('submit-confirmation')).turnsSinceCheck, 1);
});

test('Codex still queues a check after an unterminated 180 KB exec script', async t => {
  const f = await fixture(t, 'codex');
  const input = '/*x'.repeat(60_000);
  await f.records([codexTurn('Remember this'), ...wrapped('malformed', input, { content: mcpContent(submitReceipt) })]);
  f.prompt('malformed', 'Remember this');
  f.check('malformed', { transcript_path: f.transcript });
});

test('Stop resumes after an oversized transcript row and lists at most ten titles and IDs', async t => {
  const f = await fixture(t, 'codex');
  const prompt = () => f.prompt('oversized', 'Remember this');
  const nextCheck = () => f.check('oversized', { transcript_path: f.transcript }, 'Remember this');
  const hits = Array.from({ length: 12 }, (_, n) => ({ id: 'p' + n, rev: 1, title: '第 ' + n + ' 页' }));
  const call = { type: 'response_item', payload: { type: 'function_call', name: 'mcp__x2__query', call_id: 'query' } };
  const output = { type: 'response_item', payload: { type: 'function_call_output', call_id: 'query',
    output: JSON.stringify({ request_id: 'query-id', hits }) } };
  prompt();
  await f.records([call, { type: 'attachment', data: 'x'.repeat(5 * 1024 * 1024) }, output]);
  assert.doesNotMatch(nextCheck(), /^\[/m);
  assert.deepEqual(JSON.parse(nextCheck().split('\n').at(-1)),
    hits.slice(-10).map(page => ({ ...page, request_id: 'query-id' })));
  assert.doesNotMatch(nextCheck(), /^\[/m);
});

test('board hook injects separately from intake, acknowledges delivery, requests full after compact and tolerates downtime', async t => {
  const f = await fixture(t);
  const requests = [];
  const card = {
    space: 'user:whl', key: 'codex-fast-free', text: 'Codex 在 12-31 前 fast 模式免费',
    updated_by: { type: 'agent', name: 'codex' },
    updated_at: '2026-12-07T02:20:00Z', expires_at: '2026-12-30T16:00:00Z'
  };
  let emptied = false;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    requests.push({ path: req.url, authorization: req.headers.authorization, ...input });
    const removed = input.full ? [] : [{ space: 'user:whl', key: 'deploy-status', reason: 'expired' }];
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ code: 0, result: emptied
      ? { version: 6 + requests.length, full: true, cards: [], removed: [] }
      : { version: 6 + requests.length, full: Boolean(input.full), cards: [card], removed } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  const close = () => new Promise(resolve => server.close(resolve));
  t.after(async () => { if (server.listening) await close(); });
  const id = 'board-session';
  const invoke = (hook_event_name, prompt) => new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [script, 'claude', 'x2', url], {
      env: { ...f.env, X2_API_KEY: 'fixture-key', TZ: 'Asia/Shanghai' }
    }, (error, stdout, stderr) => {
      if (error) return reject(error);
      resolve({ stdout: stdout.trim(), stderr });
    });
    child.stdin.end(JSON.stringify({ session_id: id, hook_event_name, prompt }));
  });
  const context = output => JSON.parse(output.stdout).hookSpecificOutput.additionalContext;
  f.prompt(id, '记住这个决定');
  assert.equal(f.stop(id), '');
  const delivered = await invoke('UserPromptSubmit', '检查公告');
  const [announcement, intake] = context(delivered).split('\n\n');
  assert.match(announcement, /^\[x2 公告牌[^\n]+\n- user:whl\/codex-fast-free：Codex 在 12-31 前 fast 模式免费/);
  assert.match(announcement, /2026-12-07 10:20，2026-12-31 00:00 到期/);
  assert.match(announcement, /已移除：user:whl\/deploy-status（已过期）\n\[\/x2 公告牌\]$/);
  assert.match(intake, /入库/);
  assert.deepEqual(requests[0], { path: '/v1/board/delta', authorization: 'Bearer fixture-key',
    host: 'claude', session_id: id });
  await invoke('PreCompact');
  const reloaded = await invoke('UserPromptSubmit', '记住这条更正');
  assert.match(context(reloaded), /以下为当前全部公告，替换此前的公告/);
  assert.equal(requests[1]?.full, true);
  assert.equal(requests[1]?.ack, 7);
  emptied = true;
  const cleared = await invoke('UserPromptSubmit', '公告还在吗');
  assert.match(context(cleared), /替换此前的公告\n当前没有公告\n\[\/x2 公告牌\]/);
  await invoke('UserPromptSubmit', '再看一次');
  assert.equal(requests[3]?.ack, 9);
  await close();
  assert.equal(f.stop(id), '');
  const offline = await invoke('UserPromptSubmit', '服务已停止');
  assert.equal(offline.stderr, '');
  assert.match(context(offline), /入库/);
  assert.doesNotMatch(context(offline), /\[x2 公告牌/);
});

test('Cursor hook pulls and acknowledges board changes and schedules intake without usable credentials', async t => {
  const { dir, env } = await fixture(t);
  const requests = [];
  const card = {
    space: 'user:demo', key: 'release', text: '发布窗口已确认',
    updated_by: { type: 'agent', name: 'demo' },
    updated_at: '2026-12-07T02:20:00Z', expires_at: '2026-12-30T16:00:00Z'
  };
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    requests.push({ path: req.url, authorization: req.headers.authorization, ...input });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ code: 0, result: { version: 6 + requests.length,
      full: requests.length === 1 || input.full === true, cards: [card], removed: [] } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const cursor = join(dir, '.cursor');
  await mkdir(cursor);
  const name = 'local-x2';
  const url = 'http://127.0.0.1:' + server.address().port + '/mcp/';
  const configure = token => writeFile(join(cursor, 'mcp.json'), JSON.stringify({
    mcpServers: { [name]: { url, headers: { aUtHoRiZaTiOn: `Bearer ${token}` } } }
  }));
  await configure('fixture-mcp-key');
  const id = 'cursor-board-session';
  const invoke = (hook_event_name, fields = {}) => new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [script, 'cursor', name], {
      env: { ...env, HOME: dir, X2_API_KEY: 'fixture-env-key' }
    }, (error, stdout) => {
      if (error) return reject(error);
      resolve(stdout.trim());
    });
    child.stdin.end(JSON.stringify({ conversation_id: id, hook_event_name, ...fields }));
  });
  const submitPrompt = async prompt => JSON.parse(await invoke('beforeSubmitPrompt', { prompt }));
  const first = await submitPrompt('检查公告');
  assert.equal(first.continue, true);
  assert.match(first.additional_context, /发布窗口已确认/);
  assert.deepEqual(requests[0], { path: '/v1/board/delta', authorization: 'Bearer fixture-mcp-key',
    host: 'cursor', session_id: id });

  await submitPrompt('记住这个决定');
  assert.equal(requests[1]?.ack, 7);
  await invoke('stop');
  assert.match((await submitPrompt('继续')).additional_context, /x2 记忆检查/);

  assert.equal(await invoke('preCompact'), '');
  await submitPrompt('记住这个更正');
  assert.equal(requests.at(-1)?.full, true);

  const before = requests.length;
  await configure('${env:X2_API_KEY}');
  await invoke('stop');
  const intake = await submitPrompt('继续检查');
  assert.match(intake.additional_context, /x2 记忆检查/);
  assert.doesNotMatch(intake.additional_context, /\[x2 公告牌/);
  assert.equal(requests.length, before);
});
