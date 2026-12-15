import { z } from 'zod';
import { access, type Context, requireUser, writableSpace } from '../access/index.ts';
import { ApiError, idInput, notFound, offset, pageReviewState, parse, rev, uuid } from '../shared/index.ts';

const confirmInput = idInput.extend({
  snapshot: z.object({
    rev, feedback_total: offset, correction_id: uuid.nullable(), correction_generation: offset.nullable()
  })
});

export async function confirmPageReview({ db, actor }: Context, raw: unknown) {
  requireUser(actor);
  const { id, snapshot } = parse(confirmInput, raw);
  return db.tx(async tx => {
    const rights = await access(tx, actor);
    // Serialize confirmations on this page; concurrent feedback stays independent of the confirmation.
    const { rows: [page] } = await tx.query<{ space_id: string }>(`
      select space_id from page where id = $1 and status = 'active'
        and space_id = any($2::uuid[]) for update`, [id, rights.read_space_ids]);
    if (!page) notFound();
    writableSpace(rights, page.space_id);
    const { rows: [review] } = await tx.query(`
      with current_review as materialized (
        select p.id, p.rev, review.* from page p cross join lateral (${pageReviewState}) review
        where p.id = $1 and review.snapshot = $2::jsonb
      ), saved as (
        insert into page_reviews (page_id, rev, feedback_total, correction_id, correction_generation, confirmed_by)
        select id, rev, feedback_total, correction_id, correction_generation, $3
        from current_review where needs_review
        on conflict (page_id) do update set rev = excluded.rev, feedback_total = excluded.feedback_total,
          correction_id = excluded.correction_id, correction_generation = excluded.correction_generation,
          confirmed_by = excluded.confirmed_by, confirmed_at = clock_timestamp()
        returning confirmed_by, confirmed_at
      )
      select false as needs_review, c.snapshot,
        coalesce(s.confirmed_by, c.confirmed_by) as confirmed_by,
        to_jsonb(coalesce(s.confirmed_at, c.confirmed_at)) as confirmed_at
      from current_review c left join saved s on true
      where s.confirmed_by is not null or exists (
        select 1 from page_reviews r where r.page_id = c.id and r.rev = c.rev
          and r.feedback_total = c.feedback_total and r.correction_id is not distinct from c.correction_id
          and r.correction_generation is not distinct from c.correction_generation
      )`, [id, snapshot, actor.name]);
    if (!review) throw new ApiError('review_stale', 'Review has changed. Reload the page.');
    return review;
  });
}
