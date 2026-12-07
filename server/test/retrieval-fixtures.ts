import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { ChatCompletionChunk, ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions';
import type { TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { createPool, database } from '../src/shared/db.ts';
import type { Database } from '../src/shared/db.ts';
import type { Actor } from '../src/access/auth.ts';
import { embeddingModelLabel } from '../src/ai/embedding.ts';
import { saveEmbeddingConfig, saveModelProvider } from '../src/ai/model-providers.ts';
import { saveAgentModel } from '../src/access/agents.ts';
import { textKey } from '../src/shared/keys.ts';
import { buildServer } from '../src/main.ts';
import { migrate } from '../src/shared/migrate.ts';
import { embeddingResponse, fixtureAgent, fixtureKey, fixtureSpace, fixtureUser, testDatabaseUrl } from './fixtures.ts';

export const modelFixtureSecret = Buffer.alloc(32, 1).toString('base64');
export const mockModelBaseURL = 'https://fixture.invalid/v1';
export const embeddingFixtureModel = 'qwen3.7-text-embedding';
export const fixtureModelLabel = embeddingModelLabel(embeddingFixtureModel, mockModelBaseURL);

export function fixtureProvider(db: Database, actor: Actor, base_url = mockModelBaseURL, name = new URL(base_url).host) {
  process.env.X2_SECRET_KEY = modelFixtureSecret;
  return saveModelProvider({ db, actor },
    { name, base_url, api_key: 'fixture-provider-key' });
}

export function fixtureEmbedding(db: Database, actor: Actor, provider_id: string, timeout_ms = 10_000) {
  return saveEmbeddingConfig({ db, actor }, { provider_id, model: embeddingFixtureModel, timeout_ms });
}

export async function fixtureAgentModel(db: Database, actor: Actor, provider_id: string,
  name: 'reviewer' | 'curator' | 'assistant', model: string, timeout_ms = 30_000) {
  const agent = await db.one<{ id: string }>('select id from agent where tenant_id = $1 and builtin and name = $2',
    [actor.tenant_id, name]);
  assert.ok(agent);
  return saveAgentModel({ db, actor, request_id: 'fixture', channel: 'console' },
    { id: agent.id, provider_id, model, timeout_ms, context_window: 32_768, max_output_tokens: 4_096 });
}

export async function retrievalFixture(t: TestContext,
  { configureModels = true, embeddingTimeout = 10_000 } = {}) {
  const url = testDatabaseUrl();
  const schema = 'test_retrieval_' + randomBytes(8).toString('hex');
  const root = createPool(url.href);
  url.searchParams.set('options', '-c search_path=' + schema);
  const pool = createPool(url.href);
  const db = database(pool);
  const app = buildServer(db);
  t.after(async () => {
    await app.close();
    await pool.end();
    await root.query('drop schema if exists ' + schema + ' cascade');
    await root.end();
  });
  await root.query('create schema ' + schema);
  // Extensions in public are shared by test schemas. Provision once in the fixture database.
  await migrate(db);
  const actors = await db.tx(async tx => {
    const user = await fixtureUser(tx, 'retrieval-owner');
    const agent = await fixtureAgent(tx, user, 'retrieval-agent');
    const reader = await fixtureUser(tx, 'retrieval-reader');
    const space = await fixtureSpace(tx, 'retrieval-tests', user, agent);
    const destination = await fixtureSpace(tx, 'retrieval-destination', user, agent);
    const hidden = await fixtureSpace(tx, 'retrieval-hidden', reader);
    await tx.query(`insert into space_grant (space_id, principal_type, principal_id, access)
      values ($1, 'user', $2, 'read')`, [space, reader.id]);
    return {
      user, space, destination, hidden,
      userKey: await fixtureKey(tx, user, 'retrieval-owner'),
      agentKey: await fixtureKey(tx, agent, 'retrieval-agent'),
      readerKey: await fixtureKey(tx, reader, 'retrieval-reader')
    };
  });
  if (configureModels) {
    const provider = await fixtureProvider(db, actors.user);
    for (const name of ['reviewer', 'curator', 'assistant'] as const) {
      await fixtureAgentModel(db, actors.user, provider.id, name, 'test-review',
        name === 'assistant' ? 60_000 : 30_000);
    }
    await fixtureEmbedding(db, actors.user, provider.id, embeddingTimeout);
  }

  function post(path: string, payload: object, token = actors.userKey) {
    return app.inject({ method: 'POST', url: '/v1/' + path,
      headers: { authorization: 'Bearer ' + token }, payload });
  }

  async function result(path: string, payload: object, token?: string) {
    const response = await post(path, payload, token);
    assert.equal(response.statusCode, 200, response.body);
    return response.json().result;
  }

  async function mcp(name: string, args: object, token = actors.agentKey) {
    const protocolVersion = '2026-07-28';
    const response = await app.inject({ method: 'POST', url: '/mcp', headers: {
      authorization: 'Bearer ' + token, accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': protocolVersion, 'Mcp-Method': 'tools/call', 'Mcp-Name': name
    }, payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, _meta: {
      'io.modelcontextprotocol/protocolVersion': protocolVersion,
      'io.modelcontextprotocol/clientCapabilities': {}
    } } } });
    assert.equal(response.statusCode, 200, response.body);
    const { result } = response.json();
    assert.notEqual(result.isError, true, response.body);
    return JSON.parse(result.content[0].text);
  }

  async function seed(title: string, opts: { body?: string; tags?: string[]; space?: string; kind?: string; status?: string } = {}) {
    return (await db.one<{ id: string }>(`
      insert into page (space_id, title, title_key, body, tags, kind, status)
      values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [opts.space ?? actors.space, title, textKey(title), opts.body ?? '', opts.tags ?? [], opts.kind ?? 'knowledge', opts.status ?? 'active']))!.id;
  }

  async function chunks(id: string, vector: number[], options: {
    model?: string; text?: string; heading?: string;
  } = {}) {
    await db.tx(async tx => {
      await tx.query(`insert into page_chunk (page_id, ordinal, embedding, text, heading_path)
        values ($1, 0, $2::public.vector, $3, $4)`,
      [id, JSON.stringify(vector), options.text ?? 'vector excerpt', options.heading ?? 'Section']);
      await tx.query('update page set embedding_rev = 1, embedding_model = $2 where id = $1',
        [id, options.model ?? fixtureModelLabel]);
    });
  }

  async function log(id: string) {
    for (let attempt = 0; attempt < 50; attempt++) {
      const row = await db.one('select degraded, hit_count from log_access where request_id = $1', [id]);
      if (row) return row;
      await setTimeout(10);
    }
    assert.fail('Read log did not arrive');
  }

  // Writes return nothing, so tests look up what they created.
  async function taskItem(id: string) {
    return (await result('task/list', { rows: 100 })).items.find((item: { id: string }) => item.id === id);
  }
  async function createTask(payload: { kind: string; page_ids: string[]; instruction?: string }) {
    await result('task/create', payload);
    const pageIds = [...new Set(payload.page_ids.map(id => id.toLowerCase()))].sort();
    const { id } = (await db.one<{ id: string }>(`select id from task where kind = $1 and page_ids = $2::uuid[]
      order by created_at desc, id desc limit 1`, [payload.kind, pageIds]))!;
    return taskItem(id);
  }
  async function createProject(name: string) {
    await result('project/create', { name });
    return (await db.one<{ id: string }>('select id from project where name = $1', [name]))!.id;
  }

  return { ...actors, db, post, result, seed, chunks, log, mcp, taskItem, createTask, createProject };
}

type ModelRequest = {
  url: string; model: string; input?: string[]; dimensions?: number; encoding_format?: string;
  query?: string; documents?: string[]; top_n?: number;
  context?: Record<string, any>;
  messages?: ChatCompletionMessageParam[];
  tools?: ChatCompletionTool[];
  stream?: boolean;
  tool_choice?: string | { type: 'function'; function: { name: string } };
  max_tokens?: number;
};

export function mockModels(t: TestContext, handler: (call: ModelRequest, signal?: AbortSignal) => unknown | Promise<unknown> = () => undefined) {
  const calls: ModelRequest[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const call: ModelRequest = { url: String(url), model: body.model,
      ...(body.input && { input: body.input, dimensions: body.dimensions, encoding_format: body.encoding_format }),
      ...(body.documents && { query: body.query, documents: body.documents, top_n: body.top_n }),
      ...(body.messages && { messages: body.messages, tools: body.tools, stream: body.stream, tool_choice: body.tool_choice,
        max_tokens: body.max_tokens }),
      ...(body.messages && !body.stream && { context: JSON.parse(body.messages.findLast((message: { role: string }) => message.role === 'user').content) }) };
    assert.equal(new URL(call.url).hostname, 'fixture.invalid');
    calls.push(call);
    const reply = await handler(call, init.signal ?? undefined);
    if (reply instanceof Response) return reply;
    if (call.input) {
      assert.ok(call.input.length >= 1 && call.input.length <= 20);
      assert.equal(call.dimensions, 1024);
      assert.equal(call.encoding_format, 'float');
      return Response.json(reply ?? embeddingResponse(call.input));
    }
    const content = JSON.stringify(reply ?? verdict());
    const end = call.tools?.find(tool => tool.type === 'function' && tool.function.name.startsWith('submit_'));
    const message = end?.type === 'function' ? toolMessage(end.function.name, content) : { content };
    return Response.json({ choices: [{ message }], usage: { prompt_tokens: 37 } });
  });
  return calls;
}

export function toolMessage(name: string, args: string, id = 'call-' + name) {
  return { content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: args } }] };
}

export function toolReply(name: string, args: object, id?: string) {
  return Response.json({ choices: [{ message: toolMessage(name, JSON.stringify(args), id) }],
    usage: { prompt_tokens: 37 } });
}

type StreamChunk = {
  content?: string;
  tool_calls?: ChatCompletionChunk.Choice.Delta.ToolCall[];
  usage?: Partial<NonNullable<ChatCompletionChunk['usage']>>;
};

export function streamReply(chunks: StreamChunk[]) {
  const data = chunks.map(({ usage, ...delta }) => ({
    choices: Object.keys(delta).length ? [{ index: 0, delta, finish_reason: null }] : [],
    ...(usage && { usage })
  }));
  const finish = chunks.some(chunk => chunk.tool_calls?.length) ? 'tool_calls' : 'stop';
  const end = { choices: [{ index: 0, delta: {}, finish_reason: finish }] };
  return new Response([...data, end].map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('')
    + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
}

export function verdict(extra = {}) {
  return { outcome: 'approve', reason: 'Test verdict', duplicate_of: null, conflicts_with: [], ...extra };
}

export function createDraft(title: string, tags = ['endpoint suggestion'], body = 'Current body') {
  return { op: 'create', space: 'team:retrieval-tests', proposed: { kind: 'knowledge', title, body, tags } };
}
