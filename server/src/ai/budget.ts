import type { ChatCompletionTool, ChatCompletionToolChoiceOption } from 'openai/resources/chat/completions';
import type { ChatMessage } from './chat-model.ts';

export type RequestInput = {
  system?: string;
  messages: ChatMessage[];
  tools?: ChatCompletionTool[];
  toolChoice?: ChatCompletionToolChoiceOption;
};

export function jsonBytes(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

export function estimateRequest({ system, messages, tools, toolChoice }: RequestInput) {
  return jsonBytes({ system, messages, tools, tool_choice: toolChoice }) + 16 * messages.length + 64;
}

export function budget(window: number, output: number) {
  const B = window - Math.ceil(window / 5) - output;
  return { B, mainTarget: Math.min(B, Math.floor(window / 4)) };
}

export class ContextBudgetError extends Error {
  readonly code = 'context_budget';

  constructor(options?: ErrorOptions) {
    super('context_budget', options);
  }
}

export function checkRequest(input: RequestInput, B: number) {
  if (estimateRequest(input) > B) throw new ContextBudgetError();
}

export function readPageLimit(mainTarget: number, estimate: number) {
  return Math.max(1_000, Math.min(20_000, Math.floor((mainTarget - estimate) / 3)));
}
