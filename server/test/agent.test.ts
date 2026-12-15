import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { buildServer } from '../src/main.ts';
import { mockModels, retrievalFixture, streamReply } from './retrieval-fixtures.ts';

const fetchLocal = fetch;

function events(body: string) {
  return body.trim().split('\n\n').map(frame => {
    const [event, data] = frame.split('\n');
    return { event: event.slice(7), data: JSON.parse(data.slice(6)) };
  });
}

test('会话标题检索在分页前过滤，保留归档与用户边界', async t => {
  const f = await retrievalFixture(t);
  for (const title of ['PC%_1', 'pc%_2', 'PCxyz', 'PC%_3']) {
    await f.db.query(`insert into conversation(tenant_id,user_id,title,archived_at)
      values ($1,$2,$3,case when $3 = 'PC%_3' then now() end)`, [f.user.tenant_id, f.user.id, title]);
  }
  const q = ' Pc%_ ';
  const first = await f.result('conversation/list', { q, rows: 1 });
  assert.equal(first.items.length, 1);
  assert.ok(first.next_cursor);
  const second = await f.result('conversation/list', { q, rows: 1, cursor: first.next_cursor });
  assert.equal(second.next_cursor, null);
  assert.deepEqual([first.items[0].title, second.items[0].title].sort(), ['PC%_1', 'pc%_2']);
  assert.equal((await f.result('conversation/list', { q: '  ' })).items.length, 3);
  assert.equal((await f.result('conversation/list', { q }, f.readerKey)).items.length, 0);
  assert.equal((await f.post('conversation/list', { q: 'x'.repeat(101) })).statusCode, 400);
});

test('完整对话', async t => {
  const f = await retrievalFixture(t);
  const pageId = await f.seed('X2 对话', { body: 'X2 记忆库' });
  const calls = mockModels(t, ({ stream, input, messages }) => {
    if (input) return;
    if (!stream) return '模型标题';
    if (messages?.length === 2) {
      return streamReply([
        { tool_calls: [{ index: 0, id: 'query-1', type: 'function', function: { name: 'query', arguments: '{"q":' } }] },
        { tool_calls: [{ index: 0, function: { arguments: '"X2 对话"}' } }] },
        { usage: { prompt_tokens: 11, completion_tokens: 4 } }
      ]);
    }
    return streamReply([{ content: messages?.length === 4 ? '查到了' : '继续回答' },
      { usage: { prompt_tokens: 12, completion_tokens: 3 } }]);
  });

  const reply = await f.post('conversation/send', { content: '查一下 X2 对话' });
  assert.equal(reply.statusCode, 200, reply.body);
  assert.match(reply.headers['content-type'] as string, /^text\/event-stream/);
  const first = events(reply.body);
  assert.deepEqual(first.map(({ event }) => event), ['run', 'message', 'message', 'delta', 'message', 'title', 'done']);
  const { conversation_id, run_id, user_message } = first[0].data;
  const toolCalls = [{ id: 'query-1', name: 'query', arguments: '{"q":"X2 对话"}' }];
  assert.deepEqual(first[1].data.tool_calls, toolCalls);
  assert.equal(first[2].data.tool_call_id, 'query-1');
  const result = JSON.parse(first[2].data.content);
  assert.equal(result.hits[0].id, pageId);
  assert.equal(first[4].data.content, '查到了');
  assert.equal(first[5].data.title, '模型标题');
  assert.deepEqual(first[6].data, { run_id });

  const saved = await f.result('conversation/get', { id: conversation_id });
  assert.deepEqual(saved.messages, [user_message, first[1].data, first[2].data, first[4].data]);
  assert.deepEqual(saved.messages.map(({ role, seq }: { role: string; seq: number }) => [role, seq]),
    [['user', 1], ['assistant', 2], ['tool', 3], ['assistant', 4]]);
  assert.equal(saved.runs[0].status, 'succeeded');
  assert.equal(saved.title, '模型标题');
  assert.equal(saved.title_source, 'model');

  const usage = await f.db.query(`select name, fields->'input_tokens' as tokens from log_job
    where type = 'model_call' and subject_id = $1 order by name, time`, [run_id]);
  assert.deepEqual(usage, [{ name: 'chat', tokens: 11 }, { name: 'chat', tokens: 12 }, { name: 'chat_title', tokens: 37 }]);
  await f.log(result.request_id);
  const access = await f.db.one('select channel, tool from log_access where request_id = $1', [result.request_id]);
  assert.deepEqual(access, { channel: 'assistant', tool: 'query' });
  const recall = await f.db.one(`select sum(value) as recalls from metric_page
    where name = 'page_recalls' and labels->>'page_id' = $1`, [pageId]);
  assert.deepEqual(recall, { recalls: 1 });

  const next = await f.post('conversation/send', { conversation_id, content: '继续' });
  assert.equal(next.statusCode, 200, next.body);
  assert.deepEqual(events(next.body).map(({ event }) => event), ['run', 'delta', 'message', 'done']);
  const [step1, step2, step3] = calls.filter(call => call.stream);
  assert.deepEqual(step1.tools?.map(tool => tool.type === 'function' && tool.function.name), ['query', 'read']);
  const assistant = { role: 'assistant', content: null,
    tool_calls: [{ id: 'query-1', type: 'function', function: { name: 'query', arguments: '{"q":"X2 对话"}' } }] };
  const tool = { role: 'tool', tool_call_id: 'query-1', content: first[2].data.content };
  assert.deepEqual(step2.messages?.slice(2), [assistant, tool]);
  assert.equal(step3.messages?.[0].role, 'system');
  assert.deepEqual(step3.messages?.slice(1), [
    { role: 'user', content: '查一下 X2 对话' }, assistant, tool,
    { role: 'assistant', content: '查到了' }, { role: 'user', content: '继续' }
  ]);
  assert.equal(calls.filter(call => call.context).length, 1);
});

