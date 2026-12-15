import { z } from 'zod';
import { idInput, kind, nameInput, offset, pageNumber, rev, spaceInput, text, uuid } from '../shared/index.ts';

export const queryInput = z.object({
  q: z.string().max(512).refine(value => value.isWellFormed() && !value.includes('\0')).default(''),
  project: nameInput.optional().describe('Known project name. Prefer its pages and keep rules specific to other projects in hits instead of pinned. Omit when unsure.'),
  spaces: z.array(spaceInput).max(100).optional(),
  kind: kind.optional(),
  rows: z.number().int().min(1).max(50).default(5)
});

export const memoryQueryInput = queryInput.extend({
  page: pageNumber,
  sort: z.literal('updated').optional(),
  has_negative_feedback: z.boolean().optional(),
  needs_review: z.boolean().optional(),
  cold: z.boolean().optional(),
  untagged: z.boolean().optional(),
  project_only: z.boolean().optional()
}).refine(input => !input.project_only || input.project, { path: ['project'], message: 'Specify a project to filter by it' });

export const relatedInput = idInput.extend({ include_reason: z.boolean().optional() });

export const readInput = idInput.extend({ offset: offset.default(0), rev: rev.optional() });

export const feedbackRequestIdPattern = '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';

export const feedbackItemInput = z.object({
  page_id: uuid,
  rev,
  type: z.enum(['helpful', 'irrelevant', 'wrong', 'stale', 'conflict', 'superseded']),
  note: z.string().max(4096).regex(/^[^\u0000]*$/u).optional(),
  request_id: z.string().length(36).regex(new RegExp(feedbackRequestIdPattern, 'u')).optional()
});

export const feedbackInput = z.object({
  session_id: text(256).trim().min(1).optional().describe('Host session ID shared by all items'),
  items: z.array(feedbackItemInput).min(1).max(50)
    .describe('Batch of page revisions. Include request_id for relevance. A note is optional for quality feedback.')
});
export const feedbackBatchInput = feedbackInput.extend({ items: z.array(z.unknown()).min(1).max(50) });
