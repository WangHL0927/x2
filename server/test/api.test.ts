import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Actor } from '../src/access/auth.ts';
import { fixtureUser, fixtureAgent, fixtureKey, fixtureSpace, testDatabaseUrl } from './fixtures.ts';
import { productName } from '../src/shared/product.ts';
import { createPool, database } from '../src/shared/db.ts';
import { errorCodes } from '../src/shared/error-codes.ts';
import type { ErrorReason } from '../src/shared/error-codes.ts';
import { buildServer } from '../src/main.ts';
import { migrate } from '../src/shared/migrate.ts';
import { runReviewBatch } from '../src/intake/review-worker.ts';
import { hashPassword } from '../src/access/passwords.ts';
import { runTaskBatch } from '../src/upkeep/task-worker.ts';
import { fixtureAgentModel, fixtureProvider, mockModels, toolReply } from './retrieval-fixtures.ts';

const url = testDatabaseUrl();
const schema = 'test_api_' + randomBytes(8).toString('hex');
const root = createPool(url.href);
const scopedUrl = new URL(url);
scopedUrl.searchParams.set('options', '-c search_path=' + schema);
const pool = createPool(scopedUrl.href);
const db = database(pool);
const app = buildServer(db, false, { cookieSecure: true });
const consoleHost = 'console.test';
const consoleOrigin = 'https://' + consoleHost;
const username = 'test-console-user';
const password = randomBytes(24).toString('base64url');
let agent: string;
let admin: string;
let restricted: string;
let scopedAdmin: string;
let userActor: Actor;
let agentActor: Actor;
let createdSchema = false;
let address: string;

before(async () => {
  await root.query(`create schema ${schema}`);
  createdSchema = true;
  await migrate(db);
  const hash = await hashPassword(password);
  await db.tx(async client => {
    userActor = await fixtureUser(client, username, hash);
    agentActor = await fixtureAgent(client, userActor, 'test-agent');
    const other = await fixtureUser(client, 'test-other-user');
    const narrow = await fixtureAgent(client, other, 'test-restricted');
    agent = await fixtureKey(client, agentActor, 'test-agent');
    admin = await fixtureKey(client, userActor, 'test-admin');
    restricted = await fixtureKey(client, narrow, 'test-restricted');
    scopedAdmin = await fixtureKey(client, other, 'test-scoped-admin');
    for (const name of ['test/hidden', 'browser/bearer', 'drafts', 'review/lifecycle', 'read/project', 'mcp/scope']) {
      await fixtureSpace(client, name, userActor, agentActor);
    }
    await fixtureSpace(client, 'test/allowed', userActor, agentActor, other, narrow);
  });
  address = await app.listen({ port: 0, host: '127.0.0.1' });
});

after(async () => {
  try {
    await app.close();
    await pool.end();
    if (createdSchema) await root.query(`drop schema ${schema} cascade`);
  } finally {
    await root.end();
  }
});

type Method = 'GET' | 'POST' | 'PUT';
function request(method: Method, path: string, key?: string, payload?: object, requestId?: string) {
  return app.inject({ method, url: path, headers: {
    ...(key && { authorization: 'Bearer ' + key }),
    ...(requestId && { 'x-request-id': requestId })
  }, payload });
}

function browser(method: Method, path: string, { cookie, payload, origin = consoleOrigin,
  key, ip = '192.0.2.10', requestId }: {
  cookie?: string; payload?: object; origin?: string | null; key?: string; ip?: string; requestId?: string;
} = {}) {
  return app.inject({
    method, url: path, remoteAddress: ip, headers: {
      host: consoleHost,
      ...(origin && { origin }),
      ...(cookie && { cookie }),
      ...(key && { authorization: 'Bearer ' + key }),
      ...(requestId && { 'x-request-id': requestId })
    }, payload
  });
}

function login(payload: object = { username, password }, ip = '192.0.2.10') {
  return browser('POST', '/v1/auth/login', { payload, ip });
}

function result<T>(response: Awaited<ReturnType<typeof request>>): T {
  assert.equal(response.statusCode, 200, response.body);
  const body = response.json<{ code: number; message: string; request_id: string; result: T }>();
  assert.deepEqual(Object.keys(body).sort(), ['code', 'message', 'request_id', 'result']);
  assert.equal(body.code, 0);
  assert.equal(body.message, 'ok');
  assert.equal(body.request_id, response.headers['x-request-id']);
  return body.result;
}

async function json<T>(method: Method, path: string, key: string, payload?: object, requestId?: string): Promise<T> {
  const response = await request(method, path, key, payload, requestId);
  if (requestId) assert.equal(response.headers['x-request-id'], requestId);
  return result<T>(response);
}

function assertError(response: Awaited<ReturnType<typeof request>>, status: number, reason: ErrorReason) {
  assert.equal(response.statusCode, status, response.body);
  const body = response.json();
  assert.deepEqual(Object.keys(body).sort(), ['code', 'details', 'message', 'request_id']);
  assert.equal(body.code, errorCodes[reason].code);
  assert.equal(typeof body.message, 'string');
  assert.equal(body.request_id, response.headers['x-request-id']);
  assert.equal(body.details.reason, reason);
  return body;
}

function creation(scope: string, path: string, proposed: object = {}) {
  return {
    op: 'create', space: scope === 'global' ? scope : 'team:' + scope,
    source_type: 'tool_verified', proposed: { kind: 'knowledge', title: path, body: 'Initial body', tags: ['fixture'], ...proposed }
  };
}

