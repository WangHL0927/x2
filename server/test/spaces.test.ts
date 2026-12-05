import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import { fixtureAgentModel, fixtureEmbedding, fixtureProvider, mockModels, verdict } from './retrieval-fixtures.ts';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { access, spaceName } from '../src/access/access.ts';
import type { Actor } from '../src/access/auth.ts';
import { createPool, database } from '../src/shared/db.ts';
import { buildServer } from '../src/main.ts';
import { migrate } from '../src/shared/migrate.ts';
import { runReviewBatch } from '../src/intake/review-worker.ts';
import { fixtureAgent, fixtureKey, fixtureUser, testDatabaseUrl } from './fixtures.ts';

const url = testDatabaseUrl();
const schema = 'test_spaces_' + randomBytes(8).toString('hex');
const root = createPool(url.href);
url.searchParams.set('options', '-c search_path=' + schema);
const pool = createPool(url.href);
const db = database(pool);
const app = buildServer(db);

type Login = { actor: Actor; key: string };
let alice: Login;
let bob: Login;
let agent: Login;
let other: Login;
let foreign: Login;
let foreignAgent: Login;
let addr: string;

before(async () => {
  await root.query('create schema ' + schema);
  await migrate(db);
  await db.query("insert into tenant (name) values ('second')");
  await db.tx(async client => {
    async function issue(actor: Actor) {
      return { actor, key: await fixtureKey(client, actor, actor.name) };
    }
    alice = await issue(await fixtureUser(client, 'alice'));
    bob = await issue(await fixtureUser(client, 'bob'));
    agent = await issue(await fixtureAgent(client, alice.actor, 'writer'));
    other = await issue(await fixtureAgent(client, bob.actor, 'other'));
    foreign = await issue(await fixtureUser(client, 'alice', null, 'second'));
    foreignAgent = await issue(await fixtureAgent(client, foreign.actor, 'writer'));
  });
  addr = await app.listen({ port: 0, host: '127.0.0.1' });
});

after(async () => {
  try {
    await app.close();
    await pool.end();
    await root.query('drop schema if exists ' + schema + ' cascade');
  } finally {
    await root.end();
  }
});

function post(who: Login, path: string, payload: object = {}) {
  return app.inject({ method: 'POST', url: '/v1/' + path, headers: { authorization: 'Bearer ' + who.key }, payload });
}

async function result<T>(who: Login, path: string, payload: object = {}): Promise<T> {
  const response = await post(who, path, payload);
  assert.equal(response.statusCode, 200, path + ': ' + response.body);
  return response.json<{ result: T }>().result;
}

const draft = (path: string, extra: object = {}, kind = 'knowledge') => ({
  op: 'create', source_type: 'tool_verified',
  proposed: { title: path, body: 'searchable test content', tags: ['fixture'], kind }, ...extra
});
type Receipt = { draft_id: string };
const draftSpace = async (id: string) => (await db.one<{ space: string }>(
  `select ${spaceName} as space from draft d join space s on s.id = d.space_id where d.id = $1`,
  [id]))!.space;

type Query = { hits: { id: string; space: string; projects: string[] }[]; total: number };
// Writes return nothing, so look up what was created.
const created = async (who: Login, path: string, payload: object, sql: string, params: unknown[]) => {
  await result(who, path, payload);
  return { id: (await db.one<{ id: string }>(sql, params))!.id };
};
const project = (who: Login, name: string) => created(who, 'project/create', { name },
  'select id from project where tenant_id = $1 and name = $2', [who.actor.tenant_id, name]);
type Page = { page_id: string; space: string; projects: string[] };

async function publish(author: Login, reviewer: Login, payload: object) {
  const { draft_id } = await result<Receipt>(author, 'draft/submit', payload);
  return result<Page>(reviewer, 'draft/approve', { id: draft_id, reason: 'Verified' });
}

async function spaces(who: Login) {
  const { items } = await result<{ items: { id: string; space: string; access: string }[] }>(who, 'space/list');
  return items;
}

test('publishes a draft without projects into its tenant default project', async () => {
  const page = await publish(foreign, foreign, draft('default-project'));
  const links = await db.query(`select pr.tenant_id, pr.name from page_project pp
    join project pr on pr.id = pp.project_id where pp.page_id = $1`, [page.page_id]);
  assert.deepEqual(links, [{ tenant_id: foreign.actor.tenant_id, name: 'default' }]);
});

