import { MessageChannel } from 'node:worker_threads'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { App, ConfigProvider, Grid } from 'antd'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Draft } from '@/api/types'
import ConversationReplay, { useConversationReplay } from '@/components/ConversationReplay'
import { replayRuns } from '@/components/ConversationReplay/messages'
import messages from '@/locales/zh-CN'
import DraftDetail from '@/pages/Drafts/DraftDetail'

vi.mock('@umijs/max', async () => ({
  ...(await import('react-router-dom')),
  useIntl: () => ({
    formatDate: (value: string) => value,
    formatTime: () => '12:00',
    formatMessage: ({ id }: { id: keyof typeof messages }, values: Record<string, unknown> = {}) =>
      messages[id].replace(/\{(\w+)\}/g, (_, key: string) => String(values[key]))
  })
}))

beforeEach(() => vi.stubGlobal('MessageChannel', MessageChannel))
afterEach(cleanup)

function mount(entry: string) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ConfigProvider theme={{ token: { motion: false } }}>
        <App>
          <MemoryRouter initialEntries={[entry]}>
            <Routes>
              <Route path="/drafts/:id" element={<DraftDetail />} />
            </Routes>
          </MemoryRouter>
        </App>
      </ConfigProvider>
    </QueryClientProvider>
  )
}

function envelope(result: unknown) {
  return Response.json({ code: 0, message: 'ok', result })
}

function mountQueue(
  entry: string,
  overrides: Partial<Draft> = {},
  approval?: 'approved' | 'conflict' | 'rejected'
) {
  const draft: Draft = {
    id: '2',
    space: 'user:alice',
    projects: ['x2'],
    op: 'create',
    state: 'queued_human',
    evidence: [],
    submitter: { type: 'agent', id: '1', name: 'fixture-owner' },
    channel: 'mcp',
    can_review: true,
    target_page_id: null,
    page_id: null,
    review_attempts: 0,
    review_retry_at: null,
    review_judgment_failures: 0,
    review_judgment_limit: 3,
    review_error: null,
    target_title: null,
    base_rev: null,
    proposed: { title: '第二条', kind: 'knowledge', body: '# 第二条\n\n**原始正文**' },
    created_at: '2026-11-18T12:00:00.000Z',
    decided_at: null,
    decision: null,
    followup_draft: null,
    page_titles: {},
    ...overrides
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, options: RequestInit) => {
      const input = JSON.parse(String(options.body))
      if (path === '/v1/auth/me') return envelope({ id: 'personal-id', username: '自己' })
      if (path === '/v1/conversation/by-draft') return envelope(null)
      if (path === '/v1/draft/list' && input.filters?.attention && draft.state === 'approved') {
        return envelope({ items: [{ id: '3', title: '第三条' }], total: 1 })
      }
      if (path === '/v1/draft/list')
        return envelope({
          items: [
            { id: '2', title: '第二条' },
            { id: '3', title: '第三条' }
          ],
          total: 2
        })
      if (input.id !== draft.id) throw new Error('Missing draft')
      if (path === '/v1/draft/get') return envelope(draft)
      if (path === '/v1/draft/approve' && approval) {
        draft.state = approval === 'approved' ? 'approved' : 'rejected'
        draft.page_id = approval === 'approved' ? 'kept' : null
        draft.decision = {
          reviewer: null,
          reviewer_type: 'human',
          reason: approval === 'approved' ? input.reason : 'version_conflict'
        }
        if (approval === 'conflict')
          return Response.json(
            {
              code: 40006,
              message: 'already decided',
              details: { reason: 'draft_already_decided' }
            },
            { status: 409 }
          )
        return envelope({ state: draft.state, decision: draft.decision, page_id: draft.page_id })
      }
      if (path !== '/v1/draft/reject') throw new Error(path)
      draft.state = 'rejected'
      draft.decision = {
        reviewer: { type: 'user', id: 'personal-id', name: 'alice' },
        reviewer_type: 'human',
        reason: input.reason
      }
      return envelope({ state: draft.state, decision: draft.decision, page_id: draft.page_id })
    })
  )
  mount(entry)
  return draft
}

