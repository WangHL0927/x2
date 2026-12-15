import { ApiError, type ErrorObject, post } from './client'
import type { Page, PageReview, QualityFeedbackType, ReviewSnapshot, TagState } from './types'

export class PageChangedWhileReadingError extends ApiError {
  constructor() {
    super('The page was updated while loading', 409)
  }
}

export async function getPage(id: string, signal?: AbortSignal) {
  const { result: page } = await post<Page>('/page/get', { id }, signal)
  if (page.next_offset === null) return page

  const chunks = [page.body]
  let offset: number | null = page.next_offset
  while (offset !== null) {
    const { result: chunk }: { result: Page } = await post<Page>(
      '/page/get',
      { id, offset },
      signal
    )
    if (chunk.rev !== page.rev) throw new PageChangedWhileReadingError()
    chunks.push(chunk.body)
    offset = chunk.next_offset
  }
  return { ...page, body: chunks.join(''), next_offset: null }
}

export async function confirmPageReview(id: string, snapshot: ReviewSnapshot) {
  const { result } = await post<PageReview>('/page/review/confirm', { id, snapshot })
  return result
}

export async function submitQualityFeedback(
  pageId: string,
  rev: number,
  type: QualityFeedbackType,
  note: string
) {
  const { result } = await post<{
    items: [{ accepted: true } | ErrorObject]
  }>('/feedback/submit', {
    items: [{ page_id: pageId, rev, type, note: note.trim() || undefined }]
  })
  const [receipt] = result.items
  if ('code' in receipt) throw new ApiError(receipt.message, 200, receipt.code, receipt)
}

type PageTarget = Pick<Page, 'id' | 'space' | 'rev'>

// The console user decides directly: submit an explicit draft and approve it in the same action.
async function submitAndApprove(
  page: PageTarget,
  change: Record<string, unknown>,
  key: string,
  confirmation: string,
  reason: string
) {
  await post<{ draft_id: string }>('/draft/submit', {
    ...change,
    decide: 'approve',
    reason,
    space: page.space,
    target_page_id: page.id,
    base_rev: page.rev,
    source_type: 'user_quote',
    explicit: true,
    evidence: [{ locator: `page:${page.id}`, snippet: confirmation }],
    idempotency_key: `${key}:${page.id}:${page.rev}`
  })
}

export function editPage(
  page: PageTarget,
  proposed: Partial<Pick<Page, 'title' | 'body'>>,
  requestId: string,
  reason: string,
  userId: string
) {
  return submitAndApprove(
    page,
    { op: 'update', proposed, expected_user_id: userId },
    `edit-${requestId}`,
    reason,
    reason
  )
}

export function retractPage(page: PageTarget, confirmation: string, reason: string) {
  return submitAndApprove(page, { op: 'delete' }, 'retract', confirmation, reason)
}

export function setPageKind(
  page: PageTarget,
  kind: 'rule' | 'knowledge',
  confirmation: string,
  reason: string
) {
  return submitAndApprove(
    page,
    { op: 'update', proposed: { kind } },
    `kind-${kind}`,
    confirmation,
    reason
  )
}

export async function setPageTags(id: string, tags: string[], locked: boolean, expected: TagState) {
  const { result } = await post<TagState & { id: string }>('/page/tags/set', {
    id,
    tags,
    locked,
    expected
  })
  return result
}
