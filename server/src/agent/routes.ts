import { PassThrough } from 'node:stream';
import { z } from 'zod';
import type { Routes } from '../access/index.ts';
import { requireUser } from '../access/index.ts';
import { AgentRunError, ChatModelError, chatModelAborted, ContextBudgetError, loadChatModel, RunBudget, RunBudgetError } from '../ai/index.ts';
import { ApiError, done, idInput, log, parse, positiveInteger, sqlstate, uuid } from '../shared/index.ts';
import { archiveConversation, checkConversationAccess, finishRun, getConversation, listConversations, renameConversation, startRun } from './conversations.ts';
import { conversationByDraft, getBuiltinConversation, listBuiltinConversations } from './builtin-conversations.ts';
import { runAgent } from './loop.ts';

const characters = (max: number) => z.string().min(1)
  .refine(value => value.isWellFormed() && !value.includes('\0') && Array.from(value).length <= max);
const sendInput = z.object({ conversation_id: uuid.optional(), content: characters(20_000).refine(value => value.trim()),
  timezone: z.string().optional() });
const renameInput = idInput.extend({ title: z.string().trim().pipe(characters(100)) });
const listInput = z.object({ q: characters(100).optional(), rows: z.number().int().min(1).max(100).default(30), cursor: z.string().min(1).max(256).optional() });

export const conversationRoutes: Routes = (v1, { db, ctx }) => {
  v1.post('/conversation/list', request => {
    requireUser(request.actor);
    const { rows, cursor, q } = parse(listInput, request.body);
    return listConversations(db, request.actor, rows, cursor, q);
  });

  v1.post('/conversation/get', request => {
    requireUser(request.actor);
    return getConversation(db, request.actor, parse(idInput, request.body).id);
  });

  v1.post('/conversation/agent-list', request => {
    requireUser(request.actor);
    const { agent_id, page, rows } = parse(z.object({ agent_id: uuid,
      page: z.number().int().min(1).max(1_000_000).default(1),
      rows: z.number().int().min(1).max(100).default(30) }), request.body);
    return listBuiltinConversations(db, request.actor, agent_id, page, rows);
  });

  v1.post('/conversation/by-draft', request => {
    requireUser(request.actor);
    return conversationByDraft(db, request.actor, parse(z.object({ draft_id: uuid }), request.body).draft_id);
  });

  v1.post('/conversation/agent-get', request => {
    requireUser(request.actor);
    return getBuiltinConversation(db, request.actor, parse(idInput, request.body).id);
  });

  v1.post('/conversation/rename', request => {
    requireUser(request.actor);
    const { id, title } = parse(renameInput, request.body);
    return done(renameConversation(db, request.actor, id, title));
  });

  v1.post('/conversation/archive', request => {
    requireUser(request.actor);
    return done(archiveConversation(db, request.actor, parse(idInput, request.body).id));
  });

  v1.post('/conversation/send', async (request, reply) => {
    requireUser(request.actor);
    const { conversation_id, content, timezone } = parse(sendInput, request.body);
    const deadline = Date.now() + positiveInteger(process.env.AGENT_RUN_TIMEOUT_MS, 240_000);
    const disconnect = new AbortController();
    const onClose = () => disconnect.abort();
    reply.raw.once('close', onClose);
    if (reply.raw.destroyed) onClose();
    const { model, budget, run } = await prepare();
    const stream = new PassThrough();

    async function prepare() {
      let budget: RunBudget | undefined;
      try {
        if (conversation_id) await checkConversationAccess(db, request.actor, conversation_id);
        const model = await loadChatModel(db, request.actor.tenant_id);
        if (model.unavailable) throw new ApiError(model.unavailable, 'Chat model is unavailable');
        budget = new RunBudget(deadline, model.maxRequests, disconnect.signal);
        const run = await startRun(db, request.actor, model, conversation_id, content);
        return { model, budget, run };
      } catch (error) {
        budget?.close();
        reply.raw.removeListener('close', onClose);
        throw error;
      }
    }

    function emit(event: string, data: object) {
      if (!disconnect.signal.aborted) stream.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
    void (async () => {
      let status: 'succeeded' | 'failed' | 'cancelled' = 'succeeded';
      let error: ApiError | null = null;
      try {
        emit('run', { run_id: run.runId, conversation_id: run.conversation.id,
          title: run.conversation.title, user_message: run.userMessage });
        await runAgent(ctx(request, 'assistant'), run, model, timezone, budget, emit);
        budget.checkCancellation();
      } catch (cause) {
        if (disconnect.signal.aborted || chatModelAborted(cause)) {
          status = 'cancelled';
        } else {
          status = 'failed';
          if (cause instanceof ApiError) error = cause;
          else if (cause instanceof ChatModelError || cause instanceof AgentRunError
            || cause instanceof ContextBudgetError || cause instanceof RunBudgetError) error = new ApiError(cause.code, cause.message);
          else {
            error = new ApiError('internal_error', 'Internal server error');
            log.error('agent_run_failed', { run_id: run.runId, error: error.body.details.reason, ...sqlstate(cause) });
          }
        }
      }
      try {
        await finishRun(db, run, status, error?.body.details.reason ?? null);
        if (status === 'succeeded') emit('done', { run_id: run.runId });
        if (error) emit('error', error.toObject());
      } catch (cause) {
        log.error('agent_run_failed', { run_id: run.runId, error: 'internal_error', ...sqlstate(cause) });
        emit('error', new ApiError('internal_error', 'Internal server error').toObject());
      } finally {
        budget.close();
        reply.raw.removeListener('close', onClose);
        stream.end();
      }
    })();
    return reply.type('text/event-stream').header('Cache-Control', 'no-cache, no-transform').send(stream);
  });
};
