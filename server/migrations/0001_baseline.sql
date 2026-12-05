-- X2 的初始结构；之后的结构变更用新增迁移。

create extension if not exists timescaledb with schema public;
create extension if not exists vector with schema public;

-- Tenants, users, spaces

create table tenant (
  id uuid not null default gen_random_uuid(),
  name text not null,
  automation_user_id uuid,
  constraint tenant_pkey primary key (id),
  constraint tenant_name_key unique (name),
  constraint tenant_name_check check (name <> '' and name = lower(name))
);

create table app_user (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null,
  username text not null,
  password_hash text,
  constraint app_user_pkey primary key (id),
  constraint app_user_tenant_id_id_key unique (tenant_id, id),
  constraint app_user_tenant_id_username_key unique (tenant_id, username)
);

create table session (
  token_hash bytea not null,
  user_id uuid not null,
  expires_at timestamptz not null,
  constraint session_pkey primary key (token_hash)
);
create index session_user_id_idx on session (user_id);

create table space (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null,
  kind text not null,
  name text not null,
  constraint space_pkey primary key (id),
  constraint space_tenant_id_id_key unique (tenant_id, id),
  constraint space_tenant_id_kind_name_key unique (tenant_id, kind, name),
  constraint space_check check ((kind = 'global') = (name = '')),
  constraint space_kind_check check (kind in ('global', 'team', 'user', 'agent')),
  constraint space_name_check check (name = lower(name))
);

create table api_key (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null,
  principal_type text not null,
  principal_id uuid not null,
  name text not null,
  key_hash bytea not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  constraint api_key_pkey primary key (id),
  constraint api_key_key_hash_key unique (key_hash),
  constraint api_key_tenant_id_principal_type_principal_id_name_key unique (tenant_id, principal_type, principal_id, name),
  constraint api_key_principal_type_check check (principal_type in ('user', 'agent'))
);
create index api_key_principal on api_key (tenant_id, principal_type, principal_id);

create table space_grant (
  space_id uuid not null,
  principal_type text not null,
  principal_id uuid not null,
  access text not null,
  constraint space_grant_pkey primary key (space_id, principal_type, principal_id),
  constraint space_grant_access_check check (access in ('read', 'write')),
  constraint space_grant_principal_type_check check (principal_type in ('user', 'agent'))
);
create index space_grant_principal on space_grant (principal_type, principal_id);

create table project (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null,
  name text not null,
  is_default boolean not null default false,
  constraint project_pkey primary key (id),
  constraint project_tenant_id_id_key unique (tenant_id, id),
  constraint project_tenant_id_name_key unique (tenant_id, name),
  constraint project_name_check check (name <> '' and name = lower(name))
);
create unique index project_default_per_tenant on project (tenant_id) where is_default;

-- Agents and model configuration

create table agent (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null,
  name text not null,
  manager_user_id uuid,
  default_space_id uuid,
  disabled_at timestamptz,
  builtin boolean not null default false,
  constraint agent_pkey primary key (id),
  constraint agent_tenant_id_id_key unique (tenant_id, id),
  constraint agent_tenant_id_name_builtin_key unique (tenant_id, name, builtin),
  constraint agent_manager_required check (builtin or manager_user_id is not null),
  constraint agent_name_check check (name <> '' and name = lower(name))
);
create index agent_manager on agent (tenant_id, manager_user_id);

create table model_provider (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null references tenant (id) on delete cascade,
  name text not null,
  base_url text not null,
  api_key_ciphertext text not null,
  api_key_hint text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (id),
  unique (tenant_id, id),
  unique (tenant_id, name)
);

create table agent_profile (
  agent_id uuid primary key,
  prompt text,
  rev integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid references app_user (id),
  tenant_id uuid not null,
  provider_id uuid,
  model text,
  timeout_ms integer check (timeout_ms > 0),
  context_window integer not null default 131072 check (context_window > 0),
  max_output_tokens integer not null default 4096 check (max_output_tokens > 0),
  max_requests integer not null default 64 check (max_requests > 0),
  constraint agent_profile_agent_fkey foreign key (tenant_id, agent_id) references agent (tenant_id, id) on delete cascade,
  constraint agent_profile_provider_fkey foreign key (tenant_id, provider_id) references model_provider (tenant_id, id),
  constraint agent_profile_model_complete check (num_nonnulls(provider_id, model, timeout_ms) in (0, 3))
);

