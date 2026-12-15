create table page_reviews (
  page_id uuid primary key references page(id) on delete cascade,
  rev int not null,
  feedback_total int not null,
  correction_id uuid,
  correction_generation int,
  confirmed_by text not null,
  confirmed_at timestamptz not null default now()
);

-- A correct task has one target. Both the queue and the health counters need the latest attempt.
create index task_latest_correction on task (space_id, (page_ids[1]), created_at desc, id desc)
  where kind = 'correct';