function change(scope: string, id: string, rev: number, op: string, proposed: object = {}) {
  const { proposed: _proposed, ...base } = creation(scope, 'unused');
  return { ...base, op, target_page_id: id, base_rev: rev, ...(op !== 'delete' && { proposed }) };
}

type DraftReceipt = { draft_id: string };
type Decision = { page_id: string; state: string; decision: { reason: string } };
const pageRev = async (id: string) => (await db.one<{ rev: number }>('select rev from page where id = $1', [id]))!.rev;
type Page = { id: string; kind: string; rev: number; title: string; body: string; origin: { kind: string; draft_id?: string };
  request_id: string;
  status: string; feedback: Record<string, number> };
type Query = { hits: { id: string; snippet: string; updated_at: string }[]; total: number; request_id: string };
type List<T> = { items: T[]; total: number };
type FeedbackReceipt = { accepted: true } | { code: number; reason: string };

const submit = (draft: object, key = agent) => json<DraftReceipt>('POST', '/v1/draft/submit', key, draft);
const approve = (id: string) => json<Decision>('POST', '/v1/draft/approve', admin, { id, reason: 'Reviewed' });
const publish = async (draft: object) => approve((await submit(draft)).draft_id);
const read = (id: string) => json<Page>('POST', '/v1/page/get', agent, { id });

function cookieFrom(response: Awaited<ReturnType<typeof request>>) {
  const header = String(response.headers['set-cookie']);
  assert.match(header, new RegExp('^' + productName + '_session=[A-Za-z0-9_-]{43};'));
  return header.split(';')[0];
}

test('login stores a hashed 30-day session and logout deletes it and clears the cookie', async () => {
  const response = await login();
  assert.deepEqual(result(response), { username });
  assert.equal(response.headers['cache-control'], 'no-store');
  const cookie = cookieFrom(response);
  assert.match(String(response.headers['set-cookie']), /; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Strict; Secure$/);
  const tokenHash = createHash('sha256').update(cookie.slice((productName + '_session=').length)).digest();
  const expiry = await db.one(`
    select round(extract(epoch from expires_at - now()))::int as seconds
    from session where token_hash = $1`, [tokenHash]);
  assert.ok(expiry && Number(expiry.seconds) >= 2591990 && Number(expiry.seconds) <= 2592000);
  assert.deepEqual(result(await browser('POST', '/v1/auth/me', { cookie })), { username, id: userActor.id });
  assert.equal((await browser('POST', '/v1/draft/list', { cookie, payload: { filters: { state: 'pending' } } })).statusCode, 200);

  const logout = await browser('POST', '/v1/auth/logout', { cookie });
  assert.equal(result(logout), null);
  assert.equal(logout.headers['set-cookie'], productName + '_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict; Secure');
  assert.equal(await db.one('select token_hash from session where token_hash = $1', [tokenHash]), null);
  assertError(await browser('POST', '/v1/auth/me', { cookie }), 401, 'invalid_session');
});

test('changing a password verifies the current password and revokes only the other sessions', async () => {
  const username = 'test-password-change';
  const newPassword = randomBytes(24).toString('base64url');
  const hash = await hashPassword(password);
  await db.tx(client => fixtureUser(client, username, hash));
  const ip = '192.0.2.11';
  const current = await login({ username, password }, ip);
  const other = await login({ username, password }, ip);
  result(current);
  result(other);
  const cookie = cookieFrom(current);
  const otherCookie = cookieFrom(other);

  const changePassword = (currentPassword: string) => browser('POST', '/v1/auth/password', {
    cookie, ip, payload: { current_password: currentPassword, new_password: newPassword }
  });
  assertError(await changePassword('incorrect-password'), 400, 'wrong_password');
  assert.equal(result(await changePassword(password)), null);
  assert.equal(result<{ username: string }>(await browser('POST', '/v1/auth/me', { cookie })).username, username);
  assertError(await browser('POST', '/v1/auth/me', { cookie: otherCookie }), 401, 'invalid_session');
  assertError(await login({ username, password }, ip), 401, 'invalid_credentials');
  assert.deepEqual(result(await login({ username, password: newPassword }, ip)), { username });
});

test('all session POSTs require the same origin and cannot authenticate MCP or override Bearer', async () => {
  const cookie = cookieFrom(await login());
  const payload = creation('browser/forbidden', 'fixture');
  for (const origin of [null, 'https://evil.test', 'http://' + consoleHost, consoleOrigin + ':8443']) {
    assertError(await browser('POST', '/v1/draft/submit', { cookie, payload, origin }),
      403, 'invalid_origin');
    for (const path of ['/v1/auth/me', '/v1/status/get']) {
      assertError(await browser('POST', path, { cookie, origin }),
        403, 'invalid_origin');
    }
  }
  assert.equal((await browser('POST', '/mcp', { cookie, payload: { jsonrpc: '2.0' } })).statusCode, 401);
  assertError(await browser('POST', '/v1/draft/list', { cookie, key: agent }),
    403, 'user_required');
  assertError(await browser('POST', '/v1/draft/list', { cookie, key: 'invalid' }),
    401, 'invalid_api_key');
  assert.equal((await browser('POST', '/v1/draft/submit', {
    cookie, key: agent, payload: creation('browser/bearer', 'fixture'), origin: 'https://evil.test'
  })).statusCode, 200);
});

