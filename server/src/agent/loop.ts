import { readFile } from 'node:fs/promises';
import type { Context } from '../access/index.ts';
import type { ChatMessage, ChatModel, ModelUsage, RunBudget } from '../ai/index.ts';
import { AgentRunError, assistantMessage, estimateRequest, readPageLimit, recordModelUsage, RunBudgetError, runLoop } from '../ai/index.ts';
import { ApiError, log, sqlstate } from '../shared/index.ts';
import { compactHistory, generateTitle } from './compact.ts';
import type { Message, StartedRun } from './conversations.ts';
import { appendMessage, loadHistory, rememberConversationPages } from './conversations.ts';
import { runTool, toolSpecs } from '../memory/index.ts';

type RunEvent = {
  compacting: Record<string, never>;
  delta: { text: string };
  message: Message;
  title: { title: string };
};

function replay(history: Message[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (let index = 0; index < history.length; index++) {
    const message = history[index];
    if (message.role === 'user') {
      messages.push({ role: 'user', content: message.content! });
    } else if (message.role === 'assistant') {
      const calls = message.tool_calls;
      messages.push(assistantMessage(message.content, calls));
      if (!calls) continue;

      const results = new Map<string, string>();
      while (history[index + 1]?.role === 'tool') {
        const result = history[++index];
        results.set(result.tool_call_id!, result.content!);
      }
      for (const call of calls) {
        messages.push({ role: 'tool', tool_call_id: call.id,
          content: results.get(call.id) ?? JSON.stringify({ error: new ApiError('not_executed', 'not_executed').toObject() }) });
      }
    }
  }
  return messages;
}

function localTime(timezone?: string) {
  const options = { dateStyle: 'full', timeStyle: 'long' } as const;
  const timeZone = timezone && !/^[+-]/.test(timezone) ? timezone : 'UTC';
  try {
    return new Intl.DateTimeFormat('zh-CN', { ...options, timeZone }).format();
  } catch {
    return new Intl.DateTimeFormat('zh-CN', { ...options, timeZone: 'UTC' }).format();
  }
}

export async function runAgent(ctx: Context, run: StartedRun, model: ChatModel, timezone: string | undefined,
  budget: RunBudget, emit: <K extends keyof RunEvent>(event: K, data: RunEvent[K]) => void) {
  const { db, actor } = ctx;
  const { signal } = budget;
  const lastRequest = () => budget.remainingRequests === 1;
  budget.checkActive();
  const track = (usage: ModelUsage) => recordModelUsage(db, actor.tenant_id, usage, run.runId);
  const previous = await loadHistory(db, run);
  const prompt = await readFile(new URL('../../prompts/agent.md', import.meta.url), 'utf8');
  const baseSystem = `${prompt.trim()}\n\n当前时间：${localTime(timezone)}`;
  const systemPrompt = (summary: string | null) => summary ? `${baseSystem}\n\n此前对话的摘要：\n${summary}` : baseSystem;
  const { summary, history } = await compactHistory(db, actor, run, previous, model, budget, track,
    () => emit('compacting', {}), (summary, history) => estimateRequest({
      messages: [{ role: 'system', content: systemPrompt(summary) }, ...replay([...history, run.userMessage])],
      tools: toolSpecs, toolChoice: lastRequest() ? 'none' : undefined
    }));
  let seq = run.userMessage.seq;
  const result = await runLoop({
    system: systemPrompt(summary), messages: replay([...history, run.userMessage]), tools: toolSpecs,
    lastRequest, signal,
    model: (messages, tools, choice, _signal, delta) => model.reply(messages, tools, choice, budget, track, delta),
    delta: text => emit('delta', { text }),
    message: async (role, content, calls, callId) => {
      const message = await db.tx(async tx => {
        budget.checkActive();
        const saved = await appendMessage(tx, run, ++seq, role, content, calls, callId);
        budget.checkActive();
        return saved;
      });
      emit('message', message);
    },
    execute: async (call, request) => {
      try {
        return await runTool({ ...ctx, runBudget: budget,
          readLimit: () => readPageLimit(model.mainTarget, estimateRequest(request))
        }, call, signal, async raw => {
          type Result = { id: string };
          const result = raw as Result | { pinned: Result[]; hits: Result[] };
          const pages = 'hits' in result ? [...result.pinned, ...result.hits] : [result];
          if (pages.length) await rememberConversationPages(db, run.conversation.id, pages.map(({ id }) => id));
        });
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof RunBudgetError) throw error;
        log.error('agent_run_failed', { run_id: run.runId, error: 'tool_failed', ...sqlstate(error) });
        throw new AgentRunError('tool_failed');
      }
    }
  });
  if ('content' in result) {
    const title = await generateTitle(db, run, result.content!, model, budget, track);
    if (title) emit('title', title);
  }
}
