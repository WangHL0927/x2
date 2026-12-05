import { productName } from './shared/index.ts';
import { readFileSync } from 'node:fs';
import { readIntake } from './ai/index.ts';
import { createMcpHandler, Server } from '@modelcontextprotocol/server';
import type { Tool } from '@modelcontextprotocol/server';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { submit } from './intake/index.ts';
import { ApiError, errorResponse } from './shared/index.ts';
import { parse } from './shared/index.ts';
import { feedback, query, read } from './memory/index.ts';
import type { Context } from './access/index.ts';
import { randomUUID } from 'node:crypto';
import { feedbackInput, queryInput, readInput } from './memory/index.ts';
import { submitInput } from './intake/index.ts';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

const tools = {
  query: {
    description: 'Search or list memory pages. When a search matches pinned pages, they are returned separately in `pinned` (at most 3): each is the most important page on its topic, holding a settled decision, preference or convention. Read every pinned page before acting on the topic and follow it; raise any conflict with the user instead of silently deviating. `hits` holds the other matches.',
    schema: queryInput, run: query
  },
  read: {
    description: 'Read a page by ID or continue reading by offset. When continuing, pass the `rev` returned by the first read.',
    schema: readInput, run: read
  },
  submit: {
    description: 'Submit a draft under the intake standard. Without the intake skill, call `intake_standard` before the first submit in a session. Check draft_id in the receipt.',
    schema: submitInput, run: submit
  },
  intake_standard: {
    description: 'Return the current intake standard that the server reviewer applies to submitted drafts.',
    schema: z.object({}), run: async () => ({ text: (await readIntake()).text })
  },
  feedback: { description: 'Record a batch of up to 50 feedback items. Use the request_id in the query or read result for relevance feedback. A note is optional.', schema: feedbackInput, run: feedback }
};

const listedTools = Object.entries(tools).map(([name, tool]) => ({
  name,
  description: tool.description,
  inputSchema: { ...z.toJSONSchema(tool.schema, { target: 'draft-07', io: 'input' }), type: 'object' } as Tool['inputSchema']
}));

function initializeInstructions() {
  return `${productName} is this user's shared memory across agents and machines. Before relying on past decisions, preferences, project conventions or earlier troubleshooting, call \`query\` and use \`read\` for full pages. Pinned results are the most important pages on their topic: read and follow them before acting. When submitting, follow the intake standard in the ${productName}-intake skill, or call \`intake_standard\` first if you do not have that skill.`;
}

export async function handleMcp(ctx: Context, req: FastifyRequest, reply: FastifyReply) {
  const messages = Array.isArray(req.body) ? req.body : [req.body];
  const needsInstructions = messages.some(body => body && typeof body === 'object'
    && 'method' in body && body.method === 'server/discover');
  const server = new Server({ name: productName, version }, {
    capabilities: { tools: {} }, ...(needsInstructions && { instructions: initializeInstructions() })
  });
  server.setRequestHandler('tools/list', () => ({ tools: listedTools }));
  let readCalls = 0;
  server.setRequestHandler('tools/call', async ({ params }) => {
    try {
      if (!Object.hasOwn(tools, params.name)) throw new ApiError('unknown_tool', 'Unknown tool');
      const name = params.name as keyof typeof tools;
      const attributed = params.name === 'query' || params.name === 'read';
      const requestId = attributed && (readCalls++ > 0 || req.headers['x-request-id']) ? randomUUID() : ctx.request_id;
      const raw = params.arguments ?? {};
      const context = { ...ctx, request_id: requestId };
      const result = await tools[name].run(context, raw);
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    } catch (error) {
      const response = errorResponse(error);
      if (response.status >= 500) req.log.error({ event: 'mcp_tool_failed' });
      return { isError: true, content: [{ type: 'text', text: JSON.stringify(response.toObject()) }] };
    }
  });

  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  const request = new Request(`${req.protocol}://${req.host}${req.url}`, { method: req.method, headers });
  const handler = createMcpHandler(() => server, { legacy: 'reject' });
  try {
    const response = await handler.fetch(request, { parsedBody: req.body });
    return await reply.send(response);
  } finally {
    await handler.close();
  }
}
