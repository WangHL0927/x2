import { MessageChannel } from 'node:worker_threads'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { App } from 'antd'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import type { Task } from '@/api/types'
import messages from '@/locales/zh-CN'
import Tasks from '@/pages/Tasks'

vi.mock('@umijs/max', async () => {
  const router = await import('react-router-dom')
  return {
    Link: router.Link,
    useSearchParams: router.useSearchParams,
    useParams: router.useParams,
    useIntl: () => ({
      formatMessage: (
        { id }: { id: keyof typeof messages },
        values: Record<string, unknown> = {}
      ) => messages[id].replace(/\{(\w+)\}/g, (_, key: string) => String(values[key])),
      formatDate: (value: string) => value,
      formatTime: () => '12:00'
    })
  }
})

afterEach(cleanup)

function mount() {
  vi.stubGlobal('MessageChannel', MessageChannel)
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={['/tasks']}>
        <App>
          <Routes>
            <Route path="/tasks" element={<Tasks />} />
          </Routes>
        </App>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

const envelope = (result: unknown) => Response.json({ code: 0, result })
const spaces = {
  items: [{ id: 'space', kind: 'global', space: 'global', access: 'write', page_count: 1 }],
  total: 1
}
const summary = {
  last_scan_day: null,
  last_error: null,
  merged_pages: 0,
  rejected: 0,
  pending: 0
}
const failed: Task = {
  id: 'task-id',
  kind: 'refresh_tags',
  state: 'failed',
  space: 'global',
  pages: [{ id: 'page', title: '电池页' }],
  input: {},
  attempts: 1,
  draft_count: 0,
  conversation_id: null,
  can_retry: true,
  can_dismiss: true,
  result: { error: 'lease_expired' },
  draft: null,
  created_at: '2026-11-20'
}

it('shows the failed task as dismissed and keeps the link from the completed tag refresh', async () => {
  let task = failed
  const completed: Task = {
    ...failed,
    id: 'completed',
    state: 'done',
    pages: [{ id: 'page', title: '已更新标签的页面' }],
    result: { tags: ['光伏'] },
    can_retry: false,
    can_dismiss: false
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options: RequestInit) => {
      if (url === '/v1/space/list') return envelope(spaces)
      if (url === '/v1/task/summary') return envelope(summary)
      if (url === '/v1/task/list') return envelope({ items: [task, completed], total: 2 })
      if (url === '/v1/task/dismiss' && JSON.parse(String(options.body)).id === failed.id) {
        task = { ...task, state: 'dismissed', can_dismiss: false }
        return envelope(null)
      }
      throw new Error(url)
    })
  )
  mount()
  const refreshed = await screen.findByRole('link', { name: '《已更新标签的页面》' })
  expect(refreshed.getAttribute('href')).toBe('/memory/page')
  fireEvent.click(await screen.findByRole('button', { name: /放\s*弃/ }))
  fireEvent.click(await screen.findByRole('button', { name: /确\s*定|OK/ }))
  await screen.findByText(messages['task.dismissed'])
})

it('shows a dismissed task as queued after retrying it', async () => {
  let task: Task = { ...failed, state: 'dismissed', can_dismiss: false }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, options: RequestInit) => {
      if (url === '/v1/space/list') return envelope(spaces)
      if (url === '/v1/task/summary') return envelope(summary)
      if (url === '/v1/task/list') return envelope({ items: [task], total: 1 })
      if (url === '/v1/task/retry' && JSON.parse(String(options.body)).id === task.id) {
        task = { ...task, state: 'queued', can_retry: false, can_dismiss: true, result: null }
        return envelope(null)
      }
      throw new Error(url)
    })
  )

  mount()
  const row = await screen.findByRole('row', { name: /电池页/ })
  fireEvent.click(await within(row).findByRole('button', { name: /重\s*试/ }))
  await within(row).findByText(messages['task.queued'])
  expect(within(row).queryByText(messages['task.dismissed'])).toBeNull()
})