test('权限', async t => {
  const f = await retrievalFixture(t);
  const visible = await f.seed('可见记录');
  const hidden = await f.seed('隐藏记录', { space: f.hidden });
  mockModels(t, ({ stream, messages }) => {
    if (!stream) return '模型标题';
    if (messages?.length === 2) {
      return streamReply([{ tool_calls: [
        { index: 0, id: 'browse', type: 'function', function: { name: 'query', arguments: '{}' } }
      ] }]);
    }
    return streamReply([{ content: '结束' }]);
  });
  const response = await f.post('conversation/send', { content: '看看可见的记录' });
  assert.equal(response.statusCode, 200, response.body);
  const stream = events(response.body);
  const id = stream[0].data.conversation_id;
  const tool = stream.find(item => item.event === 'message' && item.data.role === 'tool');
  assert.ok(tool);
  const hits = JSON.parse(tool.data.content).hits.map((hit: { id: string }) => hit.id);
  assert.ok(hits.includes(visible));
  assert.ok(!hits.includes(hidden));

  for (const [operation, body] of [
    ['get', { id }], ['send', { conversation_id: id, content: '续聊' }],
    ['rename', { id, title: '改名' }], ['archive', { id }]
  ] as const) {
    const other = await f.post('conversation/' + operation, body, f.readerKey);
    assert.equal(other.statusCode, 404, other.body);
  }
  assert.deepEqual(await f.result('conversation/list', {}, f.readerKey), { items: [], next_cursor: null });
  assert.equal((await f.post('conversation/send', { content: 'Agent 请求' }, f.agentKey)).statusCode, 403);
});