test('five failures lock either IP or username for fifteen minutes', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const ip = '192.0.2.50';
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal((await login({ username: 'ip-test-' + attempt, password }, ip)).statusCode, 401);
    assert.equal((await login({ username: 'rate-limited', password }, '192.0.2.' + (60 + attempt))).statusCode, 401);
  }
  const byIp = await login({ username: 'ip-test-fifth', password }, ip);
  const byUsername = await login({ username: 'rate-limited', password }, '192.0.2.65');
  for (const response of [byIp, byUsername]) {
    const body = assertError(response, 429, 'login_rate_limit');
    assert.equal(body.details.retry_after_seconds, 900);
    assert.equal(response.headers['retry-after'], '900');
  }
  t.mock.timers.tick(5000);
  assert.equal((await login({ username, password }, ip)).headers['retry-after'], '895');
  assert.equal((await login({ username: 'rate-limited', password }, '192.0.2.66')).statusCode, 429);
  t.mock.timers.tick(895_000);
  assert.deepEqual(result(await login({ username, password }, ip)), { username });
});

test('migrations are tracked and concurrent runs apply pending migrations once', async () => {
  const directory = new URL('../migrations/', import.meta.url);
  const files = (await readdir(directory)).filter(file => file.endsWith('.sql')).sort();
  assert.deepEqual(await db.query(`select t.name, s.kind from tenant t join space s on s.tenant_id = t.id
    where s.kind = 'global'`), [{ name: 'default', kind: 'global' }]);
  assert.equal(await db.one("select 1 from app_user where username = 'owner'"), null);
  const rows = await db.query<{ filename: string }>('select filename from schema_migrations order by filename');
  assert.deepEqual(rows.map(row => row.filename), files);

  const migrationSchema = schema + '_migrate';
  const migrationUrl = new URL(url);
  migrationUrl.searchParams.set('options', '-c search_path=' + migrationSchema);
  const migrationPool = createPool(migrationUrl.href);
  const migrationDb = database(migrationPool);
  await root.query(`create schema ${migrationSchema}`);
  try {
    await migrationDb.query(`create table schema_migrations (like ${schema}.schema_migrations including all)`);
    const runs = await Promise.all([migrate(migrationDb), migrate(migrationDb)]);
    assert.deepEqual(runs.sort((a, b) => b.length - a.length), [files, []]);
  } finally {
    await migrationPool.end();
    await root.query(`drop schema ${migrationSchema} cascade`);
  }
});

test('agent:create sets the default and grants, and key:create stores only a digest', async () => {
  const opts = { env: { ...process.env, DATABASE_URL: scopedUrl.href } };
  const run = promisify(execFile);
  const createAgent = ['scripts/create-agent.ts', '--name', 'cli-agent', '--manager', username,
    '--default-space', 'user:' + username, '--grant', 'user:' + username + ':write'];
  await run(process.execPath, createAgent, opts);
  await assert.rejects(run(process.execPath, createAgent, opts), {
    code: 1, stdout: '', stderr: 'Agent "cli-agent" already exists in tenant "default". Use --name to choose a different name.\n'
  });
  const createKey = ['scripts/create-key.ts', '--agent', 'cli-agent'];
  const { stdout } = await run(process.execPath, createKey, opts);
  await assert.rejects(run(process.execPath, createKey, opts), {
    code: 1, stdout: '', stderr: 'This agent already has a key named "cli-agent". Use --name to choose a new name.\n'
  });
  const alternative = await run(process.execPath, [...createKey, '--name', 'second'], opts);
  assert.match(alternative.stdout, /^[A-Za-z0-9_-]{43}\n$/);
  const userKey = ['scripts/create-key.ts', '--user', username, '--name', 'cli-agent'];
  assert.match((await run(process.execPath, userKey, opts)).stdout, /^[A-Za-z0-9_-]{43}\n$/);
  await assert.rejects(run(process.execPath, userKey, opts), {
    code: 1, stdout: '', stderr: 'This user already has a key named "cli-agent". Use --name to choose a new name.\n'
  });
  const key = stdout.trim();
  assert.match(stdout, /^[A-Za-z0-9_-]{43}\n$/);
  assert.equal(Buffer.from(key, 'base64url').length, 32);
  const row = await db.one<{ key_hash: Buffer; principal_type: string; default_space_id: string }>(`
    select k.key_hash, k.principal_type, a.default_space_id from api_key k join agent a on a.id = k.principal_id
    where k.name = 'cli-agent' and k.principal_type = 'agent'`);
  assert.ok(row);
  assert.deepEqual(row.key_hash, createHash('sha256').update(key).digest());
  assert.equal(row.principal_type, 'agent');
  assert.ok(row.default_space_id);
  const payload = creation('drafts', 'cli-default');
  const { space, ...input } = payload;
  const receipt = await json<{ draft_id: string }>('POST', '/v1/draft/submit', key, input);
  assert.deepEqual(await db.one('select s.kind, s.name from draft d join space s on s.id = d.space_id where d.id = $1',
    [receipt.draft_id]), { kind: 'user', name: username });
});

