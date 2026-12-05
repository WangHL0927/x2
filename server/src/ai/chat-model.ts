import OpenAI from 'openai';
import type { ChatCompletionMessageParam, ChatCompletionTool, ChatCompletionToolChoiceOption } from 'openai/resources/chat/completions';
import type { Database } from '../shared/index.ts';
import { budget, checkRequest } from './budget.ts';
import { RunBudgetError } from './run-budget.ts';
import type { RunBudget } from './run-budget.ts';
import { chatErrorCode, modelClient } from './model-client.ts';
import { builtinProfile } from './model-providers.ts';
import { withModelUsage } from './model-usage.ts';
import type { ModelCall, ModelUsage } from './model-usage.ts';

export type ChatMessage = ChatCompletionMessageParam;

export class ChatModelError extends Error {
  readonly code: ReturnType<typeof chatErrorCode> | 'ai_output_truncated';

  constructor(code: ChatModelError['code']) {
    super(code);
    this.code = code;
  }
}

export async function loadChatModel(db: Database, tenantId: string) {
  const settings = await builtinProfile(db, tenantId, 'assistant');
  if (!settings) return { unavailable: 'ai_not_configured' } as const;
  const { model, baseURL, apiKey, timeout, provider, provider_id } = settings;
  const { B, mainTarget } = budget(settings.context_window, settings.max_output_tokens);
  const client = modelClient(baseURL, apiKey, timeout);

  function request<T>(purpose: 'chat' | 'chat_title' | 'chat_compact', runBudget: RunBudget,
    track: (usage: ModelUsage) => Promise<void>, run: (signal: AbortSignal, call: ModelCall) => Promise<T>) {
    const requestMs = runBudget.reserve(timeout);
    const { signal } = runBudget;
    return withModelUsage(purpose, model, { provider, provider_id }, track, async call => {
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), requestMs);
      const requestSignal = AbortSignal.any([signal, deadline.signal]);
      try {
        requestSignal.throwIfAborted();
        const result = await run(requestSignal, call);
        requestSignal.throwIfAborted();
        runBudget.checkActive();
        return result;
      } catch (error) {
        if (signal.aborted || (!deadline.signal.aborted && error instanceof OpenAI.APIUserAbortError)) {
          call.cancelled = true;
          throw signal.aborted ? signal.reason : error;
        }
        if (error instanceof RunBudgetError) {
          call.error = error.code;
          throw error;
        }
        if (requestMs < timeout && deadline.signal.aborted) {
          call.error = 'run_deadline';
          throw new RunBudgetError('run_deadline');
        }
        const code = deadline.signal.aborted ? 'ai_timeout'
          : error instanceof ChatModelError ? error.code : chatErrorCode(error);
        call.error = code;
        throw new ChatModelError(code);
      } finally {
        clearTimeout(timer);
      }
    });
  }

  return {
    model, profileRev: settings.rev, maxRequests: settings.max_requests, B, mainTarget,
    reply(messages: ChatMessage[], tools: ChatCompletionTool[], choice: ChatCompletionToolChoiceOption | undefined, runBudget: RunBudget,
      track: (usage: ModelUsage) => Promise<void>, delta: (text: string) => void) {
      checkRequest({ messages, tools, toolChoice: choice }, B);
      return request('chat', runBudget, track, async (signal, call) => {
        const stream = await client.chat.completions.create({
          model, messages, tools, max_tokens: settings.max_output_tokens, stream: true, stream_options: { include_usage: true },
          ...(choice && { tool_choice: choice })
        }, { signal });
        let content = '';
        let finished = false;
        const calls = new Map<number, { id: string; name: string; arguments: string }>();
        try {
          for await (const chunk of stream) {
            signal.throwIfAborted();
            if (chunk.usage) call.usage = chunk.usage;
            const choice = chunk.choices[0];
            if (!choice) continue;
            if (choice.finish_reason) finished = choice.finish_reason === 'stop' || choice.finish_reason === 'tool_calls';
            const part = choice.delta.content;
            if (part) {
              content += part;
              delta(part);
            }
            for (const tool of choice.delta.tool_calls ?? []) {
              const entry = calls.get(tool.index) ?? { id: '', name: '', arguments: '' };
              if (tool.id) entry.id = tool.id;
              entry.name += tool.function?.name ?? '';
              entry.arguments += tool.function?.arguments ?? '';
              calls.set(tool.index, entry);
            }
          }
        } catch (error) {
          signal.throwIfAborted();
          if (finished || error instanceof OpenAI.APIError) throw error;
          throw new ChatModelError('ai_output_truncated');
        }
        if (!finished) throw new ChatModelError('ai_output_truncated');
        const toolCalls = [...calls].sort(([a], [b]) => a - b).map(([, entry]) => entry);
        if ((!content && !toolCalls.length) || toolCalls.some(tool => !tool.id || !tool.name)) {
          throw new ChatModelError('ai_call_failed');
        }
        return { content: content || null, toolCalls };
      });
    },
    text(purpose: 'chat_title' | 'chat_compact', prompt: string, context: object, runBudget: RunBudget,
      track: (usage: ModelUsage) => Promise<void>) {
      const messages: ChatMessage[] = [
        { role: 'system', content: prompt }, { role: 'user', content: JSON.stringify(context) }
      ];
      checkRequest({ messages }, B);
      return request(purpose, runBudget, track, async (signal, call) => {
        const response = await client.chat.completions.create({
          model, messages, max_tokens: settings.max_output_tokens
        }, { signal });
        call.usage = response?.usage;
        const result = response?.choices?.[0];
        if (result?.finish_reason === 'length') throw new ChatModelError('ai_output_truncated');
        const content = result?.message?.content;
        if (!content?.trim() || !content.isWellFormed() || content.includes('\0')) {
          throw new ChatModelError('ai_call_failed');
        }
        return content.trim();
      });
    }
  };
}

export type ChatModel = Exclude<Awaited<ReturnType<typeof loadChatModel>>, { unavailable: string }>;

export function chatModelAborted(error: unknown) {
  return error instanceof OpenAI.APIUserAbortError;
}
