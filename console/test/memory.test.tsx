import { MessageChannel } from 'node:worker_threads'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { Grid } from 'antd'
import { MemoryRouter, useLocation, useNavigationType } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import type { Hit } from '@/api/types'
import messages from '@/locales/zh-CN'
import Memory from '@/pages/Memory'
import { draftStatusFixture } from './status-fixture'

vi.mock('@umijs/max', async () => ({
  Link: (await import('react-router-dom')).Link,
  useSearchParams: (await import('react-router-dom')).useSearchParams,
  useIntl: () => ({
    formatMessage: ({ id }: { id: keyof typeof messages }, values: Record<string, unknown> = {}) =>
      messages[id].replace(/\{(\w+)\}/g, (_, key: string) => String(values[key])),
    formatDate: (value: string) => value,
    formatTime: () => '10:03'
  })
}))

afterEach(cleanup)

const LocationProbe: React.FC = () => (
  <output>
    {useNavigationType()} {useLocation().search}
  </output>
)

function mountMemory(url: string) {
  vi.stubGlobal('MessageChannel', MessageChannel)
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[url]}>
        <Memory />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

const hit = (space: string, title: string, projects: string[]): Hit => ({
  id: space,
  rev: 1,
  space,
  projects,
  title,
  kind: 'knowledge',
  snippet: '测试正文',
  tags: [],
  change: 'created',
  absorbed_count: 0,
  updated_at: '2026-11-17',
  has_negative_feedback: false
})

it.each([25, 0])('replaces an out-of-range page when there are %i results', async (total) => {
  const lastPage = total ? 3 : 1
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, options: RequestInit) => {
      if (path === '/v1/space/list' || path === '/v1/project/list') {
        return Response.json({ code: 0, result: { items: [], total: 0 } })
      }
      if (path === '/v1/status/get') return Response.json({ code: 0, result: draftStatusFixture() })
      if (path !== '/v1/memory/query') throw new Error(path)
      const { page, rows } = JSON.parse(String(options.body))
      return Response.json({
        code: 0,
        result: {
          pinned: [],
          total: rows === 1 ? 0 : total,
          hits: rows !== 1 && total && page === lastPage ? [hit('global', '末页记忆', [])] : []
        }
      })
    })
  )
  mountMemory('/memory?q=x2&rows=10&page=99')
  await waitFor(() => {
    const search = screen.getByRole('status').textContent?.split('?')[1]
    const params = new URLSearchParams(search)
    expect(params.get('page')).toBe(String(lastPage))
  })
  if (total) {
    await screen.findByRole('link', { name: '末页记忆' })
  } else {
    await screen.findByText(messages['memory.noResults'])
  }
})

it('synchronizes the memory review filter with the URL', async () => {
  const queries: object[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      let result: unknown
      if (path === '/v1/status/get') {
        const status = draftStatusFixture()
        status.notices.push({ type: 'pages_needs_review', count: 1 })
        result = status
      } else if (path === '/v1/memory/query') {
        const body = JSON.parse(String(init.body))
        if (body.rows !== 1) queries.push(body)
        const hits = body.needs_review
          ? [{ ...hit('global', '要复核的记忆', []), id: 'review' }]
          : [
              {
                ...hit('global', '合并后的记忆', ['x2']),
                id: 'merged',
                change: 'updated',
                absorbed_count: 2,
                updated_at: '2026-11-18'
              },
              { ...hit('global', '最近新增的记忆', []), id: 'created' }
            ]
        result = {
          total: hits.length,
          hits
        }
      } else result = { items: [], total: 0 }
      return Response.json({ code: 0, result })
    })
  )

  mountMemory('/memory')
  const viewQuery = { page: 1, rows: 20, q: '', sort: 'updated' }
  await screen.findByRole('link', { name: '合并后的记忆' })
  expect(queries.at(-1)).toEqual(viewQuery)
  expect(screen.getByRole('status').textContent).toBe('POP ')

  fireEvent.click(await screen.findByRole('switch', { name: '待复核 1' }))
  const flagged = await screen.findByRole('link', { name: '要复核的记忆' })
  expect(screen.getByRole('status').textContent).toContain('?review=1')
  expect(flagged.getAttribute('href')).toBe('/memory/review?from=review%3D1%26page%3D1')
  expect(queries.at(-1)).toEqual({ ...viewQuery, needs_review: true })

  fireEvent.click(screen.getByRole('switch', { name: '待复核 1' }))
  await screen.findByRole('link', { name: '合并后的记忆' })
  expect(screen.getByRole('status').textContent).toContain('?page=1')
})

