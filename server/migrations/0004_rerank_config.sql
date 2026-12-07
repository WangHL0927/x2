create table rerank_config (
  tenant_id uuid primary key references tenant (id) on delete cascade,
  provider_id uuid not null,
  model text not null,
  timeout_ms integer not null check (timeout_ms > 0),
  foreign key (tenant_id, provider_id) references model_provider (tenant_id, id)
);
