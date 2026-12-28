import { z } from 'zod';
import { listPagination, spaceInput } from '../shared/index.ts';

export const maxBoardHours = 30 * 24;
const key = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const space = spaceInput.optional();
const cleanText = (value: string) => value.replace(/\r\n|[\r\n\v\f\u0085\u2028\u2029]/gu, ' ')
  .replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '');
const sized = (max: number) => z.string().regex(/^[^\u0000\p{Cs}]*$/u)
  .refine(value => [...value].length <= max, { message: `Must contain at most ${max} characters` })
  .meta({ maxLength: max });
const fields = {
  space, key, create_only: z.boolean().optional(),
  name: sized(64).optional(),
  description: sized(500).optional(),
  text: z.string().overwrite(cleanText).min(1).regex(/^[^\p{Cs}]*$/u)
    .refine(value => [...value].length <= 200, { message: 'Must contain at most 200 characters' })
    .meta({ maxLength: 200, description: 'Single line after line breaks are replaced and control and zero-width characters removed.' }),
  type: z.enum(['text', 'number']).default('text'),
  data: z.strictObject({ value: z.number(), unit: sized(16).optional() }).optional(),
  ttl_hours: z.number().gt(0).max(maxBoardHours).optional(),
  expires_at: z.iso.datetime({ offset: true }).optional()
};
const validateSet = (value: { ttl_hours?: number; expires_at?: string; type: string; data?: unknown },
  ctx: z.RefinementCtx) => {
  if ((value.ttl_hours === undefined) === (value.expires_at === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['expires_at'], message: 'Provide exactly one of ttl_hours and expires_at' });
  }
  if ((value.type === 'number') !== (value.data !== undefined)) {
    ctx.addIssue({ code: 'custom', path: ['data'], message: 'Number cards require data and text cards omit it' });
  }
};

export const setInput = z.object(fields).superRefine(validateSet);
export const deleteInput = z.object({ space, key });
export const listInput = listPagination.extend({ space, status: z.enum(['active', 'ended']).default('active') });
export const boardListInput = z.object({ space });
export const boardInput = z.discriminatedUnion('op', [
  z.object({ op: z.literal('list'), ...boardListInput.shape }),
  z.object({ op: z.literal('set'), ...fields }).superRefine(validateSet).meta({
    allOf: [
      { oneOf: [{ required: ['ttl_hours'] }, { required: ['expires_at'] }] },
      { if: { required: ['type'], properties: { type: { const: 'number' } } },
        then: { required: ['data'] }, else: { not: { required: ['data'] } } }
    ]
  }),
  deleteInput.extend({ op: z.literal('delete') })
]);
export const deltaInput = z.object({
  host: z.enum(['claude', 'codex', 'cursor']),
  session_id: sized(256).min(1),
  ack: z.int().nonnegative().optional(),
  full: z.boolean().optional()
});