it('requires a reason and removes review actions after the draft is rejected', async () => {
  const draft = mountQueue('/drafts/2')
  const reason = await screen.findByRole('textbox', { name: '审核理由' })
  const reject = screen.getByRole('button', { name: /^驳\s*回$/ })
  fireEvent.click(reject)
  await screen.findByRole('alert')
  expect(draft.state).toBe('queued_human')
  fireEvent.change(reason, { target: { value: '与项目不相关' } })
  fireEvent.click(reject)
  await screen.findByText(messages['draft.rejected'])
  expect(screen.queryByRole('button', { name: /^驳\s*回$/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /^通\s*过$/ })).toBeNull()
  expect(screen.queryByRole('button', { name: messages['draft.requeue'] })).toBeNull()
})

function ReplayFixture() {
  const query = useConversationReplay('review')
  return <ConversationReplay query={query} runs={query.data ? replayRuns(query.data) : []} />
}

it('shows the server rejection in replay with the model approval as a suggestion', async () => {
  const time = '2026-12-03T00:00:00Z'
  const step = { conversation_id: 'review', run_id: 'run', created_at: time }
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      envelope({
        id: 'review',
        agent_name: 'reviewer',
        draft_id: 'draft',
        title: 'Deletion proposal',
        files: [],
        runs: [
          {
            id: 'run',
            attempt: 1,
            status: 'succeeded',
            error: null,
            started_at: time,
            finished_at: time,
            decision: { state: 'rejected', reason: 'Coverage is incomplete' }
          }
        ],
        messages: [
          {
            ...step,
            id: 'model',
            seq: 1,
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'verdict',
                name: 'submit_verdict',
                arguments: JSON.stringify({ outcome: 'approve', reason: 'Model approved' })
              }
            ]
          },
          { ...step, id: 'tool', seq: 2, role: 'tool', tool_call_id: 'verdict', content: '{}' }
        ]
      })
    )
  )
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ConfigProvider theme={{ token: { motion: false } }}>
        <App>
          <MemoryRouter>
            <ReplayFixture />
          </MemoryRouter>
        </App>
      </ConfigProvider>
    </QueryClientProvider>
  )
  expect(await screen.findByText('驳回')).toBeTruthy()
  expect(screen.getByText('Coverage is incomplete')).toBeTruthy()
  expect(screen.getByText('模型建议：收录')).toBeTruthy()
})

it('shows the conflicting page when an AI approval is rejected for a conflict', async () => {
  const time = '2026-12-03T00:00:00Z'
  const step = { conversation_id: 'review', run_id: 'run', created_at: time }
  const draft: Draft = {
    id: '3',
    space: 'user:alice',
    projects: ['x2'],
    op: 'update',
    state: 'rejected',
    evidence: [],
    submitter: { type: 'agent', id: '1', name: 'fixture-owner' },
    channel: 'mcp',
    can_review: false,
    target_page_id: 'target',
    page_id: null,
    review_attempts: 1,
    review_retry_at: null,
    review_judgment_failures: 0,
    review_judgment_limit: 3,
    review_error: null,
    target_title: 'Target page',
    base_rev: 1,
    proposed: { body: 'Updated body' },
    created_at: time,
    decided_at: time,
    decision: {
      reviewer: null,
      reviewer_type: 'ai',
      reason: 'Model approved',
      model_outcome: 'approve',
      duplicate_of: null,
      conflicts_with: ['other']
    },
    followup_draft: null,
    page_titles: { other: 'Conflicting page' }
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === '/v1/auth/me') return envelope({ id: 'personal-id', username: '自己' })
      if (path === '/v1/draft/get') return envelope(draft)
      if (path === '/v1/conversation/by-draft') return envelope({ id: 'review' })
      if (path !== '/v1/conversation/agent-get') throw new Error(path)
      return envelope({
        id: 'review',
        agent_name: 'reviewer',
        draft_id: draft.id,
        title: 'Update review',
        files: [],
        runs: [
          {
            id: 'run',
            attempt: 1,
            status: 'succeeded',
            error: null,
            started_at: time,
            finished_at: time,
            decision: { state: 'rejected', reason: 'Model approved' }
          }
        ],
        messages: [
          {
            ...step,
            id: 'model',
            seq: 1,
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: 'verdict',
                name: 'submit_verdict',
                arguments: JSON.stringify({
                  outcome: 'approve',
                  reason: 'Model approved',
                  conflicts_with: ['other']
                })
              }
            ]
          },
          { ...step, id: 'tool', seq: 2, role: 'tool', tool_call_id: 'verdict', content: '{}' }
        ]
      })
    })
  )
  mount('/drafts/3')
  fireEvent.click(await screen.findByRole('tab', { name: messages['page.reviewProcess'] }))
  expect(await screen.findByText(messages['draft.conflictsWith'])).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Conflicting page' })).toBeTruthy()
})

