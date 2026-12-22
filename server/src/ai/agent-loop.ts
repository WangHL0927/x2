import type { ChatCompletionTool, ChatCompletionToolChoiceOption } from 'openai/resources/chat/completions';
import type { ChatMessage } from './chat-model.ts';
import type { RequestInput } from './budget.ts';
import { RunBudgetError } from './run-budget.ts';

export type ToolCall = { id: string; name: string; arguments: string };

export class AgentRunError extends Error {
  readonly code: 'tool_failed';

  constructor(code: AgentRunError['code']) {
    super(code);
    this.code = code;
  }
}

export function assistantMessage(content: string | null, calls: ToolCall[] | null): ChatMessage {
  return { role: 'assistant', content,
    ...(calls && { tool_calls: calls.map(({ id, name, arguments: args }) =>
      ({ id, type: 'function', function: { name, arguments: args } })) }) };
}

type Tool = Extract<ChatCompletionTool, { type: 'function' }>;
type Reply = {
  content: string | null;
  toolCalls: ToolCall[];
};
type LoopOptions<T> = {
  system: string;
  messages: ChatMessage[];
  tools: Tool[];
  end?: { spec: Tool; parse(call: ToolCall): T | Promise<T> };
  model(messages: ChatMessage[], tools: Tool[], choice: ChatCompletionToolChoiceOption | undefined,
    signal: AbortSignal, delta: (text: string) => void): Promise<Reply>;
  lastRequest: () => boolean;
  signal: AbortSignal;
  execute(call: ToolCall, request: RequestInput): Promise<string>;
  delta?: (text: string) => void;
  message(role: 'assistant' | 'tool', content: string | null, calls: ToolCall[] | null, callId: string | null): Promise<void>;
  step?: () => Promise<void>;
};

export async function runLoop<T>({ system, messages, tools, end, model, lastRequest, signal, execute,
  delta = () => {}, message, step: afterStep }: LoopOptions<T>) {
  const systemMessage = { role: 'system', content: system } as const;
  const available = end ? [...tools, end.spec] : tools;
  const lastTools = end ? [end.spec] : tools;
  const lastChoice = end ? { type: 'function' as const, function: { name: end.spec.function.name } } : 'none';
  for (;;) {
    signal.throwIfAborted();
    const last = lastRequest();
    const { content, toolCalls } = await model([systemMessage, ...messages],
      last ? lastTools : available, last || (end && !tools.length) ? lastChoice : undefined, signal, delta);
    signal.throwIfAborted();
    const calls = toolCalls.length ? toolCalls : null;
    await message('assistant', content, calls, null);
    messages.push(assistantMessage(content, calls));
    if (!end && !calls) return { content };
    if (!end && last) throw new RunBudgetError('run_request_quota');

    let result: { value: T } | undefined;
    for (const call of toolCalls) {
      if (end && call.name === end.spec.function.name) {
        if (result) throw new AgentRunError('tool_failed');
        result = { value: await end.parse(call) };
        signal.throwIfAborted();
        const accepted = '{}';
        await message('tool', accepted, null, call.id);
        messages.push({ role: 'tool', tool_call_id: call.id, content: accepted });
      } else if (!last && !result) {
        const nextIsLast = lastRequest();
        const output = await execute(call, {
          messages: [systemMessage, ...messages],
          tools: nextIsLast ? lastTools : available,
          toolChoice: nextIsLast ? lastChoice : undefined
        });
        signal.throwIfAborted();
        await message('tool', output, null, call.id);
        messages.push({ role: 'tool', tool_call_id: call.id, content: output });
      } else {
        const output = '{"error":"not_executed"}';
        await message('tool', output, null, call.id);
        messages.push({ role: 'tool', tool_call_id: call.id, content: output });
      }
    }
    if (last && !result) throw new RunBudgetError('run_request_quota');
    await afterStep?.();
    if (result) return result;
  }
}