create function bump_agent_profile_rev() returns trigger language plpgsql as $$
begin
  if (new.provider_id, new.model, new.timeout_ms, new.prompt,
      new.context_window, new.max_output_tokens, new.max_requests)
    is distinct from (old.provider_id, old.model, old.timeout_ms, old.prompt,
      old.context_window, old.max_output_tokens, old.max_requests) then
    new.rev := old.rev + 1;
    new.updated_at := now();
  end if;
  return new;
end;
$$;
create trigger agent_profile_revision before update of provider_id, model, timeout_ms, prompt,
  context_window, max_output_tokens, max_requests on agent_profile
  for each row execute function bump_agent_profile_rev();

create table embedding_config (
  tenant_id uuid primary key references tenant (id) on delete cascade,
  provider_id uuid not null,
  model text not null,
  timeout_ms integer not null check (timeout_ms > 0),
  foreign key (tenant_id, provider_id) references model_provider (tenant_id, id)
);

-- Pages

create table page (
  id uuid not null default gen_random_uuid(),
  space_id uuid not null,
  kind text not null,
  status text not null default 'active',
  title text not null,
  body text not null,
  rev integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  draft_id uuid,
  tags text[] not null default '{}',
  tags_locked boolean not null default false,
  title_key text not null default '',
  embedding_rev integer,
  embedding_model text,
  index_attempts integer not null default 0,
  index_error_rev integer,
  index_error_model text,
  superseded_by uuid,
  constraint page_pkey primary key (id),
  constraint page_check check (superseded_by is null or status = 'archived'),
  constraint page_kind_check check (kind in ('rule', 'knowledge', 'fragment')),
  constraint page_status_check check (status in ('active', 'archived', 'deleted')),
  constraint page_tags_check check (cardinality(tags) <= 5)
);
create index page_space_status on page (space_id, status);

create table page_chunk (
  page_id uuid not null,
  ordinal integer not null,
  heading_path text not null default '',
  text text not null,
  embedding public.vector(1024) not null,
  constraint page_chunk_pkey primary key (page_id, ordinal)
);

create table page_project (
  page_id uuid not null,
  project_id uuid not null,
  constraint page_project_pkey primary key (page_id, project_id)
);

-- Feedback, drafts, tasks

create function feedback_dedup_key(principal uuid, session_key text, rev integer, type text, request_id text) returns text
  language sql immutable parallel safe
  return case when request_id is not null and type in ('helpful', 'irrelevant') then 'result:' || request_id
    else 'session:' || principal || ':' || session_key || ':' || rev || ':' || type end;

create table feedback (
  id uuid not null default gen_random_uuid(),
  page_id uuid not null,
  rev integer not null,
  type text not null,
  key_id uuid,
  note text,
  created_at timestamptz not null default now(),
  session_key text not null,
  request_id text,
  principal_type text not null check (principal_type in ('user', 'agent')),
  principal_id uuid not null,
  channel text check (channel in ('console', 'api', 'mcp', 'assistant', 'review', 'curate')),
  dedup_key text not null generated always as
    (feedback_dedup_key(coalesce(key_id, principal_id), session_key, rev, type, request_id)) stored,
  constraint feedback_pkey primary key (id),
  constraint feedback_page_id_dedup_key_key unique (page_id, dedup_key),
  constraint feedback_session_key_check check (session_key <> ''),
  constraint feedback_type_check check (type in ('helpful', 'irrelevant', 'wrong', 'stale', 'conflict', 'superseded'))
);
create index feedback_page_created_at on feedback (page_id, created_at);

