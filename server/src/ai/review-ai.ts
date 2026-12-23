import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import OpenAI from 'openai';
import { z } from 'zod';
import type { ChatCompletionTool, ChatCompletionToolChoiceOption } from 'openai/resources/chat/completions';
import { AgentRunError } from './agent-loop.ts';
import { budget, checkRequest, ContextBudgetError } from './budget.ts';
import { RunBudgetError } from './run-budget.ts';
import type { RunBudget } from './run-budget.ts';
import type { ToolCall } from './agent-loop.ts';
import type { ChatMessage } from './chat-model.ts';
import { proposedKind, spaceInput, uuid } from '../shared/index.ts';
import type { Database, ProposedKind } from '../shared/index.ts';
import { modelTags } from '../shared/index.ts';
import { readIntake } from './intake.ts';
import { chatErrorCode, modelClient, retryAfterSeconds } from './model-client.ts';
import type { ModelSettings } from './model-client.ts';
import { builtinProfile } from './model-providers.ts';
import type { BuiltinProfile } from './model-providers.ts';
import { withModelUsage } from './model-usage.ts';
import type { AnalysisPurpose, ModelCall, ModelUsage } from './model-usage.ts';
import type { ReviewError } from './review-failures.ts';

type AiRevision = {
  title?: string;
  kind?: ProposedKind;
  body: string;
  target_space: string;
  target_space_id: string;
};

export type Assessment = {
  action: 'approve' | 'reject' | 'merge';
  reviewer_type: 'rule' | 'ai' | 'human';
  reason: string;
  prompt_version?: string;
  model?: string;
  run_id?: string;
  model_outcome?: 'approve' | 'reject' | 'uncertain' | 'revise' | 'merge' | 'supersede';
  revision?: AiRevision;
  tags?: string[];
  tag_model?: string;
  tags_expected?: { tags: string[]; tags_locked: boolean };
  target_page_id?: string;
  merge?: { target_space_id: string; base_rev: number; body: string; title?: string; tags?: string[] };
  duplicate_of?: string | null;
  // The overview a new page joins. Applied at publication, not persisted in the decision.
  overview_page_id?: string | null;
  basis?: ReviewVerdict['basis'];
  grounds?: ReviewVerdict['grounds'];
  result_id?: string | null;
  conflicts_with?: string[];
  // Pages this draft outdates, at the revision the reviewer read. Used at publication, not persisted in the decision.
  conflict_pages?: { id: string; rev: number; space_id: string }[];
  context_space_ids?: string[];
  failure?: { category: ReviewError };
};
const pageId = uuid.transform(id => id.toLowerCase());
const verdictInput = z.object({
  outcome: z.enum(['approve', 'reject', 'uncertain', 'revise', 'merge', 'supersede']),
  reason: z.string().trim().min(1).max(4096).refine(value => value.isWellFormed() && !value.includes('\u0000')),
  duplicate_of: pageId.nullable(),
  target_page_id: pageId.nullish(),
  overview_page_id: pageId.nullish(),
  tags: z.unknown().optional().transform(modelTags),
  conflicts_with: z.array(pageId).max(5).transform(ids => [...new Set(ids)])
});
const deletionVerdictInput = verdictInput.extend({
  basis: z.enum(['covered', 'obsolete', 'unused', 'other']).nullish(),
  grounds: z.array(z.object({ ref: z.string(), quote: z.string() })).optional(),
  result_id: z.string().nullish()
});
export type ReviewVerdict = z.infer<typeof deletionVerdictInput>;
export type ReviewFailure = {
  error: ReviewError; model?: string; prompt_version?: string;
  retryAfterSeconds?: number;
};
type Unavailable = { unavailable: 'ai_not_configured' | 'ai_prompt_unavailable' };
type TrackUsage = (call: ModelUsage) => void | Promise<void>;
function renderPrompt(template: string, intake: string) {
  return template.replaceAll('{{intake}}', () => intake);
}