test('同一会话只跑一次', async t => {
  const f = await retrievalFixture(t);
  const waiting = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  mockModels(t, async ({ stream, messages }) => {
    if (!stream) return '模型标题';
    if (messages?.at(-1)?.content === '挂起') {
      waiting.resolve();
      await resume.promise;
    }
    return streamReply([{ content: '结束' }]);
  });
  const created = await f.post('conversation/send', { content: '开始' });
  assert.equal(created.statusCode, 200, created.body);
  const id = events(created.body)[0].data.conversation_id;

  const first = f.post('conversation/send', { conversation_id: id, content: '挂起' });
  await waiting.promise;
  try {
    const conflict = await f.post('conversation/send', { conversation_id: id, content: '并发' });
    assert.equal(conflict.statusCode, 409, conflict.body);
    assert.equal(conflict.json().details.reason, 'run_in_progress');
  } finally {
    resume.resolve();
    assert.equal((await first).statusCode, 200);
  }

  assert.equal(await f.result('conversation/archive', { id }), null);
  const archived = await f.post('conversation/send', { conversation_id: id, content: '归档后' });
  assert.equal(archived.statusCode, 409, archived.body);
  assert.equal(archived.json().details.reason, 'conversation_archived');
  assert.deepEqual(await f.result('conversation/list', {}), { items: [], next_cursor: null });
  assert.ok((await f.result('conversation/get', { id })).archived_at);
});

test('没跑完的运行', async t => {
  const f = await retrievalFixture(t);
  const app = buildServer(f.db);
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => app.close());
  const calls = mockModels(t, async ({ stream, messages }, signal) => {
    if (!stream) return '模型标题';
    if (messages?.at(-1)?.content === '模型失败') return new Response('{}', { status: 500 });
    if (messages?.at(-1)?.content === '中途断开') {
      const reply = streamReply([{ content: '未完成的文本' }]);
      const first = (await reply.text()).split('\n\n', 1)[0] + '\n\n';
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(first));
          signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        }
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    }
    return streamReply([{ content: '可以再发' }]);
  });
  for (const [content, status, error] of [
    ['模型失败', 'failed', 'ai_provider_error'], ['中途断开', 'cancelled', null]
  ] as const) {
    const before = calls.length;
    let id: string;
    if (status === 'failed') {
      const reply = await f.post('conversation/send', { content });
      assert.equal(reply.statusCode, 200, reply.body);
      const first = events(reply.body);
      id = first[0].data.conversation_id;
      assert.equal(first.at(-1)?.event, 'error');
      assert.equal(first.at(-1)?.data.reason, error);
    } else {
      const controller = new AbortController();
      const response = await fetchLocal(address + '/v1/conversation/send', { method: 'POST',
        headers: { authorization: 'Bearer ' + f.userKey, 'content-type': 'application/json' },
        signal: controller.signal, body: JSON.stringify({ content }) });
      assert.equal(response.status, 200);
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      try {
        while (!buffer.includes('event: delta') || !buffer.endsWith('\n\n')) {
          const part = await reader.read();
          assert.equal(part.done, false);
          buffer += part.value;
        }
        const first = events(buffer);
        id = first[0].data.conversation_id;
        assert.equal(first[1].data.text, '未完成的文本');
      } finally {
        controller.abort();
        reader.releaseLock();
      }
    }
    for (let attempt = 0; attempt < 50; attempt++) {
      if ((await f.result('conversation/get', { id })).runs[0].status !== 'running') break;
      await setTimeout(10);
    }
    const saved = await f.result('conversation/get', { id });
    assert.deepEqual(saved.messages.map(({ content }: { content: string }) => content), [content]);
    assert.equal(saved.runs[0].status, status);
    assert.equal(saved.runs[0].error, error);
    if (status === 'cancelled') assert.equal(calls.length - before, 1);
    const next = await f.post('conversation/send', { conversation_id: id, content: '再发' });
    assert.equal(next.statusCode, 200, next.body);
    assert.equal(events(next.body).at(-1)?.event, 'done');
  }
});

