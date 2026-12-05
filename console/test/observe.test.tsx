import { MessageChannel } from 'node:worker_threads'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { App, ConfigProvider } from 'antd'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import type { Status } from '@/api/types'
import messages from '@/locales/zh-CN'
import Models from '@/pages/Observe/Models'

vi.mock('@umijs/max', async () => ({
  useSearchParams: (await import('react-router-dom')).useSearchParams,
  useIntl: () => ({
    formatMessage: ({ id }: { id: keyof typeof messages }, values: Record<string, unknown> = {}) =>
      messages[id].replace(/\{(\w+)\}/g, (_, key: string) => String(values[key])),
    formatNumber: String
  })
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function Address() {
  const { pathname, search } = useLocation()
  return <output aria-label="URL">{pathname + search}</output>
}

function mount(entry: string) {
  vi.stubGlobal('MessageChannel', MessageChannel)
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ConfigProvider theme={{ token: { motion: false } }}>
        <App>
          <MemoryRouter initialEntries={[entry]}>
            <Models />
            <Address />
          </MemoryRouter>
        </App>
      </ConfigProvider>
    </QueryClientProvider>
  )
}

function observeRangeRequests() {
  const status: Status<'usage'> = {
    notices: [],
    sections: { usage: { bucket: 'hour', series: [] } }
  }
  const request: { current?: { from: string; to: string } } = {}
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      if (path !== '/v1/status/get') throw new Error(path)
      const { from, to } = JSON.parse(String(init.body))
      request.current = { from, to }
      return Response.json({ code: 0, result: status })
    })
  )
  return request
}

const start = '/observe/models'
const latest = '2026-03-08T11:15:00.000Z'

it('restores the requested observation time range when the shared URL is reopened', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(latest))
  const request = observeRangeRequests()
  const { unmount } = mount(start)
  fireEvent.click(screen.getByRole('button', { name: messages['datetime.quick.2d'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: messages['datetime.quick.24h'] }))

  const expected = { from: '2026-03-07T11:15:00.000Z', to: latest }
  await waitFor(() => expect(request.current).toEqual(expected))
  const shared = screen.getByLabelText('URL').textContent ?? ''
  unmount()

  request.current = undefined
  vi.setSystemTime(new Date('2026-03-10T11:15:00.000Z'))
  mount(shared)
  await waitFor(() => expect(request.current).toEqual(expected))
})

it('blocks an invalid absolute time and applies the corrected endpoints', async () => {
  const request = observeRangeRequests()
  const initial = { from: '2026-03-06T11:15:00.000Z', to: latest }
  mount(`${start}?${new URLSearchParams({ ...initial, range: '2d' })}`)
  await waitFor(() => expect(request.current).toEqual(initial))

  fireEvent.click(screen.getByRole('button', { name: messages['datetime.quick.2d'] }))
  const from = await screen.findByRole('textbox', { name: messages['datetime.from'] })
  const to = screen.getByRole('textbox', { name: messages['datetime.to'] })
  const apply = screen.getByRole('button', { name: /应\s*用/ })
  fireEvent.change(from, { target: { value: '2026-02-31 09:00:00' } })
  expect(apply).toHaveProperty('disabled', true)
  fireEvent.click(apply)
  expect(request.current).toEqual(initial)

  fireEvent.change(from, { target: { value: '2026-03-09 09:00:00' } })
  fireEvent.change(to, { target: { value: '2026-03-09 11:00:00' } })
  fireEvent.click(apply)
  await waitFor(() =>
    expect(request.current).toEqual({
      from: new Date(2026, 2, 9, 9).toISOString(),
      to: new Date(2026, 2, 9, 11).toISOString()
    })
  )
})
