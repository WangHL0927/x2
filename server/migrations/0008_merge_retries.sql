-- Keep failed attempts linked for provenance. Only one follow-up may represent the current merge.
alter table draft
  add column merge_retries integer not null default 0 check (merge_retries >= 0),
  add column merge_retry_target_id uuid references page (id),
  add column merge_obsolete boolean not null default false
    check (not merge_obsolete or (generated_from_draft_id is not null and state = 'rejected')),
  drop constraint draft_generated_from_draft_id_key;

create unique index draft_current_followup on draft (generated_from_draft_id)
  where generated_from_draft_id is not null and not merge_obsolete;