test('authentication, management permission and space isolation', async () => {
  const missing = await request('POST', '/v1/status/get', undefined, undefined, 'missing-key-request');
  const missingBody = assertError(missing, 401, 'missing_authorization_header');
  assert.equal(missingBody.request_id, 'missing-key-request');
  assert.equal(missing.headers['www-authenticate'], 'Bearer');
  const invalid = await request('POST', '/v1/status/get', randomBytes(32).toString('base64url'));
  assert.match(assertError(invalid, 401, 'invalid_api_key').request_id,
    /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  const revoked = await db.tx(client => fixtureKey(client, agentActor, 'revoked-agent'));
  await db.query("update api_key set revoked_at = now() where name = 'revoked-agent'");
  assert.equal((await request('POST', '/v1/status/get', revoked)).statusCode, 401);
  assertError(await request('POST', '/v1/draft/list', agent), 403, 'user_required');
  assertError(await request('POST', '/v1/auth/me', admin), 403, 'session_required');

  const hidden = await submit(creation('test/hidden', 'private'));
  const page = await approve(hidden.draft_id);
  const allowed = await publish(creation('test/allowed', 'public'));
  const pending = await submit(creation('test/hidden', 'still-private'));
  assert.equal((await json<Query>('POST', '/v1/memory/query', restricted, { spaces: ['team:test/hidden'] })).total, 0);
  assert.equal((await request('POST', '/v1/page/get', restricted, { id: page.page_id })).statusCode, 404);
  assert.equal((await request('POST', '/v1/page/get', restricted, { space: 'team:test/hidden', path: 'private' })).statusCode, 400);
  assert.equal((await request('POST', '/v1/page/revisions', restricted, { id: page.page_id })).statusCode, 404);
  assert.equal((await request('POST', '/v1/draft/submit', restricted, creation('test/new', 'denied'))).statusCode, 404);
  assert.equal((await request('POST', '/v1/draft/submit', restricted,
    change('test/allowed', page.page_id, 1, 'delete'))).statusCode, 404);
  assert.equal((await request('POST', '/v1/draft/approve',
    scopedAdmin, { id: pending.draft_id, reason: 'Reviewed' })).statusCode, 404);
  const inaccessible = await json<{ items: FeedbackReceipt[] }>('POST', '/v1/feedback/submit', restricted, {
    items: [{ page_id: page.page_id, rev: 1, type: 'wrong' }]
  });
  assert.deepEqual(inaccessible.items.map(item => 'accepted' in item), [false]);
  assert.equal((inaccessible.items[0] as { reason: string }).reason, 'not_found');
  const listed = await json<List<unknown>>('POST', '/v1/draft/list', scopedAdmin, { filters: { state: 'pending' } });
  assert.deepEqual(listed, { items: [], total: 0 });

  const result = await json<Query>('POST', '/v1/memory/query', restricted, { spaces: ['team:test/allowed'] });
  assert.deepEqual(result.hits.map(hit => hit.id), [allowed.page_id]);
  assertError(await request('POST', '/v1/status/get', restricted), 403, 'user_required');
  const { sections } = await json<{ sections: {
    drafts: { counts: { pending: number } };
  } }>('POST', '/v1/status/get', scopedAdmin);
  assert.equal(sections.drafts.counts.pending, 0);
});

test('submit deduplicates the same content and rejects reusing its key with different content', async () => {
  const input = { ...creation('drafts', 'unique'), idempotency_key: 'submit-1' };
  const receipts = await Promise.all([submit(input), submit(input), submit(input)]);
  const [first] = receipts;
  const expected = { draft_id: first.draft_id };
  assert.deepEqual(receipts, Array(3).fill(expected));
  await approve(first.draft_id);
  assert.deepEqual(await submit({ ...input, proposed: { ...input.proposed, tags: [' FIXTURE '] } }), expected);
  assertError(await request('POST', '/v1/draft/submit', agent,
    { ...input, proposed: { ...input.proposed, body: 'Different body' } }), 409, 'idempotency_key_reused');
  assert.equal((await db.query("select id from draft where idempotency_key = 'submit-1'")).length, 1);
});

test('draft project filters use the same ID after the project is renamed', async () => {
  const name = 'draft-filter-before-rename';
  await json('POST', '/v1/project/create', admin, { name });
  const { items: projects } = await json<List<{ id: string; name: string }>>('POST', '/v1/project/list', admin);
  const project = projects.find(item => item.name === name)!.id;
  const { draft_id } = await submit({ ...creation('drafts', 'Project-scoped draft'), projects: [name] });
  const list = () => json<List<{ id: string }>>('POST', '/v1/draft/list', admin, { filters: { project } });
  const before = await list();
  assert.deepEqual(before.items.map(draft => draft.id), [draft_id]);
  await json('POST', '/v1/project/rename', admin, { id: project, name: 'draft-filter-after-rename' });
  assert.deepEqual(await list(), before);
});

test('publication preserves body snapshots in drafts, rejects stale edits and audits no-op updates', async () => {
  const scope = 'review/lifecycle';
  const create = await submit(creation(scope, 'page', { body: 'Original' }));
  const created = await approve(create.draft_id);
  const id = created.page_id;
  assert.equal(created.state, 'approved');
  assert.equal(await pageRev(id), 1);
  const update = await submit(change(scope, id, 1, 'update', { body: 'Changed' }));
  await approve(update.draft_id);
  assert.equal(await pageRev(id), 2);
  const stale = await publish(change(scope, id, 1, 'update', { body: 'Lose this update' }));
  assert.equal(stale.state, 'rejected');
  assert.equal(stale.decision.reason, 'conflict');
  assert.equal((await read(id)).body, 'Changed');
  assert.equal((await read(id)).origin.draft_id, update.draft_id);
  for (const [draftId, body] of [[create.draft_id, 'Original'], [update.draft_id, 'Changed']]) {
    const draft = await json<{ proposed: { body: string }; page_id: string }>('POST', '/v1/draft/get', admin, { id: draftId });
    assert.equal(draft.proposed.body, body);
    assert.equal(draft.page_id, id);
  }
  const same = await submit(change(scope, id, 2, 'update', { body: 'Changed' }));
  const before = await db.one('select updated_at, draft_id from page where id = $1', [id]);
  await approve(same.draft_id);
  assert.equal(await pageRev(id), 2);
  assert.deepEqual(await db.one('select updated_at, draft_id from page where id = $1', [id]), before);
  assert.deepEqual(await db.query("select fields->>'event' as event from log_audit where subject_id = $1", [same.draft_id]),
    [{ event: 'update_unchanged' }]);
  // Without a space, the delete goes to the space that holds the page.
  const { space: _space, ...deletion } = change(scope, id, 2, 'delete');
  await publish({ ...deletion, reason: 'Obsolete' });
  assert.equal(await pageRev(id), 3);
  assert.equal((await request('POST', '/v1/page/get', agent, { id })).statusCode, 404);
  // Unknown fields are ignored so clients with older skills keep working.
  assert.equal((await request('POST', '/v1/page/get', agent, { id, rev: 2 })).statusCode, 404);
});

test('feedback counts are revision-specific and idempotent', async () => {
  const scope = 'read/project';
  const { page_id: id } = await publish(creation(scope, 'feedback'));
  const feedback = { page_id: id, rev: 1, type: 'wrong', note: 'Fixture' };
  const vote = (item: object) => json<{ items: FeedbackReceipt[] }>('POST', '/v1/feedback/submit', agent, { items: [item] });
  const [a, b] = await Promise.all([
    vote(feedback), vote(feedback)
  ]);
  assert.deepEqual(a, b);
  assert.deepEqual(await db.one(`select session_key = ('key:' || key_id || ':' ||
    to_char(created_at at time zone 'UTC', 'YYYY-MM-DD')) as fallback from feedback where page_id = $1`, [id]),
    { fallback: true });
  const historical = await read(id);
  assert.deepEqual(historical.feedback, { wrong: 1 });
  await publish(change(scope, id, 1, 'update', { body: 'Second' }));
  const current = await read(id);
  assert.deepEqual(await vote(feedback), a);
  assert.deepEqual(current.feedback, {});
  assert.equal('accepted' in (await vote({ ...feedback, rev: 50 })).items[0], false);
});

test('the official MCP client receives unwrapped results and tool errors', async t => {
  assert.equal((await request('POST', '/mcp', undefined, { jsonrpc: '2.0' })).statusCode, 401);
  const client = new Client({ name: 'integration-test', version: '1.0.0' }, {
    versionNegotiation: { mode: { pin: '2026-07-28' } }
  });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', address), {
    requestInit: { headers: { Authorization: 'Bearer ' + agent, 'X-Request-Id': 'mcp-trace' } }
  });
  try {
    await client.connect(transport);
    assert.equal(client.getProtocolEra(), 'modern');
    assert.equal(transport.sessionId, undefined);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name).sort(), ['board', 'board_list', 'feedback', 'intake_standard', 'query', 'read', 'submit']);
    const intake = (await readFile(new URL('../prompts/intake.md', import.meta.url), 'utf8')).replace(/\r\n?/g, '\n').trim();
    assert.match(intake, /^## What belongs in memory$/m);
    assert.match(intake, /^## How to write the draft$/m);
    assert.ok(!JSON.stringify(tools).includes(intake));
    async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, undefined, JSON.stringify(result));
      assert.ok(Array.isArray(result.content));
      const [text] = result.content;
      assert.equal(text.type, 'text');
      return JSON.parse(text.text) as T;
    }
    const instructions = (await call<{ text: string }>('intake_standard', {})).text;
    assert.match(instructions, /^# Submit a memory draft$/m);
    assert.ok(instructions.endsWith(intake));
    const unknown = await client.callTool({ name: 'unknown_fixture_tool', arguments: {} });
    assert.equal(unknown.isError, true);
    assert.ok(Array.isArray(unknown.content) && unknown.content[0].type === 'text');
    assert.equal(JSON.parse(unknown.content[0].text).reason, 'unknown_tool');
    const submission = {
      ...creation('mcp/scope', 'mcp-path', { body: 'MCP publication', tags: ['publication'] }),
      idempotency_key: 'mcp-fixture-draft'
    };
    const draft = await call<DraftReceipt>('submit', submission);
    assert.deepEqual(Object.keys(draft), ['draft_id']);
    assert.deepEqual(await call<DraftReceipt>('submit', submission), draft);
    const { page_id: id } = await approve(draft.draft_id);
    const { title: _title, ...withoutTitle } = submission.proposed;
    for (const { args, field, reason } of [
      { args: { ...submission, proposed: withoutTitle }, field: 'proposed.title', reason: 'required' },
      { args: { ...change('mcp/scope', id, 1, 'delete'), proposed: {} }, field: 'proposed', reason: 'unsupported' }
    ]) {
      const failure = await client.callTool({ name: 'submit', arguments: args });
      assert.equal(failure.isError, true);
      assert.ok(Array.isArray(failure.content) && failure.content[0].type === 'text');
      const error = JSON.parse(failure.content[0].text);
      assert.equal(error.code, errorCodes.invalid_input.code);
      assert.equal(error.reason, 'invalid_input');
      assert.deepEqual(error.fields, [{ field, reason }]);
    }
    const result = await call<{ request_id: string; hits: { id: string }[] }>('query', { spaces: ['team:mcp/scope'], q: 'publication' });
    assert.deepEqual(result.hits.map(hit => hit.id), [id]);
    const page = await call<Page>('read', { id });
    assert.equal(page.rev, 1);
    assert.equal(page.id, id);
    assert.equal('feedback' in page, false);
    assert.ok(result.request_id);
    assert.notEqual(result.request_id, page.request_id);
    let sources;
    for (let attempt = 0; attempt < 50; attempt++) {
      sources = await db.query(`
        select tool, channel from log_access
        where fields->'returned' @> jsonb_build_array(jsonb_build_object('id', $1::uuid)) order by tool`, [id]);
      if (sources.length === 2) break;
      await setTimeout(10);
    }
    assert.deepEqual(sources, [{ tool: 'query', channel: 'mcp' }, { tool: 'read', channel: 'mcp' }]);

    const dir = await mkdtemp(join(tmpdir(), 'x2-mcp-feedback-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await writeFile(join(dir, 'orca'), '#!/bin/sh\nprintf \'%s\\n\' \'{"result":{"automations":[]}}\'\n', { mode: 0o700 });
    const transcript = join(dir, 'transcript.jsonl');
    const name = 'mcp__x2__read';
    await writeFile(transcript, [
      { type: 'response_item', payload: { type: 'function_call', name, call_id: 'mcp-read' } },
      { type: 'response_item', payload: { type: 'function_call_output', call_id: 'mcp-read',
        output: JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(page) }] }) } }
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    const session_id = 'mcp-feedback-session';
    function hook(event: Record<string, unknown>) {
      const script = fileURLToPath(new URL('../../clients/intake/trigger.mjs', import.meta.url));
      const child = spawnSync(process.execPath, [script, 'codex'], {
        input: JSON.stringify({ session_id, transcript_path: transcript, ...event }), encoding: 'utf8', timeout: 2_000,
        env: { ...process.env, CODEX_HOME: dir, PATH: dir, X2_INTAKE_TRIGGER: '' }
      });
      assert.equal(child.status, 0, child.stderr);
      return child.stdout.trim();
    }
    assert.equal(hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Remember this fixture' }), '');
    assert.equal(hook({ hook_event_name: 'Stop' }), '');
    const next = JSON.parse(hook({ hook_event_name: 'UserPromptSubmit', prompt: 'Continue the fixture' }));
    assert.equal(next.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    const [seen] = JSON.parse(next.hookSpecificOutput.additionalContext.split('\n').at(-1));
    assert.deepEqual(seen, { id, title: page.title, rev: page.rev, request_id: page.request_id });
    assert.equal(hook({ hook_event_name: 'Stop', stop_hook_active: true }), '');

    const differentPage = await publish(creation('mcp/scope', 'unrelated-page'));
    await publish(change('mcp/scope', id, 1, 'update', { body: 'new revision' }));
    const { request_id: foreignRequest } = await json<Page>('POST', '/v1/page/get', admin, { id });
    const expiredRequest = randomUUID();
    await db.tx(async client => {
      await client.query(`
        insert into log_access (request_id, tenant_id, principal_type, principal_id, key_id, channel, tool, fields, time)
        select $1, tenant_id, principal_type, principal_id, key_id, channel, tool, fields, now() - interval '169 hours'
        from log_access where request_id = $2`, [expiredRequest, page.request_id]);
    });
    const item = { page_id: seen.id, rev: seen.rev, type: 'helpful', request_id: seen.request_id };
    const metadata = { session_id };
    const args = { ...metadata, items: [
      { ...item, page_id: differentPage.page_id }, { ...item, rev: 2 }, { ...item, request_id: foreignRequest },
      { ...item, request_id: randomUUID() }, { ...item, request_id: undefined }, { ...item, rev: 'bad' },
      { page_id: id, rev: 1, type: 'wrong', note: '  ' }, item,
      { page_id: id, rev: 1, type: 'stale', note: 'Fixture basis' },
      { ...item, request_id: expiredRequest }, { ...item, request_id: 'tracking-header' },
      { ...item, type: 'irrelevant' }, { page_id: id, rev: 1, type: 'conflict' }
    ] };
    const batch = await call<{ items: FeedbackReceipt[] }>('feedback', args);
    assert.deepEqual(batch.items.map(receipt => 'accepted' in receipt ? 'accepted' : receipt.reason), [
      'request_page_mismatch', 'request_page_mismatch', 'request_not_found', 'request_not_found',
      'request_id_required', 'invalid_input', 'accepted', 'accepted', 'accepted',
      'request_not_found', 'invalid_input', 'accepted', 'accepted'
    ]);
    assert.deepEqual(batch.items[11], batch.items[7]);
    assert.deepEqual(await call('feedback', args), batch);
    const queryVote = { ...item, request_id: result.request_id };
    const [queryReceipt, concurrentReplay] = await Promise.all([
      call<{ items: FeedbackReceipt[] }>('feedback', { ...metadata, items: [queryVote] }),
      call<{ items: FeedbackReceipt[] }>('feedback', { session_id: 'separate-session', items: [queryVote] })
    ]);
    assert.deepEqual(queryReceipt, concurrentReplay);
    assert.deepEqual(await call('feedback', { session_id: 'separate-session', items: [{ ...item, type: 'irrelevant' }] }),
      { items: [batch.items[7]] });
    const quality = await call('feedback', { session_id: 'separate-session', items: [args.items[8]] });
    assert.deepEqual(quality, { items: [{ accepted: true }] });
    assert.deepEqual(await db.query(`select type, count(*)::int as count from feedback
      where page_id = $1 and rev = 1 group by type order by type`, [id]), [
      { type: 'conflict', count: 1 }, { type: 'helpful', count: 2 }, { type: 'stale', count: 2 }, { type: 'wrong', count: 1 }
    ]);
    assert.deepEqual((await read(id)).feedback, {});
    assert.deepEqual(await db.one(`select count(*) filter (where note is null)::int as weak,
      count(*) filter (where note is not null)::int as with_note
      from feedback where page_id = $1 and type in ('wrong', 'stale', 'conflict', 'superseded')`, [id]),
    { weak: 2, with_note: 2 });
    assert.deepEqual(await db.one(`select channel, key_id is not null as key_principal, session_key, request_id from feedback where page_id = $1 and request_id = $2`, [id, page.request_id]),
    { channel: 'mcp', key_principal: true, session_key: session_id, request_id: page.request_id });
    assert.equal((await client.callTool({ name: 'feedback', arguments: { items: Array(51).fill(item) } })).isError, true);
    const failure = await client.callTool({ name: 'query', arguments: { rows: 51 } });
    assert.equal(failure.isError, true);
    assert.ok(Array.isArray(failure.content));
    const [content] = failure.content;
    assert.equal(content.type, 'text');
    const error = JSON.parse(content.text);
    assert.deepEqual(Object.keys(error).sort(), ['code', 'fields', 'message', 'reason']);
    assert.equal(error.code, errorCodes.invalid_input.code);
    assert.equal(error.reason, 'invalid_input');
    assert.equal(error.fields[0].field, 'rows');
  } finally {
    await client.close();
  }
});

