import { access } from '../access/index.ts';
import type { Actor } from '../access/index.ts';
import type { PoolClient } from 'pg';
import type { Database } from '../shared/index.ts';
import { ApiError, notFound } from '../shared/index.ts';
import { z } from 'zod';

import type { ToolCall } from '../ai/index.ts';
export type Message = {
  id: string;
  conversation_id: string;
  run_id: string;
  seq: number;
  role: 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls: ToolCall[] | null;
  tool_call_id: string | null;
  created_at: string;
};

type Conversation = {
  id: string;
  title: string;
  title_source: 'auto' | 'model' | 'user';
  summary: string | null;
  summary_seq: number;
  archived_at: Date | null;
  context_space_ids: string[];
};

export type StartedRun = { conversation: Conversation; runId: string; userMessage: Message };

const owner = 'tenant_id = $1 and user_id = $2';
const cursorShape = z.tuple([z.iso.datetime(), z.uuid()]);

export async function listConversations(db: Database, actor: Actor, rows: number, cursor?: string, q?: string) {
  const decoded = cursor && cursorShape.safeParse(Buffer.from(cursor, 'base64url').toString().split('|'));
  if (decoded && !decoded.success) throw new ApiError('invalid_input', 'Invalid conversation cursor');
  const [time, id] = decoded ? decoded.data : [null, null];
  const matches = await db.query<{ id: string; title: string; updated_at: Date; cursor_time: string }>(`
    select id, title, updated_at, to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_time
    from conversation where ${owner} and archived_at is null
      and ($3::timestamptz is null or (updated_at, id) < ($3, $4))
      and ($6::text is null or strpos(lower(title), lower($6)) > 0)
    order by updated_at desc, id desc limit $5`, [actor.tenant_id, actor.id, time, id, rows + 1, q?.trim() || null]);
  const page = matches.slice(0, rows);
  const last = page.at(-1);
  return {
    items: page.map(({ id, title, updated_at }) => ({ id, title, updated_at })),
    next_cursor: matches.length > rows && last ? Buffer.from(`${last.cursor_time}|${last.id}`).toString('base64url') : null
  };
}

export async function requireConversationAccess(db: Database | PoolClient, actor: Actor, spaceIds: string[]) {
  if (!spaceIds.length) return;
  const { read_space_ids } = await access(db, actor);
  if (spaceIds.some(id => !read_space_ids.includes(id))) {
    throw new ApiError('conversation_access_revoked', '部分内容所在空间已无权限，对话已不可用');
  }
}

export async function checkConversationAccess(db: Database, actor: Actor, id: string) {
  const row = await db.one<{ context_space_ids: string[] }>(
    `select context_space_ids from conversation where ${owner} and id = $3`, [actor.tenant_id, actor.id, id]);
  if (!row) notFound();
  await requireConversationAccess(db, actor, row.context_space_ids);
}

export async function rememberConversationPages(db: Database, id: string, pageIds: string[]) {
  await db.query(`
    update conversation c set context_space_ids = array(
      select unnest(c.context_space_ids)
      union select p.space_id from page p where p.id = any($2::uuid[])
    ) where c.id = $1 and exists (
      select from page p where p.id = any($2::uuid[]) and p.space_id <> all(c.context_space_ids)
    )`, [id, pageIds]);
}

export async function getConversation(db: Database, actor: Actor, id: string) {
  const row = await db.one<{ context_space_ids: string[] }>(`
    select id, title, title_source, summary_seq, archived_at, created_at, updated_at, context_space_ids,
      coalesce((select jsonb_agg(to_json(m) order by m.seq) from conversation_message m
        where m.conversation_id = c.id), '[]') as messages,
      coalesce((select jsonb_agg(r order by r.started_at, r.id) from
        (select id, status, error, started_at, finished_at from agent_run where conversation_id = c.id) r), '[]') as runs
    from conversation c where ${owner} and id = $3`, [actor.tenant_id, actor.id, id]);
  if (!row) notFound();
  const { context_space_ids, ...conversation } = row;
  await requireConversationAccess(db, actor, context_space_ids);
  return conversation;
}

export async function renameConversation(db: Database, actor: Actor, id: string, title: string) {
  if (!await db.one(`update conversation set title = $4, title_source = 'user'
    where ${owner} and id = $3 returning id`, [actor.tenant_id, actor.id, id, title])) notFound();
}

export async function archiveConversation(db: Database, actor: Actor, id: string) {
  if (!await db.one(`update conversation set archived_at = coalesce(archived_at, now())
    where ${owner} and id = $3 returning id`, [actor.tenant_id, actor.id, id])) notFound();
}

export async function startRun(db: Database, actor: Actor, config: { model: string; profileRev: number },
  conversationId: string | undefined, content: string): Promise<StartedRun> {
  return db.tx(async tx => {
    const { rows: conversations } = conversationId
      ? await tx.query<Conversation>(`select * from conversation where ${owner} and id = $3 for update`,
        [actor.tenant_id, actor.id, conversationId])
      : await tx.query<Conversation>(`insert into conversation (tenant_id, user_id, title)
          values ($1, $2, $3) returning *`,
        [actor.tenant_id, actor.id, Array.from(content.replace(/[\r\n]/g, '').trim()).slice(0, 30).join('')]);
    const conversation = conversations[0];
    if (!conversation) notFound();
    await requireConversationAccess(tx, actor, conversation.context_space_ids);
    if (conversation.archived_at) throw new ApiError('conversation_archived', 'Conversation is archived');
    const { rows: [run] } = await tx.query<{ id: string }>(`
      insert into agent_run (conversation_id, model, profile_rev) values ($1, $2, $3)
      on conflict (conversation_id) where status = 'running' do nothing returning id`,
    [conversation.id, config.model, config.profileRev]);
    if (!run) throw new ApiError('run_in_progress', 'Conversation already has a running reply');
    const { rows: [{ message }] } = await tx.query<{ message: Message }>(`
      insert into conversation_message (conversation_id, run_id, seq, role, content)
      values ($1, $2, (select coalesce(max(seq), 0) + 1 from conversation_message where conversation_id = $1),
        'user', $3) returning to_json(conversation_message) as message`, [conversation.id, run.id, content]);
    return { conversation, runId: run.id, userMessage: message };
  });
}

export async function appendMessage(tx: PoolClient, run: StartedRun, seq: number, role: 'assistant' | 'tool',
  content: string | null, calls: ToolCall[] | null, callId: string | null) {
  const { rows: [row] } = await tx.query<{ message: Message }>(`
    insert into conversation_message (conversation_id, run_id, seq, role, content, tool_calls, tool_call_id)
    values ($1, $2, $3, $4, $5, $6, $7) returning to_json(conversation_message) as message`,
  [run.conversation.id, run.runId, seq, role, content, calls && JSON.stringify(calls), callId]);
  return row!.message;
}

export async function loadHistory(db: Database, run: StartedRun) {
  return db.query<Message>(`select * from conversation_message
    where conversation_id = $1 and seq > $2 and seq < $3 order by seq`,
  [run.conversation.id, run.conversation.summary_seq, run.userMessage.seq]);
}

export async function finishRun(db: Database, run: StartedRun, status: 'succeeded' | 'failed' | 'cancelled',
  error: string | null) {
  await db.tx(async tx => {
    await tx.query(`update conversation set updated_at =
      (select max(created_at) from conversation_message where run_id = $2)
      where id = $1`, [run.conversation.id, run.runId]);
    await tx.query(`update agent_run set status = $2, error = $3, finished_at = now() where id = $1`,
      [run.runId, status, error]);
  });
}
