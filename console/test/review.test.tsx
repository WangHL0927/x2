import { MessageChannel } from 'node:worker_threads'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { App, ConfigProvider } from 'antd'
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

function mountQueue(entry: string) {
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
    page_titles: {}
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, options: RequestInit) => {
      const input = JSON.parse(String(options.body))
      if (path === '/v1/auth/me') return envelope({ id: 'personal-id', username: '自己' })
      if (path === '/v1/conversation/by-draft') return envelope(null)
      if (input.id !== draft.id) throw new Error('Missing draft')
      if (path === '/v1/draft/get') return envelope(draft)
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