test('user and agent privileges are independent, managers review only agents they manage', async () => {
  const own = await spaces(alice);
  assert.deepEqual(own.map(item => item.space), ['agent:writer', 'global', 'user:alice']);
  assert.deepEqual((await spaces(agent)).map(item => item.space), ['agent:writer', 'global']);
  assert.deepEqual((await spaces(other)).map(item => item.space), ['agent:other', 'global']);
  const self = await result<Receipt>(agent, 'draft/submit', draft('agent-private'));
  assert.equal(await draftSpace(self.draft_id), 'agent:writer');
  assert.equal((await post(bob, 'draft/get', { id: self.draft_id })).statusCode, 404);
  assert.equal((await post(bob, 'draft/approve', { id: self.draft_id, reason: 'No' })).statusCode, 404);
  const owned = await result<Page>(alice, 'draft/approve', { id: self.draft_id, reason: 'Yes' });
  assert.equal((await post(other, 'page/get', { id: owned.page_id })).statusCode, 404);
  assert.equal((await post(bob, 'agent/update', { id: agent.actor.id, disabled: true })).statusCode, 404);

  const privateSpace = own.find(row => row.space === 'user:alice')!.id;
  const privatePage = await publish(alice, alice, draft('alice-private'));
  assert.equal((await post(bob, 'page/get', { id: privatePage.page_id })).statusCode, 404);
  assert.equal((await post(agent, 'page/get', { id: privatePage.page_id })).statusCode, 404);
  await result(alice, 'agent/grant', { id: agent.actor.id, space_id: privateSpace, access: 'read' });
  assert.equal((await spaces(agent)).find(row => row.id === privateSpace)?.access, 'read');
  assert.equal((await post(agent, 'page/get', { id: privatePage.page_id })).statusCode, 200);
  assert.equal((await post(agent, 'draft/submit', draft('blocked', { space: 'user:alice' }))).statusCode, 403);
  assert.equal((await post(agent, 'feedback/submit',
    { page_id: privatePage.page_id, rev: 1, type: 'helpful', idempotency_key: 'read-only' })).statusCode, 400);
  assert.equal((await post(agent, 'feedback/submit',
    { page_id: privatePage.page_id, rev: 1, type: 'wrong', idempotency_key: 'legacy-quality' })).statusCode, 400);
  assert.equal((await post(agent, 'feedback/submit',
    { items: [{ page_id: privatePage.page_id, rev: 1, type: 'wrong', note: 'Verified basis' }] })).statusCode, 200);
  const weak = await result<{ items: { accepted: boolean }[] }>(agent, 'feedback/submit',
    { items: [{ page_id: privatePage.page_id, rev: 1, type: 'stale' }] });
  assert.equal(weak.items[0].accepted, true);
  assert.equal((await post(alice, 'agent/update', { id: agent.actor.id, default_space_id: privateSpace })).statusCode, 403);
  const bobSpace = (await spaces(bob)).find(row => row.space === 'user:bob')!.id;
  assert.equal((await post(alice, 'agent/grant', { id: agent.actor.id, space_id: bobSpace, access: 'write' })).statusCode, 404);

  await result(alice, 'agent/grant', { id: agent.actor.id, space_id: privateSpace, access: 'write' });
  await result(alice, 'agent/update', { id: agent.actor.id, default_space_id: privateSpace });
  assert.equal(await draftSpace((await result<Receipt>(agent, 'draft/submit', draft('default-alice'))).draft_id), 'user:alice');
  await result(alice, 'agent/revoke-grant', { id: agent.actor.id, space_id: privateSpace });
  assert.equal(await draftSpace((await result<Receipt>(agent, 'draft/submit', draft('default-own'))).draft_id), 'agent:writer');

  for (const route of ['draft/list', 'draft/get', 'draft/approve', 'draft/reject',
    'agent/list', 'agent/create', 'agent/update', 'agent/grant', 'agent/revoke-grant',
    'agent/key-create', 'agent/key-revoke', 'project/list', 'project/create', 'project/rename', 'status/get']) {
    assert.equal((await post(agent, route)).statusCode, 403, route);
  }

  const issued = await result<{ key: string }>(alice, 'agent/key-create', { id: agent.actor.id, name: 'issued' });
  const issuedId = (await db.one<{ id: string }>("select id from api_key where name = 'issued'"))!.id;
  assert.match(issued.key, /^[\w-]{43}$/);
  const newLogin = { actor: agent.actor, key: issued.key };
  const listing = JSON.stringify(await result(alice, 'agent/list'));
  assert.ok(listing.includes(issuedId) && !listing.includes(issued.key));
  await result(alice, 'agent/update', { id: agent.actor.id, disabled: true });
  assert.equal((await post(agent, 'status/get')).statusCode, 401);
  assert.equal((await post(newLogin, 'status/get')).statusCode, 401);
  assert.ok((await spaces(alice)).some(row => row.space === 'agent:writer'));
  await result(alice, 'agent/update', { id: agent.actor.id, disabled: false });
  await result(alice, 'agent/key-revoke', { id: agent.actor.id, key_id: issuedId });
  assert.equal((await post(newLogin, 'status/get')).statusCode, 401);
  assert.equal((await post(agent, 'space/list')).statusCode, 200);
});

