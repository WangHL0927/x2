import { MessageChannel } from 'node:worker_threads'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { App, ConfigProvider } from 'antd'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import messages from '@/locales/zh-CN'
import PageDetail from '@/pages/PageDetail'

vi.mock('@umijs/max', async () => ({
  useLocation: (await import('react-router-dom')).useLocation,
  useNavigate: (await import('react-router-dom')).useNavigate,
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
afterEach(() => {
  cleanup()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

function renderDetail(url = '/memory/00000000-0000-4000-8000-000000000000') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const result = render(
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
  return { ...result, client }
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
      if (path === '/v1/auth/me') return ok({ id: 'editor', username: 'reader' })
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

function editingFixture(access = 'write', status = 'active', userId = 'editor') {
  let page = { ...pageAt(1, status), title: 'Original title', body: 'Original text' }
  let denied: number | undefined
  const published: Record<string, unknown>[] = []
  const conflict = () => {
    page = { ...page, rev: 2, title: 'New title', body: 'Concurrent edit' }
  }
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/page/get') return denied ? new Response(null, { status: denied }) : ok(page)
    if (path === '/v1/page/related') return ok({ items: [] })
    if (path === '/v1/auth/me') return ok({ id: userId, username: 'reader' })
    if (path === '/v1/space/list') return ok({ items: [{ space: 'global', access }], total: 1 })
    if (path !== '/v1/draft/submit') throw new Error(path)
    const change = JSON.parse(String(init.body))
    if (change.base_rev !== page.rev)
      return Response.json(
        {
          code: 40001,
          message: 'Conflict',
          details: { reason: 'publication_failed', context: { reason: 'conflict' } }
        },
        { status: 409 }
      )
    published.push(change)
    page = { ...page, ...change.proposed, rev: page.rev + 1 }
    return ok({ draft_id: 'saved' })
  })
  const { client } = renderDetail()
  return {
    published,
    conflict,
    revoke: (status: number) => {
      denied = status
      void client.invalidateQueries({ queryKey: ['page'] })
    }
  }
}

it('restores an interrupted edit against the latest version without publishing', async () => {
  const { published, conflict } = editingFixture()
  fireEvent.click(await screen.findByRole('button', { name: messages['edit.open'] }))
  const dialog = within(await screen.findByRole('dialog'))
  fireEvent.change(dialog.getByRole('textbox', { name: messages['edit.body'] }), {
    target: { value: 'My unsent text' }
  })
  cleanup()
  conflict()
  renderDetail()
  const recovered = within(await screen.findByRole('dialog'))
  expect(recovered.getByDisplayValue('New title')).toBeTruthy()
  expect(recovered.getByRole('button', { name: messages['edit.save'] })).toHaveProperty(
    'disabled',
    true
  )
  fireEvent.click(recovered.getByRole('button', { name: messages['edit.later'] }))
  fireEvent.click(await screen.findByRole('button', { name: messages['edit.keep'] }))
  const resumed = within(await screen.findByRole('dialog'))
  const inputTab = resumed.queryByText(messages['edit.input'])
  if (inputTab) fireEvent.click(inputTab)
  expect(resumed.getByDisplayValue('My unsent text')).toBeTruthy()
  fireEvent.click(resumed.getByRole('button', { name: /取\s*消/ }))
  fireEvent.click(await screen.findByRole('button', { name: messages['edit.discard'] }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  cleanup()
  renderDetail()
  await screen.findByRole('button', { name: messages['edit.open'] })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: messages['edit.keep'] })).toBeNull()
  expect(published).toEqual([])
})

it('recovers each tab’s own changes when another tab continues and discards a copy', async () => {
  editingFixture()
  const title = () => screen.getByRole('textbox', { name: messages['edit.title'] })
  const continueCopy = async () => {
    fireEvent.click(await screen.findByRole('button', { name: messages['edit.keep'] }))
    return screen.findByDisplayValue('Shared starting change')
  }
  const switchTab = (snapshot: [string, string][] = []) => {
    cleanup()
    const previous = Object.entries(sessionStorage)
    sessionStorage.clear()
    for (const [key, value] of snapshot) sessionStorage.setItem(key, value)
    renderDetail()
    return previous
  }

  fireEvent.click(await screen.findByRole('button', { name: messages['edit.open'] }))
  fireEvent.change(title(), { target: { value: 'Shared starting change' } })
  fireEvent.click(screen.getByRole('button', { name: messages['edit.later'] }))
  await continueCopy()
  const firstTab = switchTab()
  await continueCopy()
  fireEvent.change(title(), { target: { value: 'Other tab’s change' } })
  const secondTab = switchTab(firstTab)
  await screen.findByDisplayValue('Shared starting change')

  const recoveredFirstTab = switchTab(secondTab)
  await screen.findByDisplayValue('Other tab’s change')
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /取\s*消/ }))
  fireEvent.click(await screen.findByRole('button', { name: messages['edit.discard'] }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

  switchTab(recoveredFirstTab)
  expect(await screen.findByDisplayValue('Shared starting change')).toBeTruthy()
})

it.each([403, 404])(
  'lets the editor copy only changed fields after page/get returns %i',
  async (status) => {
    const { revoke, published } = editingFixture()
    fireEvent.click(await screen.findByRole('button', { name: messages['edit.open'] }))
    const dialog = within(await screen.findByRole('dialog'))
    fireEvent.change(dialog.getByRole('textbox', { name: messages['edit.title'] }), {
      target: { value: 'My unpublished title' }
    })
    fireEvent.click(dialog.getByText(messages['edit.preview']))
    revoke(status)
    await waitFor(() => {
      const recovered = screen.getByDisplayValue('My unpublished title')
      expect(recovered).toHaveProperty('readOnly', true)
      expect(screen.queryByText('Original text')).toBeNull()
      expect(screen.queryByDisplayValue('Original text')).toBeNull()
      expect(screen.queryByText(messages['edit.preview'])).toBeNull()
      expect(screen.queryByRole('button', { name: messages['edit.save'] })).toBeNull()
    })
    expect(published).toEqual([])
  }
)

it('isolates local changes by user ID and removes them after publication', async () => {
  editingFixture()
  fireEvent.click(await screen.findByRole('button', { name: messages['edit.open'] }))
  const dialog = within(await screen.findByRole('dialog'))
  fireEvent.change(dialog.getByRole('textbox', { name: messages['edit.title'] }), {
    target: { value: 'Private change' }
  })
  cleanup()
  editingFixture('write', 'active', 'other')
  fireEvent.click(await screen.findByRole('button', { name: messages['edit.open'] }))
  expect(await screen.findByDisplayValue('Original title')).toBeTruthy()
  expect(screen.queryByDisplayValue('Private change')).toBeNull()
  cleanup()
  const { published } = editingFixture()
  await screen.findByDisplayValue('Private change')
  fireEvent.click(screen.getByRole('button', { name: messages['edit.save'] }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(published).toEqual([
    expect.objectContaining({ expected_user_id: 'editor', proposed: { title: 'Private change' } })
  ])
  cleanup()
  editingFixture()
  await screen.findByRole('button', { name: messages['edit.open'] })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: messages['edit.keep'] })).toBeNull()
})

it('does not offer an expired copy when revisiting a page', async () => {
  editingFixture()
  fireEvent.click(await screen.findByRole('button', { name: messages['edit.open'] }))
  const title = await screen.findByRole('textbox', { name: messages['edit.title'] })
  fireEvent.change(title, { target: { value: 'Old draft' } })
  await screen.findByRole('button', { name: messages['edit.later'] })
  cleanup()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 86400000)
  try {
    renderDetail()
    fireEvent.click(await screen.findByRole('button', { name: messages['edit.open'] }))
    expect(await screen.findByDisplayValue('Original title')).toBeTruthy()
    expect(screen.queryByRole('button', { name: messages['edit.keep'] })).toBeNull()
  } finally {
    clock.mockRestore()
  }
})

