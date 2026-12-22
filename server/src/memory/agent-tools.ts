import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Context } from '../access/index.ts';
import { query, read } from './pages.ts';
import { queryInput, readInput } from './inputs.ts';
import { ApiError, parse } from '../shared/index.ts';
import type { ToolCall } from '../ai/index.ts';

type AgentTool<I> = {
  name: string;
  description: string;
  schema: z.ZodType<I>;
  run(ctx: Context, input: I, signal: AbortSignal): Promise<unknown>;
};

export function defineTool<I>(tool: AgentTool<I>) {
  return {
    name: tool.name,
    spec: {
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: { ...z.toJSONSchema(tool.schema, { target: 'draft-07', io: 'input' }), type: 'object' }
      }
    },
    run(ctx: Context, raw: unknown, signal: AbortSignal) {
      return tool.run(ctx, parse(tool.schema, raw), signal);
    }
  };
}

const tools = [
  defineTool({
    name: 'query',
    description: 'Search or list memory pages. When a search matches pinned pages, they are returned separately in `pinned` (at most 3): each is the most important page on its topic, holding a settled decision, preference or convention. Read every pinned page before acting on the topic and follow it; raise any conflict with the user instead of silently deviating. `hits` holds the other matches.',
    // Keep the external project hint out of the built-in agents' per-request context budget.
    schema: queryInput.omit({ project: true }), run: query
  }),
  defineTool({ name: 'read', description: 'Read a page by ID or continue reading by offset. An overview page lists detail pages: read the linked detail before relying on a line.', schema: readInput, run: read })
];

export const toolSpecs = tools.map(tool => tool.spec);

export async function runTool(ctx: Context, call: ToolCall, signal: AbortSignal, observe?: (result: unknown, tool: string) => Promise<void>,
  additional: ReturnType<typeof defineTool>[] = []) {
  signal.throwIfAborted();
  const memoryTool = tools.find(tool => tool.name === call.name);
  const tool = memoryTool ?? additional.find(tool => tool.name === call.name);
  if (!tool) return JSON.stringify({ error: new ApiError('unknown_tool', 'Unknown tool').toObject() });

  let input: unknown;
  try {
    input = JSON.parse(call.arguments);
  } catch {
    return JSON.stringify({ error: new ApiError('invalid_input', 'Invalid JSON arguments').toObject() });
  }

  try {
    const result = await tool.run({ ...ctx, request_id: randomUUID() }, input, signal);
    signal.throwIfAborted();
    if (memoryTool) await observe?.(result, call.name);
    return JSON.stringify(result);
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
      return JSON.stringify({ error: error.toObject() });
    }
    throw error;
  }
}