type Model = { client: OpenAI; model: string };

function chatModel({ baseURL, apiKey, model, timeout }: ModelSettings): Model {
  return { client: modelClient(baseURL, apiKey, timeout), model };
}

type Stage = 'review' | 'revise' | 'merge' | 'review_overview';
type CuratorStage = 'consolidate' | 'correct';
type BuiltinStage = Stage | CuratorStage | 'organize' | 'write_entry' | 'check_entry';

export function reviewAssessment(verdict: ReviewVerdict, allowed: ReadonlySet<string>,
  model: string, prompt_version: string, consolidate: boolean, publishConflicts: boolean): Assessment | ReviewFailure {
  const { outcome, target_page_id, tags, basis: _basis, grounds: _grounds, result_id: _result, ...details } = verdict;
  const merging = outcome === 'merge' || outcome === 'supersede';
  const references = [...details.conflicts_with, details.duplicate_of, target_page_id, details.overview_page_id];
  if ((merging && !target_page_id && !consolidate) || references.some(id => id && !allowed.has(id))) {
    return { error: 'ai_invalid_references', model, prompt_version };
  }
  const clear = !details.duplicate_of && (publishConflicts || !details.conflicts_with.length);
  // A consolidation publishes only on a clear approval; anything else is rejected without human review.
  const action = consolidate ? (clear && outcome === 'approve' ? 'approve' : 'reject')
    : clear && merging ? 'merge'
    : clear && (outcome === 'approve' || outcome === 'revise') ? 'approve' : 'reject';
  return { reviewer_type: 'ai', model, prompt_version, ...details, action, model_outcome: outcome,
    ...(action === 'approve' && outcome !== 'revise' && tags && { tags, tag_model: model }),
    ...(action === 'merge' && target_page_id && { target_page_id }) };
}

export class ReviewModelError extends Error {
  readonly code: ReviewError;
  readonly retryAfterSeconds?: number;