test('publishing a short new page stores fragment and publishing an update makes it knowledge', async () => {
  const { page_id: id } = await publish(creation('drafts', 'Short page classification', { body: 'Short initial body' }));
  assert.equal((await read(id)).kind, 'fragment');

  await publish(change('drafts', id, 1, 'update', { body: 'Short revised body' }));
  assert.equal((await read(id)).kind, 'knowledge');
});


test('console direct approval commits the draft and publication together, and keys cannot use it', async () => {
  const cookie = cookieFrom(await login());
  const { page_id } = await publish(creation('drafts', 'Direct approval fixture'));
  const payload = {
    ...change('drafts', page_id, 1, 'update', { body: 'Directly approved body' }),
    decide: 'approve', reason: 'Confirmed from the console'
  };
  assertError(await request('POST', '/v1/draft/submit', admin, payload), 400, 'invalid_input');

  assertError(await browser('POST', '/v1/draft/submit', {
    cookie, payload: { ...payload, expected_user_id: randomUUID() }
  }), 409, 'session_changed');
  const [response] = await Promise.all([
    browser('POST', '/v1/draft/submit', { cookie, payload: { ...payload, expected_user_id: userActor.id } }),
    runReviewBatch(db, {})
  ]);
  const receipt = result<DraftReceipt>(response);
  assert.deepEqual(await db.one(`
    select d.state, d.decision->>'reviewer_type' as reviewer_type, d.decision->>'reason' as reason,
      p.body, p.rev, p.xmin = d.xmin as same_transaction,
      exists (select from conversation c where c.draft_id = d.id) as reviewed_by_worker
    from draft d join page p on p.draft_id = d.id where d.id = $1 and p.id = $2`, [receipt.draft_id, page_id]), {
    state: 'approved', reviewer_type: 'human', reason: payload.reason, body: 'Directly approved body',
    rev: 2, same_transaction: true, reviewed_by_worker: false
  });

  assertError(await browser('POST', '/v1/draft/submit', { cookie, payload }), 409, 'publication_failed');
  assert.deepEqual(await db.query('select id from draft where target_page_id = $1', [page_id]), [{ id: receipt.draft_id }]);
});

