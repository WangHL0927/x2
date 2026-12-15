import { MessageChannel } from 'node:worker_threads'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
