import { z } from 'zod';
import { listRows, parse, text, uuid } from '../shared/index.ts';

const statusSection = z.enum(['drafts', 'health', 'retrieval', 'workers', 'usage', 'storage']);
const statusInput = z.object({
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  sections: z.array(statusSection).default(statusSection.options)
});
export type StatusInput = z.infer<typeof statusInput>;

export const logListInput = z.object({
  stream: z.enum(['access', 'audit', 'job']),
  type: text(255).optional(),
  worker: text(255).optional(),
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  limit: listRows,
  cursor: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/).optional()
}).refine(input => input.worker === undefined || (input.stream === 'job' && input.type === 'job_finished'),
  { path: ['worker'], message: 'Worker requires job_finished logs' });

export function parseStatusInput(raw: unknown): StatusInput {
  return parse(statusInput, raw);
}