test('revoking a listed user key prevents it from authenticating', async () => {
  const secret = await db.tx(tx => fixtureKey(tx, userActor, 'revocation-fixture'));
  const cookie = cookieFrom(await login());
  const { items } = result<{ items: { id: string; name: string }[] }>(
    await browser('POST', '/v1/auth/key-list', { cookie }));
  const listed = items.find(item => item.name === 'revocation-fixture');
  assert.ok(listed);
  result(await browser('POST', '/v1/auth/key-revoke', { cookie, payload: { id: listed.id } }));
  assertError(await request('POST', '/v1/agent/list', secret, {}),
    401, 'invalid_api_key');
});

test('a client on the 2025 MCP protocol reads the board with the only tool marked read-only', async () => {
  const client = new Client({ name: 'legacy-test', version: '1.0.0' }, { versionNegotiation: { mode: 'legacy' } });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', address), {
      requestInit: { headers: { Authorization: 'Bearer ' + agent } }
    }));
    assert.equal(client.getProtocolEra(), 'legacy');
    const { tools } = await client.listTools();
    assert.deepEqual(tools.filter(tool => tool.annotations?.readOnlyHint).map(tool => tool.name), ['board_list']);
    const reply = await client.callTool({ name: 'board_list', arguments: {} });
    assert.equal(reply.isError, undefined, JSON.stringify(reply));
    assert.ok(Array.isArray(reply.content) && reply.content[0].type === 'text');
    assert.ok(Array.isArray(JSON.parse(reply.content[0].text).items));
  } finally {
    await client.close();
  }
});

