-- overview_id is the only record of membership. overview_rev is the detail revision its overview line describes:
-- null means no line yet, and a detail released by hand keeps the revision it was released at.
alter table page
  add column overview_id uuid references page (id),
  add column overview_rev integer,
  add constraint page_overview_check check (overview_id <> id);
create index page_overview on page (overview_id) where overview_id is not null;

alter table task
  drop constraint task_kind_check,
  add constraint task_kind_check check (kind in ('consolidate', 'correct', 'refresh_tags', 'organize'));

alter table draft
  add column organize jsonb,
  drop constraint draft_check,
  drop constraint draft_op_check,
  add constraint draft_check check (op in ('create', 'organize') or (target_page_id is not null and base_rev is not null)),
  add constraint draft_check3 check (op <> 'organize' or (organize is not null and task_id is not null)),
  add constraint draft_op_check check (op in ('create', 'update', 'delete', 'consolidate', 'organize'));