test('回答用完请求额度时跳过可选标题', async t => {
  const f = await retrievalFixture(t);
  await f.db.query(`update agent_profile set max_requests = 1
    from agent where agent.id = agent_profile.agent_id and agent.name = 'assistant'`);
  const calls = mockModels(t, ({ stream }) => stream ? streamReply([{ content: '回答完成' }]) : '模型标题');
  const reply = await f.post('conversation/send', { content: '请回答' });
  const frames = events(reply.body);
  const saved = await f.result('conversation/get', { id: frames[0].data.conversation_id });
  assert.deepEqual([frames.at(-1)?.event, saved.runs[0].status, saved.messages.at(-1).content, saved.title_source],
    ['done', 'succeeded', '回答完成', 'auto']);
  assert.deepEqual(calls.map(call => call.stream), [true]);
});

test('请求额度上限', async t => {
  const f = await retrievalFixture(t);
  await f.db.query(`update agent_profile set max_requests = 2
    from agent where agent.id = agent_profile.agent_id and agent.builtin and agent.name = 'assistant'`);
  const calls = mockModels(t, ({ stream, messages, tool_choice }) => {
    if (!stream) return '模型标题';
    if (tool_choice === 'none' && messages?.[1].content === '遵守') return streamReply([{ content: '完成' }]);
    return streamReply([{ tool_calls: [
      { index: 0, id: tool_choice === 'none' ? 'last' : 'first', type: 'function',
        function: { name: 'query', arguments: '{}' } }
    ] }]);
  });
  for (const [content, status] of [['遵守', 'succeeded'], ['不遵守', 'failed']]) {
    const reply = await f.post('conversation/send', { content });
    assert.equal(reply.statusCode, 200, reply.body);
    const stream = events(reply.body);
    const saved = await f.result('conversation/get', { id: stream[0].data.conversation_id });
    assert.equal(saved.runs[0].status, status);
    if (status === 'failed') {
      assert.equal(saved.runs[0].error, 'run_request_quota');
      assert.equal(stream.at(-1)?.data.reason, 'run_request_quota');
    } else assert.equal(stream.at(-1)?.event, 'done');
  }
  assert.deepEqual(calls.filter(call => call.stream).map(call => call.tool_choice), [undefined, 'none', undefined, 'none']);
});