test('draft channel follows the transport used by the same user', async () => {
  const cookie = cookieFrom(await login());
  const fromConsole = result<DraftReceipt>(await browser('POST', '/v1/draft/submit', {
    cookie, payload: creation('drafts', 'Channel fixture console')
  }));
  const fromApi = await submit(creation('drafts', 'Channel fixture api'), admin);
  const client = new Client({ name: 'channel-test', version: '1.0.0' }, {
    versionNegotiation: { mode: { pin: '2026-07-28' } }
  });
  let fromMcp: DraftReceipt;
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', address), {
      requestInit: { headers: { Authorization: 'Bearer ' + admin } }
    }));
    const reply = await client.callTool({ name: 'submit', arguments: creation('drafts', 'Channel fixture mcp') });
    assert.ok(Array.isArray(reply.content));
    const [content] = reply.content;
    assert.equal(content.type, 'text');
    fromMcp = JSON.parse(content.text);
  } finally {
    await client.close();
  }
  const channels = await Promise.all([fromConsole, fromApi, fromMcp].map(async ({ draft_id: id }) =>
    (await json<{ channel: string }>('POST', '/v1/draft/get', admin, { id })).channel));
  assert.deepEqual(channels, ['console', 'api', 'mcp']);
});

test('automatic correction runs once per revision after no_change or failure, with console override', async t => {
  const completed = await publish(creation('drafts', 'Confirmed wording'));
  const failed = await publish(creation('drafts', 'Unavailable correction model'));
  await db.query('update tenant set automation_user_id = $1 where id = $2', [userActor.id, userActor.tenant_id]);
  const { id: providerId } = await fixtureProvider(db, userActor);
  await fixtureAgentModel(db, userActor, providerId, 'curator', 'test-correction');
  const noChange = { no_change: true, reason: 'Confirmed wording is correct' };
  mockModels(t, ({ context }) => context?.page?.id === completed.page_id
    ? toolReply('submit_correction', noChange) : new Response(null, { status: 401 }));
  const payload = (page_id: string) => ({ items: [{ page_id, rev: 1, type: 'wrong', note: 'Fixture correction' }] });
  const vote = (page: string, session_id: string) =>
    json<{ items: FeedbackReceipt[] }>('POST', '/v1/feedback/submit', admin, { ...payload(page), session_id });
  const corrections = (page: string) => db.query(
    "select state, result from task where kind = 'correct' and page_ids = array[$1::uuid] order by created_at, id", [page]);
  const cases = [
    [completed.page_id, { state: 'done', result: noChange }],
    [failed.page_id, { state: 'failed', result: { error: 'ai_auth_failed' } }]
  ] as const;
  for (const [page] of cases) assert.deepEqual(await vote(page, 'first'), { items: [{ accepted: true }] });
  await runTaskBatch(db, {}, new AbortController().signal, new Date('2026-11-20T00:00:00Z'));
  const cookie = cookieFrom(await login());
  for (const [page, finished] of cases) {
    assert.deepEqual(await corrections(page), [finished]);
    assert.deepEqual(await vote(page, 'second'), { items: [{ accepted: true }] });
    assert.deepEqual(await db.query('select session_key from feedback where page_id = $1 order by session_key', [page]),
      [{ session_key: 'first' }, { session_key: 'second' }]);
    assert.deepEqual(await corrections(page), [finished]);
    result(await browser('POST', '/v1/feedback/submit', { cookie, payload: payload(page) }));
    assert.deepEqual(await corrections(page), [finished, { state: 'queued', result: null }]);
  }
});

