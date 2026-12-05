import { readFile } from 'node:fs/promises';
import type { Actor } from '../access/index.ts';
import type { ChatModel, ModelUsage, RunBudget } from '../ai/index.ts';
import { ChatModelError, chatModelAborted, ContextBudgetError, RunBudgetError } from '../ai/index.ts';
import type { Database } from '../shared/index.ts';
import { positiveInteger } from '../shared/index.ts';
import type { Message, StartedRun } from './conversations.ts';
import { checkConversationAccess } from './conversations.ts';

export async function compactHistory(db: Database, actor: Actor, run: StartedRun, history: Message[], model: ChatModel,
  budget: RunBudget, track: (usage: ModelUsage) => Promise<void>, compacting: () => void,
  estimate: (summary: string | null, history: Message[]) => number) {
  const { conversation } = run;
  const size = estimate(conversation.summary, history);
  if (size <= model.mainTarget) {
    return { summary: conversation.summary, history };
  }

  const keep = positiveInteger(process.env.AGENT_COMPACT_KEEP_RUNS, 2);
  const keptRuns = new Set<string>();
  let split = history.length;
  while (split > 0) {
    const id = history[split - 1].run_id;
    if (!keptRuns.has(id) && keptRuns.size === keep) break;
    keptRuns.add(id);
    split--;
  }
  if (!split) {
    if (size > model.B) throw new ContextBudgetError();
    return { summary: conversation.summary, history };
  }

  await checkConversationAccess(db, actor, conversation.id);
  compacting();
  const messages = history.slice(0, split).map(({ role, content, tool_calls, tool_call_id }) =>
    ({ role, content, tool_calls, tool_call_id }));
  let summary: string;
  try {
    const prompt = await readFile(new URL('../../prompts/agent-compact.md', import.meta.url), 'utf8');
    summary = await model.text('chat_compact', prompt, { summary: conversation.summary, messages }, budget, track);
  } catch (error) {
    budget.checkActive();
    if (error instanceof RunBudgetError || error instanceof ContextBudgetError || chatModelAborted(error)
      || (error instanceof ChatModelError && error.code === 'ai_context_exceeded')) throw error;
    throw new ContextBudgetError({ cause: error });
  }
  const recent = history.slice(split);
  if (estimate(summary, recent) > model.B) throw new ContextBudgetError();
  await db.tx(async tx => {
    budget.checkActive();
    await tx.query('update conversation set summary = $2, summary_seq = $3 where id = $1',
      [conversation.id, summary, history[split - 1].seq]);
    budget.checkActive();
  });
  return { summary, history: recent };
}

export async function generateTitle(db: Database, run: StartedRun, answer: string, model: ChatModel,
  budget: RunBudget, track: (usage: ModelUsage) => Promise<void>) {
  const { conversation, userMessage } = run;
  if (!budget.remainingRequests || conversation.title_source !== 'auto' || !await db.one(
    `select id from conversation where id = $1 and title_source = 'auto'`, [conversation.id]
  )) return null;
  const prompt = await readFile(new URL('../../prompts/agent-title.md', import.meta.url), 'utf8');
  try {
    const text = await model.text('chat_title', prompt, { user: userMessage.content, answer }, budget, track);
    const title = Array.from(text.replace(/^["'“”‘’]+|["'“”‘’]+$/gu, '').trim()).slice(0, 100).join('').trim();
    if (!title) return null;
    return await db.tx(async tx => {
      budget.checkActive();
      const { rows: [saved] } = await tx.query<{ title: string }>(`update conversation set title = $2, title_source = 'model'
        where id = $1 and title_source = 'auto' returning title`, [conversation.id, title]);
      budget.checkActive();
      return saved;
    });
  } catch (error) {
    if (!(error instanceof ChatModelError || error instanceof ContextBudgetError || error instanceof RunBudgetError)) throw error;
    return null;
  }
}
