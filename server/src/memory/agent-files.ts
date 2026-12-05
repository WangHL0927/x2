import { z } from 'zod';
import { filePath, sectionPaths } from '../ai/index.ts';
import { ApiError, notFound, offset } from '../shared/index.ts';
import type { Database } from '../shared/index.ts';
import type { PoolClient } from 'pg';
import { defineTool } from './agent-tools.ts';
import { readBody } from './pages.ts';

const fileLimit = 20_000;
const conversationLimit = 200_000;
const pathInput = z.object({ path: filePath });
const writeInput = pathInput.extend({
  content: z.string().refine(content => content.isWellFormed() && !content.includes('\u0000'))
});
const readOffset = offset.default(0);

export async function listAgentFiles(tx: PoolClient, conversationId: string, prefix = '') {
  const { rows } = await tx.query<{ path: string; chars: number }>(`
    select path, char_length(content) as chars from agent_file
    where conversation_id = $1 and starts_with(path, $2) order by path`, [conversationId, prefix]);
  return rows;
}

export function createLongTaskTools(db: Database, conversationId: string,
  lockRun: (tx: PoolClient) => Promise<void>, draftBody?: string) {
  function mutateFiles<T>(signal: AbortSignal, mutate: (tx: PoolClient) => Promise<T>) {
    return db.tx(async tx => {
      await lockRun(tx);
      // Serialize mutations in the same conversation before checking the total.
      await tx.query('select id from conversation where id = $1 for no key update', [conversationId]);
      signal.throwIfAborted();
      const result = await mutate(tx);
      await lockRun(tx);
      return result;
    });
  }

  function saveFile(path: string, content: string, signal: AbortSignal, append = false) {
    return mutateFiles(signal, async tx => {
      if (append) {
        const { rows: [file] } = await tx.query<{ content: string }>(
          'select content from agent_file where conversation_id = $1 and path = $2', [conversationId, path]);
        content = (file?.content ?? '') + content;
      }
      if (Array.from(content).length > fileLimit) {
        throw new ApiError('invalid_input', 'File exceeds 20,000 characters. Use a different file.');
      }
      const { rowCount } = await tx.query(`
        insert into agent_file (conversation_id, path, content)
        select $1, $2, $3 where char_length($3) + coalesce((
          select sum(char_length(content)) from agent_file where conversation_id = $1 and path <> $2), 0) <= $4
        on conflict (conversation_id, path) do update set content = excluded.content`,
      [conversationId, path, content, conversationLimit]);
      if (!rowCount) throw new ApiError('invalid_input', 'Working directory exceeds 200,000 characters');
      return { path };
    });
  }

  async function assembleSections(sections: string[]) {
    const rows = await db.query<{ path: string; content: string }>(
      'select path, content from agent_file where conversation_id = $1 and path = any($2::text[])',
      [conversationId, sections]);
    const byPath = new Map(rows.map(({ path, content }) => [path, content]));
    if (sections.some(path => !byPath.has(path))) return null;
    return sections.map(path => byPath.get(path)).join('\n\n');
  }

  const tools: ReturnType<typeof defineTool>[] = [
    defineTool({
      name: 'write_file', description: 'Create or replace a file. Limit: 20,000 characters per file and 200,000 total.',
      schema: writeInput,
      run: (_, { path, content }, signal) => saveFile(path, content, signal)
    }),
    defineTool({
      name: 'append_file', description: 'Append to a file or create it if missing. Use another file if it exceeds 20,000 characters.',
      schema: writeInput,
      run: (_, { path, content }, signal) => saveFile(path, content, signal, true)
    }),
    defineTool({
      name: 'read_file', description: 'Read a file by path or continue by offset',
      schema: pathInput.extend({ offset: readOffset }),
      async run(ctx, { path, offset }) {
        const file = await db.one<{ content: string }>(
          'select content from agent_file where conversation_id = $1 and path = $2', [conversationId, path]);
        if (!file) notFound();
        const { body, next_offset } = readBody(file.content, offset, ctx.readLimit?.());
        return { path, content: body, next_offset };
      }
    }),
    defineTool({
      name: 'list_files', description: 'List file paths and character counts, optionally filtered by a path prefix',
      schema: z.object({ prefix: z.union([filePath, z.literal('')]).optional() }),
      async run(_, { prefix }) {
        return { files: await db.withClient(tx => listAgentFiles(tx, conversationId, prefix)) };
      }
    }),
    defineTool({
      name: 'delete_file', description: 'Delete a file by path', schema: pathInput,
      run: (_, { path }, signal) => mutateFiles(signal, async tx => {
        await tx.query('delete from agent_file where conversation_id = $1 and path = $2', [conversationId, path]);
        return { path };
      })
    }),
    defineTool({
      name: 'preview_assembly', description: 'Read files joined in the supplied order, with continuation by offset',
      schema: z.object({ sections: sectionPaths, offset: readOffset }),
      async run(ctx, { sections, offset }) {
        const body = await assembleSections(sections);
        if (body === null) notFound();
        return readBody(body, offset, ctx.readLimit?.());
      }
    })
  ];
  if (draftBody !== undefined) tools.push(defineTool({
    name: 'read_draft', description: 'Read the current draft or continue reading by offset',
    schema: z.object({ offset: readOffset }),
    async run(ctx, { offset }) { return readBody(draftBody, offset, ctx.readLimit?.()); }
  }));

  return { tools, assembleSections };
}
