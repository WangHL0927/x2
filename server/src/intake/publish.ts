import type { PoolClient } from 'pg';
import { textKey } from '../shared/index.ts';
import type { Kind } from '../shared/index.ts';
import type { Content, Page } from '../memory/index.ts';

export type PageState = Pick<Page, 'id' | 'rev' | 'status'>;

const fragmentLength = 300;

export function publishedKind(kind: Kind, rev: number, body: string): Kind {
  if (kind === 'rule') return 'rule';
  return rev === 1 && Array.from(body).length < fragmentLength ? 'fragment' : 'knowledge';
}

export async function createPublishedPage(client: PoolClient, spaceId: string, content: Content, draftId: string) {
  const { rows: [page] } = await client.query<PageState>(`
    insert into page (space_id, kind, title, body, title_key, draft_id)
    values ($1, $2, $3, $4, $5, $6) returning id, rev, status`,
  [spaceId, publishedKind(content.kind, 1, content.body), content.title, content.body, textKey(content.title), draftId]);
  return page;
}

export async function linkPublishedProjects(client: PoolClient, tenantId: string, pageId: string, projects: string[]) {
  await client.query('delete from page_project where page_id = $1', [pageId]);
  await client.query(`insert into page_project (page_id, project_id)
    select $1, id from project
    where tenant_id = $3 and (id = any($2::uuid[]) or (cardinality($2::uuid[]) = 0 and is_default))`,
  [pageId, projects, tenantId]);
}