const merge: Partial<Draft> = {
  op: 'consolidate',
  target_page_id: 'kept',
  proposed: { title: '交付清单', body: '合并后的文档' },
  consolidate_pages: [
    { id: 'kept', title: '验收指南', body: '交付步骤', base_rev: 3 },
    { id: 'archived', title: '发布指南', body: '发布步骤', base_rev: 2 }
  ]
}

it('compares each source against the proposal and names the affected pages before approval', async () => {
  const draft = mountQueue('/drafts/2', merge)
  await screen.findByText('交付步骤')
  screen.getByText(messages['draft.targetRole'])
  fireEvent.click(screen.getByRole('button', { name: messages['draft.sourceNext'] }))
  await screen.findByText('发布步骤')
  screen.getByText('合并后的文档')
  screen.getByText(messages['draft.archiveRole'])
  expect(
    screen.getByRole('link', { name: messages['draft.openOriginal'] }).getAttribute('href')
  ).toBe('/memory/archived')
  fireEvent.click(screen.getByRole('button', { name: messages['draft.approveMerge'] }))
  await screen.findByText('通过后更新《验收指南》，并归档其余 1 页。')
  expect(draft.state).toBe('queued_human')
  expect(vi.mocked(fetch).mock.calls.some(([path]) => path === '/v1/draft/approve')).toBe(false)
})

it('prevents approval when even a non-visible original is stale', async () => {
  const draft = mountQueue('/drafts/2', {
    ...merge,
    consolidate_pages: [
      { id: 'kept', title: '验收指南', body: '交付步骤', base_rev: 3 },
      { id: 'missing', base_rev: 1 }
    ]
  })
  await screen.findByText(messages['draft.changedSource'])
  expect(screen.queryByRole('button', { name: messages['draft.approveMerge'] })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: messages['draft.rejectConflict'] }))
  const confirm = await screen.findByRole('button', { name: /^O\s*K$|^确\s*定$/i })
  fireEvent.click(confirm)
  await screen.findByText(messages['draft.rejected'])
  expect(draft.decision?.reason).toBe('conflict')
})

it.each([true, false])(
  'offers manual review only on writable failures, writable=%s',
  async (writable) => {
    mountQueue('/drafts/2', {
      state: 'pending',
      review_error: 'ai_http_error',
      can_review: writable
    })
    await screen.findByText(/模型服务拒绝请求/)
    expect(screen.queryByRole('textbox', { name: messages['draft.reason'] })).toBeNull()
    if (writable) {
      fireEvent.click(screen.getByRole('button', { name: messages['draft.manual'] }))
      screen.getByRole('textbox', { name: messages['draft.reason'] })
      expect(screen.queryByRole('button', { name: messages['draft.requeue'] })).toBeNull()
    } else {
      screen.getByText(messages['draft.readonly'])
      expect(screen.queryByRole('button', { name: messages['draft.manual'] })).toBeNull()
    }
  }
)

it('carries the current queue through adjacent drafts and follow-up records', async () => {
  const breakpoint = vi
    .spyOn(Grid, 'useBreakpoint')
    .mockReturnValue({ xl: true, md: true, sm: true })
  try {
    const query = '?from=state%3Dall%26q%3Ddoc%26page%3D2'
    mountQueue(`/drafts/2${query}`, {
      state: 'merged',
      followup_draft: { id: '4', title: '更新稿' }
    })
    const next = await screen.findByRole('link', { name: messages['draft.next'] })
    expect(next.getAttribute('href')).toBe(`/drafts/3${query}`)
    expect(
      screen.getByRole('link', { name: messages['draft.continueDraft'] }).getAttribute('href')
    ).toBe(`/drafts/4${query}`)
    const req = vi.mocked(fetch).mock.calls.find(([path]) => path === '/v1/draft/list')
    expect(JSON.parse(String(req?.[1]?.body))).toMatchObject({ page: 2, filters: { q: 'doc' } })
  } finally {
    breakpoint.mockRestore()
  }
})