create table draft (
  id uuid not null default gen_random_uuid(),
  op text not null,
  target_page_id uuid,
  base_rev integer,
  proposed jsonb not null default '{}',
  space_id uuid not null,
  projects uuid[],
  explicit boolean not null default false,
  source_type text not null,
  evidence jsonb not null default '[]',
  key_id uuid,
  idempotency_key text,
  state text not null default 'pending',
  decision jsonb,
  review_attempts integer not null default 0,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  generated_from_draft_id uuid,
  review_retry_at timestamptz,
  review_error text,
  task_id uuid,
  absorbed jsonb,
  review_judgment_failures integer not null default 0 check (review_judgment_failures between 0 and 3),
  principal_type text not null check (principal_type in ('user', 'agent')),
  principal_id uuid not null,
  channel text check (channel in ('console', 'api', 'mcp', 'assistant', 'review', 'curate')),
  content_digest text,
  constraint draft_pkey primary key (id),
  constraint draft_generated_from_draft_id_key unique (generated_from_draft_id),
  constraint draft_principal_type_principal_id_idempotency_key_key unique (principal_type, principal_id, idempotency_key),
  constraint draft_check check (op = 'create' or (target_page_id is not null and base_rev is not null)),
  constraint draft_check2 check (op <> 'consolidate' or (absorbed is not null and task_id is not null)),
  constraint draft_op_check check (op in ('create', 'update', 'delete', 'consolidate')),
  constraint draft_review_attempts_check check (review_attempts >= 0),
  constraint draft_source_type_check check (source_type in ('user_quote', 'tool_verified', 'agent_inference')),
  constraint draft_state_check check (state in ('pending', 'queued_human', 'approved', 'merged', 'rejected'))
);
create index draft_decided_at on draft (decided_at desc nulls last, id) where decided_at is not null;
create index draft_review_pending on draft (created_at, id) where state = 'pending';
create index draft_space_created_at on draft (space_id, created_at);
create index draft_space_state on draft (space_id, state, created_at);
create index draft_state on draft (state, created_at);
create index draft_task_created on draft (task_id, created_at desc, id desc) where task_id is not null;

create table task (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null,
  kind text not null,
  space_id uuid not null,
  page_ids uuid[] not null,
  page_revs integer[] not null,
  input jsonb not null default '{}',
  principal_id uuid not null,
  state text not null default 'queued',
  dedup_key text not null,
  attempts integer not null default 0,
  generation integer not null default 0,
  run_after timestamptz not null default now(),
  lease_until timestamptz,
  result jsonb,
  cooldown_until timestamptz,
  created_at timestamptz not null default now(),
  constraint task_pkey primary key (id),
  constraint task_kind_check check (kind in ('consolidate', 'correct', 'refresh_tags')),
  constraint task_page_ids_check check (cardinality(page_ids) between 1 and 30),
  constraint task_state_check check (state in ('queued', 'running', 'done', 'failed', 'dismissed'))
);
create index task_pages on task using gin (page_ids) where state in ('queued', 'running');
create index task_ready on task (run_after, created_at) where state in ('queued', 'running');

create table consolidate_scan (
  tenant_id uuid not null,
  last_scan_day date,
  last_error text,
  constraint consolidate_scan_pkey primary key (tenant_id)
);

-- Conversations and agent runs

create table conversation (
  id uuid not null default gen_random_uuid(),
  tenant_id uuid not null,
  user_id uuid,
  title text not null,
  title_source text not null default 'auto',
  summary text,
  summary_seq integer not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  agent_id uuid,
  draft_id uuid unique references draft (id),
  task_id uuid unique references task (id),
  context_space_ids uuid[] not null default '{}',
  constraint conversation_pkey primary key (id),
  constraint conversation_title_check check (char_length(btrim(title)) between 1 and 100),
  constraint conversation_title_source_check check (title_source in ('auto', 'model', 'user')),
  constraint conversation_user_fkey foreign key (tenant_id, user_id) references app_user (tenant_id, id),
  constraint conversation_agent_fkey foreign key (tenant_id, agent_id) references agent (tenant_id, id),
  constraint conversation_owner_check check (
    (user_id is not null and num_nonnulls(agent_id, draft_id, task_id) = 0)
    or (user_id is null and agent_id is not null and num_nonnulls(draft_id, task_id) = 1)
  )
);
create index conversation_user_recent on conversation (tenant_id, user_id, updated_at desc, id)
  where archived_at is null;
create index conversation_agent_recent on conversation (tenant_id, agent_id, updated_at desc, id);

