import { MessageChannel } from 'node:worker_threads'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { App, ConfigProvider } from 'antd'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import messages from '@/locales/zh-CN'
import PageDetail from '@/pages/PageDetail'

vi.mock('@umijs/max', async () => ({
  useSearchParams: (await import('react-router-dom')).useSearchParams,
  Link: ({ to, ...props }: React.ComponentProps<'a'> & { to: string }) => (
    <a {...props} href={to} />
  ),
  useParams: () => ({ id: '00000000-0000-4000-8000-000000000000' }),
  useIntl: () => ({
    formatMessage: ({ id }: { id: keyof typeof messages }, values: Record<string, unknown> = {}) =>
      messages[id].replace(/\{(\w+)\}/g, (_, key: string) => String(values[key])),
    formatDate: (value: string) => value,
    formatTime: (value: string) => value
  })
}))

beforeEach(() => vi.stubGlobal('MessageChannel', MessageChannel))
afterEach(cleanup)

function renderDetail(url = '/memory/00000000-0000-4000-8000-000000000000') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ConfigProvider theme={{ token: { motion: false } }}>
        <App>
          <MemoryRouter initialEntries={[url]}>
            <PageDetail />
          </MemoryRouter>
        </App>
      </ConfigProvider>
    </QueryClientProvider>
  )
}

const ok = (result: unknown) => Response.json({ code: 0, message: 'ok', result })
const pageAt = (rev: number, status: string) => ({
  id: '00000000-0000-4000-8000-000000000000',
  rev,
  status,
  space: 'global',
  origin: { kind: 'system' },
  kind: 'knowledge',
  title: '已撤销的页面',
  body: `第 ${rev} 版正文\n\n## 小节\n\n小节内容`,
  projects: [],
  tags: [],
  tags_locked: false,
  feedback: {},
  noted_quality_feedback: 0,
  updated_at: '2026-11-19T10:00:00Z',
  next_offset: null
})

it('shows the version conflict reported by direct retraction', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === '/v1/page/get') return ok(pageAt(2, 'active'))
      if (path === '/v1/space/list')
        return ok({ items: [{ space: 'global', access: 'write' }], total: 1 })
      if (path === '/v1/draft/submit')
        return Response.json(
          {
            code: 40001,
            message: 'Draft publication failed',
            details: { reason: 'publication_failed', context: { reason: 'conflict' } }
          },
          { status: 409 }
        )
      return ok({ items: [], total: 0 })
    })
  )
  renderDetail()
  fireEvent.click(await screen.findByRole('button', { name: '操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '撤销收录' }))
  const confirmation = await screen.findByRole('dialog', { name: '从正式记忆中移除该页？' })
  fireEvent.click(within(confirmation).getByRole('button', { name: '撤销收录' }))

  const alert = await screen.findByRole('alert')
  expect(within(alert).getByText('目标页已变更')).toBeTruthy()
})

it('keeps input on a tags conflict until the user loads the latest tags and expected state', async () => {
  const before = { tags: ['原标签'], tags_locked: false }
  let stored = { tags: ['他人标签'], tags_locked: true }
  let page = before
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      if (path === '/v1/space/list')
        return ok({
          items: [
            { id: 'global', kind: 'global', space: 'global', access: 'write', page_count: 1 }
          ],
          total: 1
        })
      if (path === '/v1/page/get') return ok({ ...pageAt(1, 'active'), ...page })
      if (path === '/v1/page/related') return ok({ items: [] })
      if (path !== '/v1/page/tags/set') throw new Error(path)
      const { expected, tags, locked } = JSON.parse(String(init.body))
      if (
        expected?.tags_locked !== stored.tags_locked ||
        JSON.stringify(expected.tags) !== JSON.stringify(stored.tags)
      ) {
        page = stored
        return Response.json(
          {
            code: 40014,
            message: '标签已被修改',
            details: { reason: 'tags_conflict' }
          },
          { status: 409 }
        )
      }
      stored = { tags, tags_locked: locked }
      page = stored
      return ok(stored)
    })
  )
  const { container } = renderDetail()
  fireEvent.click(await screen.findByRole('button', { name: '编辑标签' }))
  const dialog = await screen.findByRole('dialog')
  const input = within(dialog).getByRole('combobox', { name: '标签' })
  fireEvent.mouseDown(input)
  fireEvent.change(input, { target: { value: '我的草稿标签' } })
  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13 })
  fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 13 })
  fireEvent.click(within(dialog).getByRole('button', { name: /保\s*存/ }))
  expect(await within(dialog).findByText('他人标签')).toBeTruthy()
  expect(within(dialog).getByText('我的草稿标签')).toBeTruthy()
  expect(within(dialog).getByRole('button', { name: /保\s*存/ })).toHaveProperty('disabled', true)
  fireEvent.click(within(dialog).getByRole('button', { name: '载入最新标签' }))
  fireEvent.mouseDown(input)
  fireEvent.change(input, { target: { value: '重新提交的标签' } })
  fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', keyCode: 13 })
  fireEvent.keyUp(input, { key: 'Enter', code: 'Enter', keyCode: 13 })
  fireEvent.click(within(dialog).getByRole('button', { name: /保\s*存/ }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await within(container).findByText('重新提交的标签')
  expect(within(container).getByText('他人标签')).toBeTruthy()
})
