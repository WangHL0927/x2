alter table tenant add column board_version bigint not null default 0;

create table board_card (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenant (id),
  space_id uuid not null,
  key text not null check (key ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  name text check (char_length(name) <= 64),
  description text check (char_length(description) <= 500),
  type text not null default 'text' check (type in ('text', 'number')),
  text text not null check (char_length(text) between 1 and 200 and text !~ '[[:cntrl:]]'),
  data jsonb,
  status text not null check (status in ('active', 'deleted')),
  expires_at timestamptz not null,
  version bigint not null,
  created_by_type text not null check (created_by_type in ('user', 'agent')),
  created_by_id uuid not null,
  created_key_id uuid references api_key (id),
  updated_by_type text not null check (updated_by_type in ('user', 'agent')),
  updated_by_id uuid not null,
  updated_key_id uuid references api_key (id),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  ended_at timestamptz,
  foreign key (tenant_id, space_id) references space (tenant_id, id),
  check ((status = 'deleted') = (ended_at is not null)),
  check (
    (type = 'text' and data is null)
    or (type = 'number' and data is not null and jsonb_typeof(data) = 'object'
      and data ? 'value' and jsonb_typeof(data->'value') = 'number'
      and data - 'value' - 'unit' = '{}'::jsonb
      and (not (data ? 'unit') or (jsonb_typeof(data->'unit') = 'string'
        and char_length(data->>'unit') <= 16)))
  )
);
create unique index board_card_active_key on board_card (space_id, key) where status = 'active';

create table board_cursor (
  key_id uuid not null references api_key (id) on delete cascade,
  host text not null check (host in ('claude', 'codex')),
  session_id text not null check (char_length(session_id) between 1 and 256),
  tenant_id uuid not null references tenant (id),
  acked_version bigint not null,
  spaces_digest text not null,
  needs_full boolean not null default false,
  updated_at timestamptz not null,
  primary key (key_id, host, session_id)
);