it('reads the focused result, keeps batch choices while moving, and returns to the filtered result', async () => {
  const breakpoint = vi
    .spyOn(Grid, 'useBreakpoint')
    .mockReturnValue({ sm: true, lg: true, xl: true })
  try {
    const hits = [
      { ...hit('global', 'First entry', []), id: 'first' },
      { ...hit('global', 'Second entry', []), id: 'second' }
    ]
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      const selected = hits.find((item) => item.id === body.id)
      const result =
        path === '/v1/status/get'
          ? draftStatusFixture()
          : path === '/v1/space/list'
            ? { items: [{ space: 'global', access: 'write', page_count: 2 }], total: 1 }
            : path === '/v1/memory/query'
              ? { hits, total: 2, pinned: [] }
              : path === '/v1/page/get'
                ? { ...selected, body: `Content ${body.id}`, next_offset: null, status: 'active' }
                : { items: [], total: 0 }
      return Response.json({ code: 0, result })
    })
    mountMemory('/memory?kind=knowledge&preview=second')
    await screen.findByText('Content second')
    const checkbox = screen.getByRole('checkbox', { name: /First entry/ })
    fireEvent.click(checkbox)
    fireEvent.keyDown(screen.getByRole('link', { name: 'Second entry' }), { key: 'ArrowUp' })
    await screen.findByText('Content first')
    expect(screen.getByRole('link', { name: 'First entry' })).toBe(document.activeElement)
    expect(checkbox).toHaveProperty('checked', true)
    const href = screen
      .getByRole('link', { name: messages['memory.openPage'] })
      .getAttribute('href')
    expect(new URL(href ?? '', location.origin).searchParams.get('from')).toBe(
      'kind=knowledge&preview=first'
    )
    fireEvent.click(screen.getByRole('button', { name: messages['memory.next'] }))
    await screen.findByText('Content second')
    expect(screen.queryByText('Content first')).toBeNull()
    expect(checkbox).toHaveProperty('checked', true)
  } finally {
    breakpoint.mockRestore()
  }
})

function searchLibrary(url: string) {
  const tasks: unknown[] = []
  const queries: { q: string; kind?: string }[] = []
  const hits = ['Release [v1]', 'Release plans', 'Notes', 'Other space'].map((title, i) => ({
    ...hit(i === 3 ? 'team:second' : 'global', title, []),
    id: String(i),
    snippet: 'Details for **[V1]**'
  }))
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    function ok(result: unknown) {
      return Response.json({ code: 0, result })
    }
    if (path === '/v1/status/get') return ok(draftStatusFixture())
    if (path === '/v1/space/list')
      return ok({
        items: ['global', 'team:second'].map((space) => ({
          space,
          access: 'write',
          page_count: 3
        })),
        total: 2
      })
    if (path === '/v1/memory/query') {
      queries.push(body)
      return ok(
        body.kind ? { hits: [], pinned: [], total: 0 } : { hits, pinned: [], total: hits.length }
      )
    }
    if (path === '/v1/page/get')
      return ok({
        ...hits[Number(body.id)],
        body: `Content ${body.id}`,
        next_offset: null,
        status: 'active'
      })
    if (path === '/v1/task/create') {
      tasks.push(body)
      if (tasks.length === 1)
        return Response.json(
          { code: 40017, message: 'conflict', details: { reason: 'task_overlap' } },
          { status: 409 }
        )
      return ok({ id: 'queued-task' })
    }
    return ok({ items: [], total: 0 })
  })
  mountMemory(url)
  return { tasks, queries }
}

it('keeps the literal search term when broadening an empty result and marks matching text', async () => {
  const { queries } = searchLibrary('/memory?q=%5Bv1%5D&kind=fragment')
  fireEvent.click(await screen.findByRole('button', { name: messages['memory.broaden'] }))
  const result = await screen.findByRole('link', { name: 'Release [v1]' })
  expect(queries.at(-1)?.q).toBe('[v1]')
  expect(queries.at(-1)?.kind).toBeUndefined()
  expect(within(result).getByText('[v1]', { selector: 'mark' })).toBeTruthy()
  expect(screen.getAllByText('[V1]', { selector: 'mark' })).toHaveLength(4)
})

it('reviews all choices before queueing, preserves them on conflict and submits only the remaining pages', async () => {
  const { tasks } = searchLibrary('/memory')
  for (const name of [/Release .*v1/, /Release plans/, /Notes/]) {
    fireEvent.click(await screen.findByRole('checkbox', { name }))
  }
  expect(screen.getByRole('checkbox', { name: /Other space/ })).toHaveProperty('disabled', true)
  const review = () =>
    fireEvent.click(screen.getByRole('button', { name: messages['memory.reviewSelection'] }))
  review()
  const dialog = within(await screen.findByRole('dialog'))
  await dialog.findByText('Content 0')
  await dialog.findByText('Content 1')
  fireEvent.click(dialog.getByRole('button', { name: messages['memory.return'] }))
  expect(tasks).toHaveLength(0)
  review()
  const submit = () =>
    fireEvent.click(screen.getByRole('button', { name: messages['memory.queue'] }))
  submit()
  const conflict = `HTTP 409 · ${messages['task.overlap']}`
  await screen.findByText(conflict)
  expect(tasks).toEqual([{ kind: 'consolidate', page_ids: ['0', '1', '2'], return_id: true }])
  fireEvent.click(screen.getByLabelText('移除《Release plans》'))
  await screen.findByText('Content 2')
  expect(screen.queryByText(conflict)).toBeNull()
  submit()
  expect(
    (await screen.findByRole('link', { name: messages['task.view'] })).getAttribute('href')
  ).toBe('/tasks?id=queued-task')
  expect(tasks.at(-1)).toEqual({ kind: 'consolidate', page_ids: ['0', '2'], return_id: true })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('checkbox', { name: /Notes/ })).toHaveProperty('checked', false)
})