test('长会话压缩', async t => {
  const f = await retrievalFixture(t);
  process.env.AGENT_COMPACT_KEEP_RUNS = '1';
  t.after(() => { delete process.env.AGENT_COMPACT_KEEP_RUNS; });
  const calls = mockModels(t, ({ stream, context, messages }) => {
    if (!stream) return context?.messages
      ? Response.json({ choices: [{ message: { content: '压缩后的首轮摘要' } }] })
      : '模型标题';
    const last = messages?.at(-1)?.content;
    if (last === '第一轮问题') return streamReply([{ tool_calls: [
      { index: 0, id: 'first-run', type: 'function', function: { name: 'query', arguments: '{}' } }
    ] }]);
    return streamReply([{ content: last === '第二轮问题' ? '第二轮回答' : '回答' }]);
  });
  const first = await f.post('conversation/send', { content: '第一轮问题' });
  assert.equal(first.statusCode, 200, first.body);
  const id = events(first.body)[0].data.conversation_id;
  const second = await f.post('conversation/send', { conversation_id: id, content: '第二轮问题' });
  assert.equal(second.statusCode, 200, second.body);
  await f.db.query(`update agent_profile set context_window = 6_000, max_output_tokens = 512
    from agent where agent.id = agent_profile.agent_id and agent.builtin and agent.name = 'assistant'`);
  const third = await f.post('conversation/send', { conversation_id: id, content: '第三轮问题' });
  assert.equal(third.statusCode, 200, third.body);
  assert.equal(events(third.body)[1].event, 'compacting');

  const compact = calls.find(call => call.context?.messages);
  assert.ok(compact);
  assert.deepEqual(compact.context?.messages.map(({ role }: { role: string }) => role), ['user', 'assistant', 'tool', 'assistant']);
  assert.equal(compact.context?.messages[0].content, '第一轮问题');
  const thirdStep = calls.filter(call => call.stream).at(-1)!;
  assert.match(thirdStep.messages?.[0].content as string, /压缩后的首轮摘要/);
  assert.deepEqual(thirdStep.messages?.slice(1), [
    { role: 'user', content: '第二轮问题' }, { role: 'assistant', content: '第二轮回答' },
    { role: 'user', content: '第三轮问题' }
  ]);
  const saved = await f.result('conversation/get', { id });
  const firstMessages = events(first.body).filter(event => event.event === 'message');
  assert.equal(saved.summary_seq, firstMessages.at(-1)?.data.seq);
  assert.deepEqual(saved.messages.map(({ seq }: { seq: number }) => seq), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('摘要被截断时保留原摘要游标', async t => {
  const f = await retrievalFixture(t);
  process.env.AGENT_COMPACT_KEEP_RUNS = '1';
  t.after(() => { delete process.env.AGENT_COMPACT_KEEP_RUNS; });
  const calls = mockModels(t, ({ stream, context }) => {
    if (stream) return streamReply([{ content: '回答' }]);
    if (context?.messages) return Response.json({
      choices: [{ finish_reason: 'length', message: { content: '可读取但被截断的摘要' } }]
    });
    return '标题';
  });
  const first = await f.post('conversation/send', { content: '第一轮问题' });
  const id = events(first.body)[0].data.conversation_id;
  await f.post('conversation/send', { conversation_id: id, content: '第二轮问题' });
  const before = await f.result('conversation/get', { id });
  await f.db.query(`update agent_profile set context_window = 6_000, max_output_tokens = 512
    from agent where agent.id = agent_profile.agent_id and agent.builtin and agent.name = 'assistant'`);
  const start = calls.length;
  const third = await f.post('conversation/send', { conversation_id: id, content: '第三轮问题' });
  assert.deepEqual(events(third.body).slice(1).map(({ event }) => event), ['compacting', 'error']);
  assert.ok(calls.slice(start).some(call => call.context?.messages));
  const after = await f.result('conversation/get', { id });
  assert.equal(after.summary_seq, before.summary_seq);
});

test('revoking a space read during a conversation blocks reopening and continuing it', async t => {
  const f = await retrievalFixture(t);
  const page = await f.seed('Restricted conversation evidence', { space: f.destination, body: 'Private notes' });
  mockModels(t, ({ stream, messages }) => {
    if (!stream) return 'Evidence conversation';
    if (messages?.length === 2) {
      return streamReply([{ tool_calls: [{
        index: 0, id: 'private-read', type: 'function',
        function: { name: 'read', arguments: JSON.stringify({ id: page }) }
      }] }]);
    }
    return streamReply([{ content: 'Read the notes' }]);
  });
  const response = await f.post('conversation/send', { content: 'Read the evidence' });
  assert.equal(response.statusCode, 200, response.body);
  const frames = events(response.body);
  const conversation_id = frames[0].data.conversation_id;
  assert.equal(JSON.parse(frames.find(({ data }) => data.tool_call_id === 'private-read')!.data.content).id, page);
  await f.db.query("delete from space_grant where space_id = $1 and principal_type = 'user' and principal_id = $2",
    [f.destination, f.user.id]);

  for (const [route, payload] of [
    ['get', { id: conversation_id }], ['send', { conversation_id, content: 'Continue' }]
  ] as const) {
    const revoked = await f.post('conversation/' + route, payload);
    assert.equal(revoked.statusCode, 403, revoked.body);
    assert.equal(revoked.json().details.reason, 'conversation_access_revoked');
  }
});

test('a query-only agent has a recent-use timestamp', async t => {
  const f = await retrievalFixture(t);
  mockModels(t);
  await f.seed('Recent-use marker', { body: 'Activity recorded by a query' });
  const { request_id } = await f.mcp('query', { q: 'Recent-use marker' });
  await f.log(request_id);
  const { items } = await f.result('agent/list', {});
  const used = items.find((item: { name: string }) => item.name === 'retrieval-agent');
  const row = await f.db.one<{ time: Date }>('select time from log_access where request_id = $1', [request_id]);
  assert.equal(used.last_used_at, row!.time.toISOString());
});
