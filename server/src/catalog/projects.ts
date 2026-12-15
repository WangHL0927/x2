import type { PoolClient } from 'pg';
import { z } from 'zod';
import { access } from '../access/index.ts';
import { requireUser } from '../access/index.ts';
import type { Database } from '../shared/index.ts';
import { ApiError, invalidField, notFound } from '../shared/index.ts';
import { idInput, nameInput, parse } from '../shared/index.ts';
import type { Context } from '../access/index.ts';

type Project = { id: string; name: string };
type Db = Database | PoolClient;
async function rows<T extends Record<string, unknown>>(db: Db, sql: string, params: unknown[]) {
  return 'one' in db ? db.query<T>(sql, params) : (await db.query<T>(sql, params)).rows;
}

export async function findProjectByName(db: Db, tenant: string, name: string) {
  const [project] = await rows<Project>(db, 'select id, name from project where tenant_id = $1 and name = $2', [tenant, name]);
  return project ?? null;
}

export async function projectByName(db: Db, tenant: string, name: string, field = 'project') {
  const project = await findProjectByName(db, tenant, name);
  if (!project) throw invalidField(field, 'Project does not exist', 'unknown_project');
  return project;
}

export async function listProjects({ db, actor }: Context) {
  requireUser(actor);
  const { tenant_id } = await access(db, actor);
  const items = await db.query<Project>('select id, name from project where tenant_id = $1 order by name', [tenant_id]);
  return { items };
}

const projectInput = z.object({ name: nameInput });
const renameInput = idInput.extend(projectInput.shape);
export async function saveProject({ db, actor }: Context, raw: unknown, rename = false) {
  requireUser(actor);
  const { tenant_id } = await access(db, actor);
  const input = parse(rename ? renameInput : projectInput, raw);
  const id = 'id' in input ? input.id as string : undefined;
  try {
    if (id) {
      return await db.one<Project>('update project set name = $3 where tenant_id = $1 and id = $2 returning id, name',
        [tenant_id, id, input.name]) ?? notFound();
    }
    return await db.one<Project>('insert into project (tenant_id, name) values ($1, $2) returning id, name',
      [tenant_id, input.name]);
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      throw new ApiError('project_exists', 'Project already exists');
    }
    throw error;
  }
}
