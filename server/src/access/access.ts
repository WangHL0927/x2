import type { PoolClient } from 'pg';
import type { Database } from '../shared/index.ts';
import { ApiError, notFound } from '../shared/index.ts';

export type Principal = { id: string; tenant_id: string; principal_type: 'user' | 'agent' };
type Space = { id: string; space: string; kind: 'user' | 'agent' | 'global' | 'team'; access: 'read' | 'write' };
export type Access = {
  tenant_id: string;
  read_space_ids: string[];
  write_space_ids: string[];
  default_space_id: string | null;
  spaces: Space[];
};

export const spaceName = "case s.kind when 'global' then 'global' else s.kind || ':' || s.name end";

// Keep tenant and space authorization here. Add team membership and the RLS integration here.
export const spaceAccessSql = `
    with principal as (
      select id, tenant_id, username as name, null::uuid as configured
      from app_user where $3 = 'user' and id = $1 and tenant_id = $2
      union all
      select id, tenant_id, name, default_space_id
      from agent where $3 = 'agent' and id = $1 and tenant_id = $2 and disabled_at is null and not builtin
    )
    select s.id, ${spaceName} as space, s.kind,
      s.kind = $3 and s.name = p.name as own, p.configured,
      case when inherent.allowed or g.access = 'write' then 'write' else 'read' end as access
    from principal p join space s on s.tenant_id = p.tenant_id
    left join space_grant g on g.space_id = s.id and g.principal_type = $3 and g.principal_id = p.id
    cross join lateral (
      select s.kind = 'global' or (s.kind = $3 and s.name = p.name)
        or ($3 = 'user' and s.kind = 'agent' and exists (
          select 1 from agent managed where managed.tenant_id = p.tenant_id
            and not managed.builtin and managed.name = s.name and managed.manager_user_id = p.id
        )) as allowed
    ) inherent
    where inherent.allowed or g.access is not null
    order by space`;

export async function access(db: Database | PoolClient, principal: Principal): Promise<Access> {
  const params = [principal.id, principal.tenant_id, principal.principal_type];
  type Row = Space & { own: boolean; configured: string | null };
  const rows = 'one' in db ? await db.query<Row>(spaceAccessSql, params) : (await db.query<Row>(spaceAccessSql, params)).rows;
  const own = rows.find(row => row.own);
  return {
    tenant_id: principal.tenant_id,
    read_space_ids: rows.map(row => row.id),
    write_space_ids: rows.filter(row => row.access === 'write').map(row => row.id),
    default_space_id: own?.configured ?? own?.id ?? null,
    spaces: rows.map(({ own, configured, ...space }) => space)
  };
}

export function writableSpace(rights: Access, id: string | null): string {
  if (!id || !rights.read_space_ids.includes(id)) return notFound();
  if (!rights.write_space_ids.includes(id)) {
    throw new ApiError('space_read_only', 'Space is read only');
  }
  return id;
}