test('credentials, queries, page IDs, drafts, settings and MCP are isolated across tenants', async () => {
  const alienProject = await project(foreign, 'second-only');
  const alienPage = await publish(foreign, foreign, draft('foreign-only', { space: 'global', projects: ['second-only'] }, 'rule'));
  const alienDraft = await result<Receipt>(foreignAgent, 'draft/submit', draft('alien-draft'));
  const foreignSpace = (await spaces(foreign)).find(row => row.space === 'global')!;
  await result(foreign, 'agent/key-create', { id: foreignAgent.actor.id, name: 'foreign-only' });
  const foreignKey = (await db.one<{ id: string }>("select id from api_key where name = 'foreign-only'"))!;
  assert.equal((await post(alice, 'agent/key-revoke', { id: agent.actor.id, key_id: foreignKey.id })).statusCode, 404);

  assert.ok((await spaces(alice)).every(space => space.id !== foreignSpace.id));
  const hits = await result<Query>(alice, 'memory/query', { spaces: ['global'] });
  assert.equal('rules' in hits, false);
  assert.ok(hits.hits.every(hit => hit.id !== alienPage.page_id));
  assert.equal((await result<Query>(alice, 'memory/query', { q: 'foreign-only' })).total, 0);
  assert.equal((await post(alice, 'page/get', { id: alienPage.page_id })).statusCode, 404);
  assert.equal((await post(alice, 'page/get', { space: 'global', path: 'foreign-only' })).statusCode, 400);
  assert.equal((await post(alice, 'page/revisions', { id: alienPage.page_id })).statusCode, 404);
  assert.equal((await post(alice, 'draft/get', { id: alienDraft.draft_id })).statusCode, 404);
  assert.ok(!(await result<{ items: { id: string }[] }>(alice, 'draft/list')).items.some(d => d.id === alienDraft.draft_id));
  assert.deepEqual((await result<{ items: { code: number; reason: string }[] }>(alice, 'feedback/submit',
    { items: [{ page_id: alienPage.page_id, rev: 1, type: 'wrong' }] })).items.map(item => item.reason),
  ['not_found']);
  const { items: projects } = await result<{ items: { name: string }[] }>(alice, 'project/list');
  assert.deepEqual(projects.map(({ name }) => name), ['default']);
  assert.equal((await post(alice, 'draft/submit', draft('unknown-project', { projects: ['second-only'] }))).statusCode, 400);
  assert.equal((await post(alice, 'project/rename', { id: alienProject.id, name: 'grab' })).statusCode, 404);
  assert.equal((await post(alice, 'agent/update', { id: foreignAgent.actor.id, disabled: true })).statusCode, 404);

  const mcp = new Client({ name: 'tenant-isolation', version: '1' }, {
    versionNegotiation: { mode: { pin: '2026-07-28' } }
  });
  try {
    await mcp.connect(new StreamableHTTPClientTransport(new URL('/mcp', addr), {
      requestInit: { headers: { Authorization: 'Bearer ' + agent.key } }
    }));
    const missing = await mcp.callTool({ name: 'read', arguments: { id: alienPage.page_id } });
    assert.equal(missing.isError, true);
    const searched = await mcp.callTool({ name: 'query', arguments: { q: 'foreign-only', spaces: ['global'] } });
    assert.equal(searched.isError, undefined);
    assert.ok(Array.isArray(searched.content) && searched.content[0].type === 'text');
    const { request_id, ...visible } = JSON.parse(searched.content[0].text);
    assert.ok(request_id);
    assert.deepEqual(visible, { pinned: [], hits: [], degraded: true });
  } finally {
    await mcp.close();
  }
});

