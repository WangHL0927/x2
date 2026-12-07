import type { PoolClient } from 'pg';
import { queryTerms } from '../memory/index.ts';
import type { Database } from '../shared/index.ts';
import { feedbackAttribution, mcpSearchQuery, tagLimit } from '../shared/index.ts';
import { enqueueTask } from '../tasks/index.ts';

type EvidenceRow = {
  id: string; page_id: string; rev: number; title: string; body: string; tags: string[];
  tags_locked: boolean; type: 'helpful' | 'irrelevant'; session_key: string; query: string;
  matched_by: string[];
};

type CandidateSupport = Map<string, Map<string, string>>;

export async function enqueueTagEvidence(db: Database, client: PoolClient, tenantId: string,
  principalId: string, writable: string[]) {
  const { rows } = await client.query<EvidenceRow>(`
    select f.id, p.id as page_id, p.rev, p.title, p.body, p.tags, p.tags_locked,
      f.type, f.session_key, r.query,
      array(select jsonb_array_elements_text(hit->'matched_by')) as matched_by
    from page p join feedback f on (f.page_id, f.rev) = (p.id, p.rev)
    join log_access r on r.tenant_id = $1 and ${feedbackAttribution} and ${mcpSearchQuery}
    cross join lateral jsonb_array_elements(r.fields->'returned') as hit
    where p.space_id = any($2::uuid[]) and p.status = 'active'
      and f.type in ('helpful', 'irrelevant') and f.request_id is not null
      and hit @> jsonb_build_object('id', p.id, 'rev', p.rev)
      and not (p.tags_locked and cardinality(p.tags) >= $3)
      and not exists (
        select from task t where t.tenant_id = $1 and t.space_id = p.space_id
          and t.kind = 'refresh_tags' and t.page_ids = array[p.id]
          and t.input->'evidence'->'feedback_ids' ? f.id::text
      )
    order by p.id, f.created_at, f.id`, [tenantId, writable, tagLimit]);
  const pages = new Map<string, { rev: number; remove: CandidateSupport; add: CandidateSupport }>();
  for (const row of rows) {
    const remove = row.type === 'irrelevant' && !row.tags_locked && row.matched_by.includes('keyword');
    const add = row.type === 'helpful' && row.matched_by.length === 1 && row.matched_by[0] === 'vector';
    if (!remove && !add) continue;
    let page = pages.get(row.page_id);
    if (!page) {
      page = { rev: row.rev, remove: new Map(), add: new Map() };
      pages.set(row.page_id, page);
    }
    const candidates = remove ? page.remove : page.add;
    const title = row.title.toLowerCase();
    const body = row.body.toLowerCase();
    for (const term of queryTerms(row.query)) {
      // Terms are lowercase; a removal names the page's own spelling of the tag.
      const existing = row.tags.find(tag => tag.toLowerCase() === term);
      if (remove ? !existing : existing || (!title.includes(term) && !body.includes(term))) continue;
      const candidate = existing ?? term;
      let supports = candidates.get(candidate);
      if (!supports) candidates.set(candidate, supports = new Map());
      supports.set(row.id, row.session_key);
    }
  }
  const qualified = (candidates: CandidateSupport) => new Map([...candidates]
    .filter(([, supports]) => new Set(supports.values()).size >= 2)
    .map(([term, supports]) => [term, [...supports.keys()]]));
  for (const [pageId, page] of pages) {
    const tagEvidence = { remove: qualified(page.remove), add: qualified(page.add) };
    if (!tagEvidence.remove.size && !tagEvidence.add.size) continue;
    await db.tx(tx => enqueueTask(tx, {
      tenantId, principalId, kind: 'refresh_tags', pageIds: [pageId], expectedRev: page.rev, tagEvidence
    }));
  }
}