create table agent_run (
  id uuid not null default gen_random_uuid(),
  conversation_id uuid not null,
  model text not null,
  status text not null default 'running',
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  attempt integer,
  profile_rev integer,
  lease_until timestamptz,
  constraint agent_run_pkey primary key (id),
  constraint agent_run_status_check check (status in ('running', 'succeeded', 'failed', 'cancelled')),
  constraint agent_run_conversation_fkey foreign key (conversation_id) references conversation (id) on delete cascade
);
create unique index agent_run_one_running on agent_run (conversation_id) where status = 'running';
create index agent_run_conversation on agent_run (conversation_id, started_at);
create index agent_run_expiring on agent_run (lease_until) where status = 'running' and lease_until is not null;

create table conversation_message (
  id uuid not null default gen_random_uuid(),
  conversation_id uuid not null,
  run_id uuid not null,
  seq integer not null,
  role text not null,
  content text,
  tool_calls jsonb,
  tool_call_id text,
  created_at timestamptz not null default now(),
  constraint conversation_message_pkey primary key (id),
  constraint conversation_message_seq_key unique (conversation_id, seq),
  constraint conversation_message_role_check check (role in ('user', 'assistant', 'tool')),
  constraint conversation_message_shape_check check (
    (role = 'user' and content is not null and tool_calls is null and tool_call_id is null)
    or (role = 'assistant' and tool_call_id is null and (content is not null or tool_calls is not null))
    or (role = 'tool' and content is not null and tool_calls is null and tool_call_id is not null)),
  constraint conversation_message_conversation_fkey foreign key (conversation_id) references conversation (id) on delete cascade,
  constraint conversation_message_run_fkey foreign key (run_id) references agent_run (id) on delete cascade
);

create table agent_file (
  conversation_id uuid not null references conversation (id) on delete cascade,
  path text not null,
  content text not null check (char_length(content) <= 20000),
  primary key (conversation_id, path)
);

create table agent_result (
  run_id uuid not null references agent_run (id) on delete cascade,
  tool_call_id text not null,
  tool text not null,
  input jsonb not null,
  space_ids uuid[] not null default '{}',
  status text not null check (status in ('running', 'complete', 'incomplete', 'failed')),
  result jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (run_id, tool_call_id)
);

-- Logs and metrics (docs/decisions/09-infra-and-observability.md)

create table log_access (
  id bigint generated always as identity,
  time timestamptz not null default clock_timestamp(),
  tenant_id uuid not null,
  subject_id uuid,
  fields jsonb not null default '{}',
  request_id text,
  key_id uuid,
  tool text,
  query text,
  hit_count integer,
  degraded boolean,
  principal_type text check (principal_type in ('user', 'agent')),
  principal_id uuid,
  channel text check (channel in ('console', 'api', 'mcp', 'assistant', 'review', 'curate'))
);
create table log_audit (
  id bigint generated always as identity,
  time timestamptz not null default clock_timestamp(),
  tenant_id uuid not null,
  type text not null,
  subject_id uuid,
  fields jsonb not null default '{}',
  space_id uuid,
  principal_type text check (principal_type in ('user', 'agent')),
  principal_id uuid,
  channel text check (channel in ('console', 'api', 'mcp', 'assistant', 'review', 'curate'))
);
create table log_job (
  id bigint generated always as identity,
  time timestamptz not null default clock_timestamp(),
  tenant_id uuid not null,
  type text not null,
  subject_id uuid,
  fields jsonb not null default '{}',
  name text,
  tool_call_id text
);
select public.create_hypertable('log_access', public.by_range('time', interval '7 days'));
select public.create_hypertable('log_audit', public.by_range('time', interval '7 days'));
select public.create_hypertable('log_job', public.by_range('time', interval '7 days'));
create index log_access_request_id on log_access (request_id) where request_id is not null;
create index log_access_tenant_tool_time on log_access (tenant_id, tool, time desc);
create index log_audit_space_time on log_audit (space_id, time desc);
create index log_audit_tenant_type_time on log_audit (tenant_id, type, time desc);
create index log_job_tenant_type_time on log_job (tenant_id, type, time desc);

create table metric_biz (
  time timestamptz not null,
  name text not null,
  labels jsonb not null default '{}',
  value double precision not null,
  constraint metric_biz_pkey primary key (name, labels, time)
);
create table metric_page (
  time timestamptz not null,
  name text not null,
  labels jsonb not null default '{}',
  value double precision not null,
  constraint metric_page_pkey primary key (name, labels, time)
);
select public.create_hypertable('metric_biz', public.by_range('time', interval '30 days'));
select public.create_hypertable('metric_page', public.by_range('time', interval '30 days'));

