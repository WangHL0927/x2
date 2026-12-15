import { MessageChannel } from 'node:worker_threads'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { App, ConfigProvider } from 'antd'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Agent } from '@/api/types'
import type { BuiltinConversation, BuiltinConversationItem } from '@/api/types/agent'
import messages from '@/locales/zh-CN'
import BuiltinDetail from '@/pages/Agents/BuiltinDetail'
import Replay from '@/pages/Agents/Replay'

vi.mock('@umijs/max', async () => ({
  ...(await import('react-router-dom')),
  useIntl: () => ({
    formatMessage: ({ id }: { id: keyof typeof messages }) => messages[id],
    formatNumber: String
  })
}))

const reviewer: Agent = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'reviewer',
  builtin: true,
  profile: null,
  default_space_id: null,
  last_used_at: null,
  disabled_at: null,
  grants: [],
  keys: []
}
const external = {
  ...reviewer,
  id: '00000000-0000-4000-8000-000000000002',
  name: 'external',
  builtin: false
}
const replay: BuiltinConversation = {
  id: '00000000-0000-4000-8000-000000000003',
  title: 'Reviewed draft',
  agent_id: reviewer.id,
  agent_name: reviewer.name,
  draft_id: '00000000-0000-4000-8000-000000000004',
  updated_at: '2026-12-15T00:00:00Z',
  messages: [],
  runs: [],
  files: [],
  duration_ms: null,
  steps: 0,
  tokens: null
}

beforeEach(() => {
  vi.stubGlobal('MessageChannel', MessageChannel)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const ok = (result: unknown) => Response.json({ code: 0, result })
    if (url === '/v1/agent/list') return ok({ items: [reviewer, external], total: 2 })
    if (url === '/v1/conversation/agent-get') {
      return JSON.parse(String(init.body)).id === replay.id
        ? ok(replay)
        : Response.json({ code: 30001 }, { status: 404 })
    }
    if (url === '/v1/conversation/agent-list') {
      const { agent_id, page, rows } = JSON.parse(String(init.body))
      const item: BuiltinConversationItem = {
        id: replay.id,
        draft_id: replay.draft_id,
        title: `History ${page}/${rows}`,
        updated_at: replay.updated_at,
        duration_ms: null,
        steps: 0,
        tokens: null,
        state: 'pending'
      }
      if (agent_id === reviewer.id) return ok({ items: [item], total: 100 })
    }
    throw new Error(url)
  })
})

afterEach(cleanup)

function Address() {
  const { pathname, search } = useLocation()
  return <output aria-label="URL">{pathname + search}</output>
}

function mount(entry: string) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ConfigProvider theme={{ token: { motion: false } }}>
        <App>
          <MemoryRouter initialEntries={[entry]}>
            <Routes>
              <Route path="/agents" element={null} />
              <Route path="/agents/:id" element={<BuiltinDetail />} />
              <Route path="/agents/conversations/:id" element={<Replay />} />
            </Routes>
            <Address />
          </MemoryRouter>
        </App>
      </ConfigProvider>
    </QueryClientProvider>
  )
}

const detailPath = `/agents/${reviewer.id}`
const replayPath = `/agents/conversations/${replay.id}`
const currentUrl = () => screen.getByLabelText('URL').textContent ?? ''

it('restores history pagination after refreshing replay and using its Agent breadcrumb', async () => {
  const history = mount(detailPath)
  await screen.findByRole('link', { name: 'History 1/20' })
  fireEvent.mouseDown(screen.getByRole('combobox'))
  fireEvent.click(await screen.findByText(/50\s*条\/页/))
  await screen.findByRole('link', { name: 'History 1/50' })
  fireEvent.click(screen.getByRole('button', { name: '页 2' }))
  expect(currentUrl()).toBe(`${detailPath}?page=2&rows=50`)
  const row = await screen.findByRole('link', { name: 'History 2/50' })
  fireEvent.click(row)
  const address = currentUrl()
  expect(address).toBe(`${replayPath}?page=2&rows=50&agent_id=${reviewer.id}`)

  history.unmount()
  mount(address)
  fireEvent.click(await screen.findByRole('link', { name: messages['agent.builtin.reviewer'] }))
  await screen.findByRole('link', { name: 'History 2/50' })
  expect(currentUrl()).toBe(`${detailPath}?page=2&rows=50`)
})

it('falls back to supported pagination and ignores an unrelated replay origin', async () => {
  const history = mount(`${detailPath}?page=1000001&rows=01&from=//example.com`)
  const row = await screen.findByRole('link', { name: 'History 1/20' })
  expect(row.getAttribute('href')).toBe(`${replayPath}?tab=history&agent_id=${reviewer.id}`)

  history.unmount()
  mount(`${replayPath}?page=3&rows=50&agent_id=${external.id}&from=//example.com`)
  const back = await screen.findByRole('link', { name: messages['agent.builtin.reviewer'] })
  expect(back.getAttribute('href')).toBe(detailPath)
})

it.each([
  `/agents/${external.id}`,
  '/agents/00000000-0000-4000-8000-000000000099',
  '/agents/conversations/00000000-0000-4000-8000-000000000099'
])('offers a route back to Agents when %s is unavailable', async (path) => {
  mount(path)
  const links = await waitFor(() => {
    const matches = screen.getAllByRole('link', { name: messages['menu.agents'] })
    expect(matches).toHaveLength(2)
    return matches
  })
  fireEvent.click(links[1])
  expect(currentUrl()).toBe('/agents')
})