test('memory results group by visible space, prioritize project matches without injecting rules', async () => {
  await result(alice, 'project/create', { name: 'current' });
  const matching = await publish(alice, alice, draft('in-project', { projects: ['current'] }));
  const newer = await publish(alice, alice, draft('newer'));
  const globalRule = await publish(alice, alice, draft('global-rule', { space: 'global' }, 'rule'));
  const userRule = await publish(alice, alice, draft('user-preference', {}, 'rule'));
  await publish(agent, alice, draft('no-agent-rule', {}, 'rule'));
  await publish(bob, bob, draft('no-other-rule', {}, 'rule'));
  const personal = (await access(db, alice.actor)).default_space_id;
  await result(alice, 'agent/grant', { id: agent.actor.id, space_id: personal, access: 'read' });
  const output = await result<Query>(agent, 'memory/query', { q: '', project: 'current' });
  const own = output.hits.filter(hit => hit.space === 'user:alice');
  assert.equal(own[0].id, matching.page_id);
  assert.deepEqual(own[0].projects, ['current']);
  assert.ok(own.some(hit => hit.id === newer.page_id));
  assert.equal('rules' in output, false);
  assert.ok(own.some(hit => hit.id === userRule.page_id));
  assert.ok(output.hits.some(hit => hit.space === 'global' && hit.id === globalRule.page_id));
  const limited = await result<Query>(agent, 'memory/query', { spaces: ['agent:writer'] });
  assert.ok(limited.hits.every(hit => hit.space === 'agent:writer'));
});

test('AI context follows the submitter and stays private in draft and page details', async t => {
  const sensitive = 'amber fixture private context';
  const inaccessible = 'amber fixture inaccessible context';
  const own = await publish(bob, bob, draft('amber-private', {
    proposed: { title: 'amber fixture', body: sensitive, kind: 'knowledge', tags: ['amber'] }
  }));
  const alien = await publish(foreign, foreign, draft('amber-alien', {
    proposed: { title: 'amber fixture', body: inaccessible, kind: 'knowledge', tags: ['amber'] }
  }));
  const bobSpace = (await access(db, bob.actor)).default_space_id;
  await db.query(`insert into space_grant (space_id, principal_type, principal_id, access)
    values ($1, 'agent', $2, 'read')`, [bobSpace, agent.actor.id]);
  const target = await result<Receipt>(agent, 'draft/submit', draft('amber', {
    proposed: { title: 'amber fixture', body: 'amber fixture candidate', kind: 'knowledge', tags: ['amber'] }
  }));
  let seen: { id: string; space: string }[] = [];
  mockModels(t, ({ context }) => {
    if (context?.stage !== 'review') return;
    const wanted = context.draft.proposed.body === 'amber fixture candidate';
    if (wanted) seen = context.related_pages;
    return verdict({ outcome: wanted ? 'approve' : 'uncertain', reason: wanted ? sensitive : 'Queue other fixtures' });
  });
  const provider = await fixtureProvider(db, alice.actor);
  await fixtureAgentModel(db, alice.actor, provider.id, 'reviewer', 'stub');
  await fixtureEmbedding(db, alice.actor, provider.id);
  await runReviewBatch(db, { REVIEW_BATCH_SIZE: '100' });
  assert.ok(seen.some(page => page.id === own.page_id));
  assert.ok(seen.every(page => page.id !== alien.page_id));
  const summary = await result<{ state: string; page_id: string; decision: { reason: string } }>(alice, 'draft/get', { id: target.draft_id });
  assert.equal(summary.state, 'approved');
  assert.equal(summary.decision.reason, 'review_context_not_visible');
  const page = await result<{ origin: { kind: string; draft_id: string } }>(alice, 'page/get', { id: summary.page_id });
  assert.equal(page.origin.kind, 'draft');
  assert.equal(page.origin.draft_id, target.draft_id);
  assert.equal('review_reason' in page, false);
  const conversation = await result<{ id: string }>(alice, 'conversation/by-draft', { draft_id: target.draft_id });
  const replay = await result<{ messages: unknown[] }>(alice, 'conversation/agent-get', { id: conversation.id });
  assert.deepEqual(replay.messages, []);
});