-- Foreign keys, added after all tables because page and draft refer to each other

alter table app_user add constraint app_user_tenant_id_fkey foreign key (tenant_id) references tenant (id);
alter table tenant add constraint tenant_id_automation_user_id_fkey
  foreign key (id, automation_user_id) references app_user (tenant_id, id);
alter table session add constraint session_user_id_fkey foreign key (user_id) references app_user (id) on delete cascade;
alter table space add constraint space_tenant_id_fkey foreign key (tenant_id) references tenant (id);
alter table agent add constraint agent_tenant_id_fkey foreign key (tenant_id) references tenant (id);
alter table agent add constraint agent_tenant_id_default_space_id_fkey
  foreign key (tenant_id, default_space_id) references space (tenant_id, id);
alter table agent add constraint agent_tenant_id_manager_user_id_fkey
  foreign key (tenant_id, manager_user_id) references app_user (tenant_id, id);
alter table api_key add constraint api_key_tenant_id_fkey foreign key (tenant_id) references tenant (id);
alter table space_grant add constraint space_grant_space_id_fkey foreign key (space_id) references space (id) on delete cascade;
alter table project add constraint project_tenant_id_fkey foreign key (tenant_id) references tenant (id);
alter table page add constraint page_space_id_fkey foreign key (space_id) references space (id);
alter table page add constraint page_draft_id_fkey foreign key (draft_id) references draft (id);
alter table page add constraint page_superseded_by_fkey foreign key (superseded_by) references page (id);
alter table page_chunk add constraint page_chunk_page_id_fkey foreign key (page_id) references page (id) on delete cascade;
alter table page_project add constraint page_project_page_id_fkey foreign key (page_id) references page (id) on delete cascade;
alter table page_project add constraint page_project_project_id_fkey
  foreign key (project_id) references project (id) on delete cascade;
alter table feedback add constraint feedback_page_id_fkey foreign key (page_id) references page (id);
alter table feedback add constraint feedback_key_id_fkey foreign key (key_id) references api_key (id);
alter table draft add constraint draft_space_id_fkey foreign key (space_id) references space (id);
alter table draft add constraint draft_target_page_id_fkey foreign key (target_page_id) references page (id);
alter table draft add constraint draft_key_id_fkey foreign key (key_id) references api_key (id);
alter table draft add constraint draft_generated_from_draft_id_fkey foreign key (generated_from_draft_id) references draft (id);
alter table draft add constraint draft_task_id_fkey foreign key (task_id) references task (id);
alter table task add constraint task_tenant_id_fkey foreign key (tenant_id) references tenant (id);
alter table task add constraint task_space_id_fkey foreign key (space_id) references space (id);
alter table consolidate_scan add constraint consolidate_scan_tenant_id_fkey foreign key (tenant_id) references tenant (id);

-- Tenant provisioning and initial data

create function create_global_space() returns trigger language plpgsql as $$
begin
  insert into space (tenant_id, kind, name) values (new.id, 'global', '');
  insert into project (tenant_id, name, is_default) values (new.id, 'default', true);
  return new;
end
$$;
create trigger tenant_global_space after insert on tenant for each row execute function create_global_space();

create function provision_builtin_agents(tenant uuid) returns void language sql as $$
  with builtins as (
    insert into agent (tenant_id, name, builtin)
    select tenant, name, true from (values ('reviewer'), ('curator'), ('assistant')) as names(name)
    returning id, tenant_id, name
  )
  insert into agent_profile (agent_id, tenant_id, max_requests)
  select id, tenant_id, case name when 'curator' then 96 when 'assistant' then 16 else 64 end
  from builtins;
$$;

create function provision_tenant_builtin_agents() returns trigger language plpgsql as $$
begin
  perform provision_builtin_agents(new.id);
  return new;
end;
$$;
create trigger tenant_provision_builtin_agents after insert on tenant
  for each row execute function provision_tenant_builtin_agents();

insert into tenant (name) values ('default');

-- Preserve the initial profile revisions of the default tenant.
update agent_profile p set rev = 2
from agent a join tenant t on t.id = a.tenant_id
where p.agent_id = a.id and t.name = 'default' and a.builtin and a.name in ('assistant', 'curator');
