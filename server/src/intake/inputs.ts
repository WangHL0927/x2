import { z } from 'zod';
import {
  ApiError, fieldErrors, filterValues, idInput, kind, listPagination, invalidField, nameInput, normalizeTags, proposedKind, rev, spaceInput, text, uuid
} from '../shared/index.ts';

const deleteReasonLimit = 512;
export const draftState = z.enum(['pending', 'queued_human', 'approved', 'merged', 'rejected']);

export const draftListInput = listPagination.extend({
  sort: z.enum(['created_at', 'decided_at']).default('created_at'),
  filters: z.object({
    state: z.union([draftState, z.array(draftState).min(1).max(draftState.options.length)]).optional(),
    attention: z.boolean().optional(),
    kind: filterValues(kind).optional(),
    q: text(512).trim().min(1).optional(),
    submitter: z.array(z.templateLiteral([z.enum(['agent:', 'user:']), uuid]).transform(value => value.toLowerCase()))
      .min(1).max(100).optional(),
    project: filterValues(uuid).optional()
  }).optional()
});

export const proposedInput = z.object({
  kind: proposedKind.optional(),
  title: text(512).optional(),
  body: z.string().max(100000).regex(/^[^\u0000]*$/u).optional(),
  tags: z.unknown().optional().describe('Suggested tags. Create requires 1–5 tags.')
});

export const submitInput = z.object({
  op: z.enum(['create', 'update', 'delete']).describe(
    'Create requires proposed.kind, proposed.title, proposed.body and proposed.tags. Update requires target_page_id, base_rev and at least one of proposed.kind, proposed.title or proposed.body. Delete requires target_page_id and base_rev, allows reason, and must omit proposed.'),
  space: spaceInput.optional().describe('Create defaults to your default space. Update and delete default to the target page\'s space.'),
  projects: z.array(nameInput).max(100).optional().describe('Project names, unique within the tenant and lowercase.'),
  source_type: z.enum(['user_quote', 'tool_verified', 'agent_inference']).default('agent_inference'),
  explicit: z.boolean().default(false).describe(
    'Set true only when the user explicitly requests the write. Include their verbatim words as an evidence snippet.'),
  proposed: proposedInput.optional().describe('Create requires kind, title, body and tags. Update requires at least one of kind, title or body and may include tags. Omit for delete.'),
  reason: z.string().min(1).regex(/^[^\u0000]*$/u)
    .refine(value => value.isWellFormed() && Array.from(value).length <= deleteReasonLimit)
    .optional().describe('Optional reason for delete only, up to 512 characters'),
  target_page_id: uuid.optional().describe('Required for update and delete'),
  base_rev: rev.optional().describe('Required for update and delete'),
  evidence: z.array(z.object({
    locator: text(2048),
    snippet: z.string().max(2048).regex(/^[^\u0000]*$/u).optional(),
    observed_at: z.union([z.iso.date(), z.iso.datetime({ offset: true, local: true })]).optional()
  })).max(50).optional(),
  idempotency_key: text(256).optional()
});

const reviewInput = z.object({ reason: text(4096) });
export const draftReviewInput = idInput.extend(reviewInput.shape);
export const draftRequeueInput = z.object({ ids: z.array(uuid.transform(id => id.toLowerCase())).min(1).max(100) });

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

const directSubmitInput = submitInput.extend({ decide: z.literal('approve').optional(), expected_user_id: uuid.optional() });

export function parseSubmit(raw: unknown, canDecide: boolean) {
  const input = object(raw);
  if ('decide' in input && !canDecide) {
    throw new ApiError('invalid_input', 'Only console sessions can decide a draft on submit',
      [{ field: 'decide', reason: 'unsupported' }]);
  }
  if (input.op === 'delete' && 'proposed' in input) {
    throw new ApiError('invalid_input', 'Invalid input', [{ field: 'proposed', reason: 'unsupported' }]);
  }
  const required = ['op'];
  if (input.op === 'create' || input.op === 'update') required.push('proposed');
  if (input.decide === 'approve') required.push('reason');
  if (['update', 'delete'].includes(String(input.op))) required.push('target_page_id', 'base_rev');
  const missing = required.filter(key => input[key] === undefined);
  if (input.op === 'create' && input.proposed !== undefined) {
    const proposed = object(input.proposed);
    missing.push(...['kind', 'title', 'body', 'tags'].filter(key => proposed[key] === undefined).map(key => 'proposed.' + key));
  }

  const result = directSubmitInput.safeParse(raw, { reportInput: true });
  const issues = result.success ? [] : fieldErrors(result.error).filter(issue => !missing.includes(issue.field));
  if (missing.length) {
    throw new ApiError('invalid_input', 'Required fields are missing',
      [...missing.map(field => ({ field, reason: 'required' as const })), ...issues]);
  }
  if (!result.success) throw new ApiError('invalid_input', 'Invalid input', issues);
  const data = result.data;
  if (data.op !== 'delete' && !data.decide && data.reason !== undefined) {
    throw new ApiError('invalid_input', 'Invalid input', [{ field: 'reason', reason: 'unsupported' }]);
  }
  if (data.op === 'update' && !Object.keys(data.proposed ?? {}).length) {
    throw new ApiError('invalid_input', 'Invalid input',
      [{ field: 'proposed', reason: 'empty_patch', message: 'Provide a page field to change' }]);
  }
  const { tags, ...content } = data.proposed ?? {};
  if (data.op === 'update' && tags !== undefined && !Object.keys(content).length) {
    throw tagsServerManaged();
  }
  return {
    ...data,
    target_page_id: data.op === 'create' ? undefined : data.target_page_id?.toLowerCase(),
    base_rev: data.op === 'create' ? undefined : data.base_rev,
    projects: data.projects === undefined ? undefined : [...new Set(data.projects)].sort(),
    proposed: { ...content, ...(tags !== undefined && { tags: normalizeTags(tags, false) }) }
  };
}

export function tagsServerManaged() {
  return invalidField('proposed.tags', '标签由服务端维护', 'tags_server_managed');
}