  constructor(code: ReviewError, retryAfterSeconds?: number) {
    super(code);
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function endTool<T extends z.ZodType>(name: string, schema: T) {
  return {
    spec: { type: 'function' as const, function: { name,
      parameters: { ...z.toJSONSchema(schema, { target: 'draft-07', io: 'input' }), type: 'object' }
    } },
    parse(call: ToolCall): z.infer<T> {
      let raw: unknown;
      try {
        raw = JSON.parse(call.arguments);
      } catch {
        throw new ReviewModelError('ai_invalid_json');
      }
      const parsed = schema.safeParse(raw);
      if (!parsed.success) throw new ReviewModelError('ai_invalid_response');
      return parsed.data;
    }
  };
}

export const verdictToolSpec = endTool('submit_verdict', verdictInput);
export const deletionVerdictToolSpec = endTool('submit_verdict', deletionVerdictInput);

export async function loadReviewer(profile: BuiltinProfile) {
  let prompts: Record<Stage, string>;
  try {
    const [{ shared }, review, revise, merge, reviewOverview] = await Promise.all([
      readIntake(),
      profile.prompt?.trim() ? profile.prompt : readFile(new URL('../../prompts/review.md', import.meta.url), 'utf8'),
      readFile(new URL('../../prompts/revise.md', import.meta.url), 'utf8'),
      readFile(new URL('../../prompts/merge.md', import.meta.url), 'utf8'),
      readFile(new URL('../../prompts/review_overview.md', import.meta.url), 'utf8')
    ]);
    if (![review, revise, merge, reviewOverview].every(prompt => prompt.trim())) return { unavailable: 'ai_prompt_unavailable' } as const;
    prompts = {
      review: profile.prompt?.trim() ? profile.prompt : renderPrompt(review, shared),
      revise: renderPrompt(revise, shared), merge, review_overview: reviewOverview
    };
  } catch {
    return { unavailable: 'ai_prompt_unavailable' } as const;
  }
  return { ...builtinModel(profile, JSON.stringify(prompts)), prompts };
}

function builtinModel(settings: BuiltinProfile, versionInput: string) {
  const { model, client } = chatModel(settings);
  const { B, mainTarget } = budget(settings.context_window, settings.max_output_tokens);
  const prompt_version = createHash('sha256').update(versionInput).digest('hex').slice(0, 12);
  return {
    model, prompt_version, timeout: settings.timeout, B, mainTarget,
    agentId: settings.agent_id, profileRev: settings.rev,
    maxOutput: settings.max_output_tokens,
    reply(stage: BuiltinStage | AnalysisPurpose, messages: ChatMessage[], tools: ChatCompletionTool[], choice: ChatCompletionToolChoiceOption | undefined,
      runBudget: RunBudget, track: TrackUsage, reserveForEnd = false) {
      checkRequest({ messages, tools, toolChoice: choice }, B);
      const timeout = runBudget.reserve(settings.timeout, Number(reserveForEnd));
      const { signal } = runBudget;
      return withModelUsage(stage, model, settings, track, async call => {
        try {
          const response = await client.chat.completions.create({
            model, messages, tools, max_tokens: settings.max_output_tokens, ...(choice && { tool_choice: choice })
          }, { signal, timeout });
          call.usage = response?.usage;
          runBudget.checkActive();
          const result = Array.isArray(response?.choices) ? response.choices[0] : undefined;
          if (result?.finish_reason === 'length') throw new ReviewModelError('ai_output_truncated');
          const message = result?.message;
          const toolCalls = (message?.tool_calls ?? []).flatMap(tool => tool.type === 'function'
            ? [{ id: tool.id, name: tool.function.name, arguments: tool.function.arguments }] : []);
          const content = message?.content || null;
          if ((!content && !toolCalls.length) || toolCalls.some(tool => !tool.id || !tool.name)) {
            throw new ReviewModelError(reserveForEnd ? 'ai_invalid_response' : 'ai_call_failed');
          }
          return { content, toolCalls };
        } catch (error) {
          if (signal.aborted) {
            call.cancelled = true;
            throw signal.reason;
          }
          if (timeout < settings.timeout && error instanceof OpenAI.APIConnectionTimeoutError) {
            call.error = 'run_deadline';
            throw new RunBudgetError('run_deadline');
          }
          if (error instanceof RunBudgetError) {
            call.error = error.code;
            throw error;
          }
          const failure = error instanceof ReviewModelError ? error : new ReviewModelError(chatErrorCode(error),
            error instanceof OpenAI.APIError && error.status === 429
              ? retryAfterSeconds(error.headers?.get('retry-after')) : undefined);
          call.error = failure.code;
          throw failure;
        }
      });
    }
  };
}

export function reviewLoopFailure(error: unknown, model: string, prompt_version: string): ReviewFailure {
  if (error instanceof ContextBudgetError || error instanceof RunBudgetError) return { error: error.code, model, prompt_version };
  if (error instanceof ReviewModelError) return { error: error.code, model, prompt_version,
    retryAfterSeconds: error.retryAfterSeconds };
  if (error instanceof AgentRunError) return { error: 'ai_invalid_response', model, prompt_version };
  throw error;
}

async function callModel<T extends z.ZodType>({ client, model }: Model, outputLimit: number, messages: ChatMessage[],
  schema: T, signal: AbortSignal,
  failure: (error: ReviewError) => ReviewFailure, call: ModelCall):
  Promise<{ data: z.infer<T> } | ReviewFailure> {
  function fail(error: ReviewError) {
    call.error = error;
    return failure(error);
  }

  let payload: OpenAI.ChatCompletion;
  try {
    payload = await client.chat.completions.create({
      model, messages, response_format: { type: 'json_object' }, max_tokens: outputLimit
    }, { signal });
  } catch (error) {
    if (error instanceof OpenAI.APIUserAbortError || signal.aborted) {
      call.cancelled = true;
      return failure('ai_call_failed');
    }
    const failed = fail(chatErrorCode(error));
    if (error instanceof OpenAI.APIError && error.status === 429) {
      return { ...failed, retryAfterSeconds: retryAfterSeconds(error.headers?.get('retry-after')) };
    }
    return failed;
  }
  call.usage = payload?.usage;
  const choices = (payload as { choices?: unknown } | null)?.choices;
  if (Array.isArray(choices) && choices[0]?.finish_reason === 'length') return fail('ai_output_truncated');
  const content = Array.isArray(choices) ? choices[0]?.message?.content : undefined;
  if (typeof content !== 'string' || !content.trim()) return fail('ai_call_failed');
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return fail('ai_invalid_json');
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? { data: parsed.data } : fail('ai_invalid_response');
}

const tagResult = z.object({ tags: z.unknown().transform(modelTags).pipe(z.array(z.string())) });

type Tagger = Unavailable | {
  model: string;
  tag(context: Record<string, unknown>, signal: AbortSignal, trackUsage?: TrackUsage):
    Promise<{ tags: string[] } | ReviewFailure>;
};

export async function loadTagger(db: Database, tenantId: string, purpose: 'tagging' | 'task' = 'tagging'): Promise<Tagger> {
  const settings = await builtinProfile(db, tenantId, 'curator');
  if (!settings) return { unavailable: 'ai_not_configured' };
  let prompt: string;
  try {
    prompt = await readFile(new URL('../../prompts/tag.md', import.meta.url), 'utf8');
    if (!prompt.trim()) return { unavailable: 'ai_prompt_unavailable' } as const;
  } catch {
    return { unavailable: 'ai_prompt_unavailable' } as const;
  }
  const chat = chatModel(settings);
  const { model } = chat;
  const { B } = budget(settings.context_window, settings.max_output_tokens);
  const failure = (error: ReviewError): ReviewFailure => ({ error, model });
  return {
    model,
    async tag(context: Record<string, unknown>, signal: AbortSignal, trackUsage?: TrackUsage) {
      const messages: ChatMessage[] = [
        { role: 'system', content: prompt }, { role: 'user', content: JSON.stringify({ ...context, stage: 'tag' }) }
      ];
      try {
        checkRequest({ messages }, B);
      } catch (error) {
        if (!(error instanceof ContextBudgetError)) throw error;
        return failure(error.code);
      }
      return withModelUsage(purpose, model, settings, trackUsage, async call => {
        const result = await callModel(chat, settings.max_output_tokens, messages, tagResult, signal, failure, call);
        return 'error' in result ? result : result.data;
      });
    }
  };
}

const taskReason = verdictInput.shape.reason;
const taskTitle = z.string().trim().min(1).max(512).refine(value => value.isWellFormed() && !value.includes('\u0000'));
export const filePath = z.string().min(1).max(255).refine(path =>
  path.trim().length > 0 && !path.includes('..') && path.isWellFormed() && !path.includes('\u0000'));
export const sectionPaths = z.array(filePath).min(1);
export const shortBodyLimit = 8_000;
const shortBody = z.string().refine(body => body.trim().length > 0 && Array.from(body).length <= shortBodyLimit
  && body.isWellFormed() && !body.includes('\u0000')).describe('Complete Markdown body, up to 8,000 characters');
function bodyVariants<T extends z.ZodRawShape>(fields: T) {
  return [z.strictObject({ ...fields, sections: sectionPaths }), z.strictObject({ ...fields, body: shortBody })] as const;
}

const submittedTags = z.array(z.string()).transform(modelTags);
const revisionTitle = z.string().trim().min(1)
  .refine(value => Array.from(value).length <= 40 && value.isWellFormed() && !/[\r\n\u0000]/.test(value));
export const revisionToolSpec = endTool('submit_revision', z.union(bodyVariants({
  title: revisionTitle.optional(), kind: proposedKind.optional(), target_space: spaceInput.optional(), tags: submittedTags
})));
export const mergeToolSpec = endTool('submit_merge', z.union(bodyVariants({
  title: taskTitle.optional(), tags: submittedTags
})));

const contentFields = {
  tags: submittedTags.pipe(z.array(z.string()).min(1)),
  reason: taskReason
};
const noTaskChange = z.strictObject({ no_change: z.literal(true), reason: taskReason });
const retirePage = z.strictObject({ retire: z.literal(true), reason: taskReason });

function curatorResult<T extends z.ZodType>(title: T) {
  return z.union([noTaskChange, ...bodyVariants({ ...contentFields, title })]);
}

export const curatorTools = {
  consolidate: endTool('submit_consolidation', curatorResult(taskTitle)),
  correct: endTool('submit_correction', z.union([retirePage, curatorResult(taskTitle.optional())]))
};

export async function loadCurator(kind: CuratorStage, profile: BuiltinProfile):
  Promise<Unavailable | (BuiltinModel & { prompt: string })> {
  let prompt: string;
  try {
    if (profile.prompt?.trim()) {
      prompt = profile.prompt;
    } else {
      const [template, { shared }] = await Promise.all([
        readFile(new URL(`../../prompts/${kind}.md`, import.meta.url), 'utf8'), readIntake()
      ]);
      if (!template.trim()) return { unavailable: 'ai_prompt_unavailable' } as const;
      prompt = renderPrompt(template, shared);
    }
  } catch {
    return { unavailable: 'ai_prompt_unavailable' } as const;
  }
  return { ...builtinModel(profile, prompt), prompt };
}

// The worker checks counts, titles and references, and returns every problem to the model at once.
const oneLine = taskReason.transform(text => text.replace(/\s+/gu, ' '));
const number = z.number().int();
export const organizeTools = {
  split: endTool('submit_split', z.union([noTaskChange, z.strictObject({
    title: taskTitle, intro: oneLine, reason: taskReason,
    details: z.array(z.strictObject({ title: taskTitle, blocks: z.array(number) }))
  })])),
  group: endTool('submit_group', z.strictObject({
    same: z.array(z.array(number)),
    // Optional fields were often left out, and the model then repeated page numbers endlessly in its correction.
    overview: z.union([
      z.strictObject({ existing: number, pages: z.array(number) }),
      z.strictObject({ title: taskTitle, intro: oneLine, pages: z.array(number) })
    ]).nullable(),
    reason: taskReason
  }))
};
export const writeEntryTool = endTool('submit_entry', z.strictObject({ entry: oneLine }));
export const checkEntryTool = endTool('submit_check', z.strictObject({
  // Models sometimes write the word instead of the value.
  entry: oneLine.nullable().transform(entry => entry === 'null' ? null : entry), problem: z.string().nullish()
}));

// A tenant's curator prompt describes consolidation and correction, so it does not replace these.
export async function loadOrganizer(profile: BuiltinProfile):
  Promise<Unavailable | (BuiltinModel & { prompts: Record<'split' | 'group' | 'write' | 'check', string> })> {
  try {
    const [split, group, write, check] = await Promise.all(
      ['organize_split', 'organize_group', 'write_entry', 'check_entry'].map(name =>
        readFile(new URL(`../../prompts/${name}.md`, import.meta.url), 'utf8')));
    const prompts = { split, group, write, check };
    if (Object.values(prompts).every(prompt => prompt.trim())) {
      return { ...builtinModel(profile, Object.values(prompts).join('')), prompts };
    }
  } catch {
    // Reported below with an empty prompt.
  }
  return { unavailable: 'ai_prompt_unavailable' };
}

export type BuiltinModel = ReturnType<typeof builtinModel>;