it('shows the published page and offers the remaining queue after confirmed consolidation', async () => {
  const breakpoint = vi
    .spyOn(Grid, 'useBreakpoint')
    .mockReturnValue({ xl: true, md: true, sm: true })
  try {
    mountQueue('/drafts/2?from=', merge, 'approved')
    fireEvent.click(await screen.findByRole('button', { name: messages['draft.approveMerge'] }))
    fireEvent.click(await screen.findByRole('button', { name: messages['draft.confirmPublish'] }))
    const published = await screen.findByRole('link', { name: messages['draft.viewPublishedPage'] })
    expect(published.getAttribute('href')).toBe('/memory/kept')
    expect(
      (await screen.findByRole('link', { name: messages['draft.resume'] })).getAttribute('href')
    ).toBe('/drafts/3?from=')
    expect(screen.queryByRole('button', { name: messages['draft.approveMerge'] })).toBeNull()
    expect(
      vi.mocked(fetch).mock.calls.filter(([path]) => path === '/v1/draft/approve')
    ).toHaveLength(1)
  } finally {
    breakpoint.mockRestore()
  }
})

it.each(['conflict', 'rejected'] as const)(
  'does not claim publication after a %s response',
  async (result) => {
    mountQueue('/drafts/2', merge, result)
    fireEvent.click(await screen.findByRole('button', { name: messages['draft.approveMerge'] }))
    fireEvent.click(await screen.findByRole('button', { name: messages['draft.confirmPublish'] }))
    await screen.findByText(messages['draft.rejected'])
    if (result === 'conflict') await screen.findByText(messages['draft.pendingConflict'])
    else await screen.findByText(/审核失败 · ok · version_conflict/)
    expect(screen.queryByRole('link', { name: messages['draft.viewPublishedPage'] })).toBeNull()
    expect(screen.queryByRole('button', { name: messages['draft.approveMerge'] })).toBeNull()
  }
)

it('requires the same source comparison and impact confirmation when overruling an AI rejection', async () => {
  mountQueue('/drafts/2', {
    ...merge,
    state: 'rejected',
    decision: { reviewer: null, reviewer_type: 'ai', reason: 'conflict' }
  })
  await screen.findByText('交付步骤')
  fireEvent.click(screen.getByRole('button', { name: messages['draft.overrule'] }))
  await screen.findByText('通过后更新《验收指南》，并归档其余 1 页。')
})

it('publishes an overview after approving its organize draft', async () => {
  mountQueue(
    '/drafts/2',
    {
      op: 'organize',
      proposed: { title: '接口概览' },
      organize: {
        mode: 'split',
        intro: '接口使用指南',
        entries: [{ title: '分页', entry: '按游标续读。', body: '用上一批返回的游标继续读取。' }]
      },
      target_page_id: 'kept',
      base_rev: 1
    },
    'approved'
  )
  fireEvent.click(await screen.findByRole('button', { name: /^通\s*过$/ }))
  const published = await screen.findByRole('link', { name: messages['draft.viewPublishedPage'] })
  expect(published.getAttribute('href')).toBe('/memory/kept')
})

it('keeps a consolidation undecided when an original changes during confirmation', async () => {
  const draft = mountQueue('/drafts/2', merge, 'approved')
  fireEvent.click(await screen.findByRole('button', { name: messages['draft.approveMerge'] }))
  const confirm = await screen.findByRole('button', { name: messages['draft.confirmPublish'] })
  draft.consolidate_pages = [
    { id: 'kept', title: '验收指南', body: '交付步骤', base_rev: 3 },
    { id: 'archived', base_rev: 2 }
  ]
  fireEvent.click(confirm)
  await screen.findByText(messages['draft.changedSource'])
  expect(draft.state).toBe('queued_human')
})
