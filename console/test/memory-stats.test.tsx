import { MessageChannel } from 'node:worker_threads'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { App, ConfigProvider } from 'antd'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import type { Status } from '@/api/types'
import messages from '@/locales/zh-CN'
import MemoryStats from '@/pages/MemoryStats'

const umi = vi.hoisted(() => ({ push: vi.fn(), drag: [0, 0] as [number, number] }))

vi.mock('@umijs/max', async () => ({
  ...(await import('react-router-dom')),
  history: { push: umi.push },
  useIntl: () => ({
    formatMessage: ({ id }: { id: keyof typeof messages }, values: Record<string, unknown> = {}) =>
      messages[id].replace(/\{(\w+)\}/g, (_, key: string) => String(values[key])),
    formatNumber: String
  })
}))

// ECharts needs a canvas; the stand-in performs one drag across the chart's time axis.
vi.mock('@/components/EChart', async () => {
  const { createElement } = await import('react')
  return {
    default: ({ onBrush }: { onBrush?: (range: [number, number]) => void }) =>
      createElement('button', { type: 'button', onClick: () => onBrush?.(umi.drag) }, 'drag')
  }
})

afterEach(() => {
  cleanup()
  umi.push.mockReset()
})

const day = (date: number) => `2026-11-${date}T00:00:00.000Z`

function retrieval(query: string): Status<'retrieval'>['sections']['retrieval'] {
  return {
    bucket: 'day',
    counts: { zero_hit_queries: 1, useful_feedback: 0, irrelevant_feedback: 0 },
    series: [18, 19, 20].map((date) => ({
      t: day(date),
      queries: 1,
      zero_hit_rate: 1,
      helpful: 0,
      irrelevant: 0,
      degraded_rate: 0,
      latency_p50_ms: 1,
      latency_p95_ms: 1
    })),
    lists: { zero_hit_queries: [{ query, count: 1, last_at: day(20), sources: [] }] }
  }
}

it('scopes zero-hit queries and logs to a dragged period until cleared', async () => {
  vi.stubGlobal('MessageChannel', MessageChannel)
  const dragged: { current?: { from: string; to: string } } = {}
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      if (path !== '/v1/status/get') throw new Error(path)
      const { from, to, sections } = JSON.parse(String(init.body))
      const page: Status<'health' | 'retrieval'> = {
        notices: [],
        sections: {
          health: {
            bucket: 'day',
            counts: { untagged_pages: 0, pending_topics: 0, needs_review: 0, cold_pages: 0 },
            series: []
          },
          retrieval: retrieval('whole-range-query')
        }
      }
      if (sections.includes('health')) return Response.json({ code: 0, result: page })
      dragged.current = { from, to }
      const result = { notices: [], sections: { retrieval: retrieval('dragged-day-query') } }
      return Response.json({ code: 0, result })
    })
  )
  const whole = new URLSearchParams({ from: day(15), to: day(21) })
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ConfigProvider theme={{ token: { motion: false } }}>
        <App>
          <MemoryRouter initialEntries={[`/stats?${whole}`]}>
            <MemoryStats />
          </MemoryRouter>
        </App>
      </ConfigProvider>
    </QueryClientProvider>
  )

  fireEvent.click(await screen.findByRole('tab', { name: messages['status.retrieval'] }))
  await screen.findByText('whole-range-query')
  const hour = 3_600_000
  umi.drag = [Date.parse(day(19)) - hour, Date.parse(day(19)) + hour]
  fireEvent.click(screen.getAllByRole('button', { name: 'drag' })[0])

  await screen.findByText('dragged-day-query')
  expect(dragged.current).toEqual({ from: day(19), to: day(20) })
  fireEvent.click(screen.getByRole('button', { name: messages['status.searchLogs'] }))
  const logs = new URL(String(umi.push.mock.calls[0][0]), 'http://console.test')
  expect(logs.pathname).toBe('/observe/logs')
  expect(Object.fromEntries(logs.searchParams)).toEqual({
    stream: 'access',
    type: 'query',
    from: day(19),
    to: day(20)
  })

  fireEvent.click(screen.getByRole('button', { name: messages['status.clearSelection'] }))
  await waitFor(() => expect(screen.queryByText('dragged-day-query')).toBeNull())
  await screen.findByText('whole-range-query')
})