test('board MCP sets, lists and deletes cards and reports permission and expiry errors', async () => {
  const space = 'team:mcp/scope';
  const { id } = (await db.one<{ id: string }>("select id from space where kind = 'team' and name = 'mcp/scope'"))!;
  const { principal_id: readerId } = (await db.one<{ principal_id: string }>(
    "select principal_id from api_key where name = 'test-restricted'"))!;
  await db.query("insert into space_grant values ($1, 'agent', $2, 'read')", [id, readerId]);
  const input = { space, key: 'board-status', text: 'Build\nready\u200b', ttl_hours: 1 };
  const proto = '2026-07-28';
  async function call(args: object, key = agent) {
    const reply = await app.inject({
      method: 'POST', url: '/mcp', headers: {
        authorization: 'Bearer ' + key, accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': proto, 'Mcp-Method': 'tools/call', 'Mcp-Name': 'board'
      },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
        name: 'board', arguments: args, _meta: {
          'io.modelcontextprotocol/protocolVersion': proto,
          'io.modelcontextprotocol/clientCapabilities': {}
        }
      } }
    });
    assert.equal(reply.statusCode, 200, reply.body);
    const result = reply.json().result;
    return { isError: result.isError === true, value: JSON.parse(result.content[0].text) };
  }
  const set = await call({ op: 'set', ...input });
  assert.equal(set.isError, false);
  assert.deepEqual(set.value, {
    space, key: input.key, name: null, type: 'text', text: 'Build ready', data: null, description: null,
    expires_at: set.value.expires_at, updated_at: set.value.updated_at,
    updated_by: { type: 'agent', name: 'test-agent' }
  });
  assert.ok(Date.parse(set.value.expires_at) > Date.parse(set.value.updated_at));
  const duplicate = await call({ op: 'set', ...input, text: 'Must not replace', create_only: true });
  assert.equal(duplicate.isError, true);
  assert.equal(duplicate.value.details.reason, 'board_card_exists');
  assert.deepEqual((await call({ op: 'list', space }, restricted)).value, { items: [set.value] });
  const denied = await call({ op: 'set', ...input }, restricted);
  assert.equal(denied.isError, true);
  assert.equal(denied.value.details.reason, 'space_read_only');
  assert.equal(denied.value.code, errorCodes.space_read_only.code);
  const invalid = await call({ op: 'set', space, key: 'missing-expiry', text: 'status' });
  assert.equal(invalid.isError, true);
  assert.equal(invalid.value.details.reason, 'invalid_input');
  assert.equal(invalid.value.details.fields[0].field, 'expires_at');
  assert.deepEqual(await call({ op: 'delete', space, key: input.key }), set);
  assert.deepEqual(await call({ op: 'list', space }), { isError: false, value: { items: [] } });
});