it('keeps editing and publishing available if local storage is full', async () => {
  const { published } = editingFixture()
  fireEvent.click(await screen.findByRole('button', { name: messages['edit.open'] }))
  const dialog = within(await screen.findByRole('dialog'))
  const storage = window.localStorage
  vi.stubGlobal('localStorage', {
    getItem: storage.getItem.bind(storage),
    setItem() {
      throw new DOMException('full', 'QuotaExceededError')
    }
  })
  try {
    fireEvent.change(dialog.getByRole('textbox', { name: messages['edit.title'] }), {
      target: { value: 'Still editable' }
    })
    expect(dialog.queryByRole('button', { name: messages['edit.later'] })).toBeNull()
    fireEvent.click(dialog.getByRole('button', { name: messages['edit.save'] }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(published).toEqual([expect.objectContaining({ proposed: { title: 'Still editable' } })])
  } finally {
    vi.stubGlobal('localStorage', storage)
  }
})

it('keeps my text on conflict and preserves a remote title when continuing from the latest revision', async () => {
  const { published, conflict } = editingFixture()
  fireEvent.click(await screen.findByRole('button', { name: messages['edit.open'] }))
  const dialog = within(await screen.findByRole('dialog'))
  const publish = () => dialog.getByRole('button', { name: messages['edit.save'] })
  expect(publish()).toHaveProperty('disabled', true)
  const body = dialog.getByRole('textbox', { name: messages['edit.body'] })
  fireEvent.change(body, { target: { value: 'Local edit' } })
  conflict()
  fireEvent.click(publish())
  const useLatest = await dialog.findByRole('button', {
    name: messages['edit.useLatest'].replace('{rev}', '2')
  })
  expect(await dialog.findByText(/Concurrent edit/)).toBeTruthy()
  expect(publish()).toHaveProperty('disabled', true)
  await waitFor(() => expect(useLatest).toHaveProperty('disabled', false))
  fireEvent.click(useLatest)
  expect(dialog.getByDisplayValue('New title')).toBeTruthy()
  const inputTab = dialog.queryByText(messages['edit.input'])
  if (inputTab) fireEvent.click(inputTab)
  expect(dialog.getByDisplayValue('Local edit')).toBeTruthy()
  fireEvent.change(dialog.getByRole('textbox', { name: messages['edit.body'] }), {
    target: { value: 'Concurrent edit and local edit' }
  })
  fireEvent.click(publish())
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(await screen.findByText('Concurrent edit and local edit')).toBeTruthy()
  expect(published).toEqual([
    expect.objectContaining({
      op: 'update',
      decide: 'approve',
      base_rev: 2,
      target_page_id: pageAt(1, 'active').id,
      proposed: { body: 'Concurrent edit and local edit' }
    })
  ])
})

it('keeps edits when cancelling discard and prevents an empty title', async () => {
  const { published } = editingFixture()
  fireEvent.click(await screen.findByRole('button', { name: messages['edit.open'] }))
  const dialog = within(await screen.findByRole('dialog'))
  const title = dialog.getByRole('textbox', { name: messages['edit.title'] })
  fireEvent.change(title, { target: { value: '  ' } })
  expect(dialog.getByRole('button', { name: messages['edit.save'] })).toHaveProperty(
    'disabled',
    true
  )
  fireEvent.change(title, { target: { value: 'Title to keep' } })
  fireEvent.click(dialog.getByRole('button', { name: /取\s*消/ }))
  fireEvent.click(await screen.findByRole('button', { name: messages['edit.keep'] }))
  expect(dialog.getByDisplayValue('Title to keep')).toBeTruthy()
  fireEvent.click(dialog.getByRole('button', { name: messages['edit.save'] }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(published).toEqual([expect.objectContaining({ proposed: { title: 'Title to keep' } })])
  expect(await screen.findByText('Original text')).toBeTruthy()
})

it.each([
  ['read', 'active'],
  ['write', 'archived']
])('keeps %s / %s pages read-only for content', async (access, status) => {
  editingFixture(access, status)
  expect(await screen.findByText('Original text')).toBeTruthy()
  expect(screen.queryByRole('button', { name: messages['edit.open'] })).toBeNull()
})

it('recovers a lost publication receipt without publishing the same change twice', async () => {
  let receipt: string | undefined
  const page = pageAt(1, 'active')
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/auth/me') return ok({ id: 'editor', username: 'reader' })
    if (path === '/v1/page/get') return ok(page)
    if (path === '/v1/page/related') return ok({ items: [] })
    if (path === '/v1/space/list')
      return ok({ items: [{ space: 'global', access: 'write' }], total: 1 })
    if (path !== '/v1/draft/submit') throw new Error(path)
    const { idempotency_key, proposed } = JSON.parse(String(init.body))
    if (!receipt) {
      receipt = idempotency_key
      Object.assign(page, proposed, { rev: 2 })
      throw new Error('Response lost after publication')
    }
    if (idempotency_key !== receipt)
      return Response.json({ code: 409, message: 'Version conflict' }, { status: 409 })
    return ok({ draft_id: 'first-publication' })
  })
  renderDetail()
  fireEvent.click(await screen.findByRole('button', { name: messages['edit.open'] }))
  const dialog = within(await screen.findByRole('dialog'))
  fireEvent.change(dialog.getByRole('textbox', { name: messages['edit.body'] }), {
    target: { value: 'Saved once' }
  })
  const publish = dialog.getByRole('button', { name: messages['edit.save'] })
  fireEvent.click(publish)
  await dialog.findByRole('alert')
  expect(dialog.getByDisplayValue('Saved once')).toBeTruthy()
  fireEvent.click(publish)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(await screen.findByText('Saved once')).toBeTruthy()
})
