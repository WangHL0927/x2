import { MessageChannel } from 'node:worker_threads'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { App } from 'antd'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import type { Conversation, ConversationEvent, ConversationList } from '@/api/types/agent'
import messages from '@/locales/zh-CN'
import Chat from '@/pages/Chat'

const labels: Record<string, string> = messages

vi.mock('@umijs/max', async () => ({
  ...(await import('react-router-dom')),
  useIntl: () => ({ formatMessage: ({ id }: { id: string }) => labels[id] ?? id })
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const at = '2026-12-01T00:00:00Z'
const first = '11111111-1111-4111-8111-111111111111'
const second = '22222222-2222-4222-8222-222222222222'
const runId = '33333333-3333-4333-8333-333333333333'
const input = () => screen.getByPlaceholderText<HTMLInputElement>(messages['chat.placeholder'])

function conversation(id: string, title: string): Conversation {
  return {
    id,
    title,
    title_source: 'auto',
    archived_at: null,
    summary_seq: 0,
    created_at: at,
    updated_at: at,
    messages: [],
    runs: []
  }
}

function run(detail: Conversation, content: string): Extract<ConversationEvent, { type: 'run' }> {
  return {
    type: 'run',
    data: {
      run_id: runId,
      conversation_id: detail.id,
      title: detail.title,
      user_message: {
        id: '44444444-4444-4444-8444-444444444444',
        conversation_id: detail.id,
        run_id: runId,
        seq: 1,
        role: 'user',
        content,
        tool_calls: null,
        tool_call_id: null,
        created_at: at
      }
    }
  }
}

function stream(...events: ConversationEvent[]) {
  return new Response(
    events.map(({ type, data }) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`).join(''),
    { headers: { 'Content-Type': 'text/event-stream' } }
  )
}

const ok = (result: Conversation | ConversationList) =>
  Response.json({ code: 0, message: 'ok', result })

function HistoryControls() {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  return (
    <>
      <button type="button" onClick={() => navigate(-1)}>
        Back
      </button>
      <button type="button" onClick={() => navigate(1)}>
        Forward
      </button>
      <button type="button" onClick={() => navigate('/memory')}>
        Library fixture
      </button>
      <button
        type="button"
        onClick={() => navigate('/chat', { state: { memory: { pageId: first, title: 'Topic' } } })}
      >
        Ask from page
      </button>
      <button type="button" onClick={() => navigate('/chat')}>
        Blank chat
      </button>
      <output aria-label="Location">{pathname}</output>
    </>
  )
}

function page(path: string, fetch: (url: string, init: RequestInit) => Response) {
  vi.stubGlobal('MessageChannel', MessageChannel)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => fetch(url, init))
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <App>
          <Routes>
            <Route path="/memory" element={null} />
            <Route path="/chat" element={<Chat />}>
              <Route path=":id" element={null} />
            </Route>
          </Routes>
          <HistoryControls />
        </App>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

function edit(text: string) {
  fireEvent.change(input(), { target: { value: text } })
}

function send() {
  fireEvent.keyDown(input(), { key: 'Enter', code: 'Enter' })
}

function openConversations() {
  const drawer = screen.queryByRole('button', { name: messages['chat.conversations'] })
  if (drawer) fireEvent.click(drawer)
}

it('preserves an unsent new conversation when asking from a memory', async () => {
  page('/chat', () => ok({ items: [], next_cursor: null }))
  await screen.findByPlaceholderText(messages['chat.placeholder'])
  edit('Unsent personal question')
  fireEvent.click(screen.getByText('Library fixture'))
  fireEvent.click(screen.getByText('Ask from page'))
  await waitFor(() => expect(input().value).not.toBe('Unsent personal question'))
  edit('Question about this memory')
  fireEvent.click(screen.getByText('Library fixture'))
  fireEvent.click(screen.getByText('Blank chat'))
  await waitFor(() => expect(input().value).toBe('Unsent personal question'))
})

it('keeps each conversation draft through back and forward and sends it to the current conversation', async () => {
  const a = conversation(first, '会话 A')
  const b = conversation(second, '会话 B')
  a.messages = [run(a, 'A 独有的问题').data.user_message]
  b.messages = [run(b, 'B 独有的问题').data.user_message]
  const sent: unknown[] = []
  page(`/chat/${first}`, (url, init) => {
    if (url === '/v1/conversation/list') return ok({ items: [a, b], next_cursor: null })
    const body = JSON.parse(String(init.body))
    if (url === '/v1/conversation/get') return ok(body.id === first ? a : b)
    if (url === '/v1/conversation/send') {
      sent.push(body)
      const detail = body.conversation_id === first ? a : b
      const started = run(detail, body.content)
      detail.messages.push({ ...started.data.user_message, id: 'another-user', seq: 2 })
      return stream(started, { type: 'done', data: { run_id: runId } })
    }
    throw new Error(`Unexpected request ${url}`)
  })

  await waitFor(() => expect(input().disabled).toBe(false))
  edit('A 的草稿')
  openConversations()
  fireEvent.click(await screen.findByText(b.title))
  await waitFor(() => expect(input().disabled).toBe(false))
  expect(input().value).toBe('')
  expect(await screen.findByText('B 独有的问题')).toBeTruthy()
  expect(screen.queryByText('A 独有的问题')).toBeNull()
  edit('B 的草稿')

  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(screen.getByLabelText('Location').textContent).toBe(`/chat/${first}`)
  expect(input().value).toBe('A 的草稿')
  expect(await screen.findByText('A 独有的问题')).toBeTruthy()
  expect(screen.queryByText('B 独有的问题')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Forward' }))
  expect(screen.getByLabelText('Location').textContent).toBe(`/chat/${second}`)
  expect(input().value).toBe('B 的草稿')

  send()
  expect(await screen.findByText('B 的草稿')).toBeTruthy()
  expect(sent).toEqual([expect.objectContaining({ conversation_id: second, content: 'B 的草稿' })])
})

it('keeps an unconfirmed message and refreshes the list when the connection ends before run', async () => {
  const saved = conversation(first, '服务端已收到的问题')
  const existing = conversation(second, '已有会话')
  let committed = false
  const sent: unknown[] = []
  page('/chat', (url, init) => {
    if (url === '/v1/conversation/list') {
      return ok({ items: committed ? [saved, existing] : [existing], next_cursor: null })
    }
    if (url === '/v1/conversation/send') {
      committed = true
      sent.push(JSON.parse(String(init.body)))
      return stream()
    }
    throw new Error(`Unexpected request ${url}`)
  })

  openConversations()
  expect(await screen.findByText(existing.title)).toBeTruthy()
  expect(screen.queryByText(saved.title)).toBeNull()
  const question = '连接断开前提交的问题'
  edit(question)
  send()

  expect(await screen.findByText(messages['chat.deliveryUnknown'])).toBeTruthy()
  expect(input().value).toBe(question)
  expect(await screen.findByText(saved.title)).toBeTruthy()
  expect(sent).toEqual([expect.objectContaining({ content: question })])
})

it('reconciles a confirmed run with the saved cancelled status after the stream ends', async () => {
  const detail = conversation(first, '已收到的问题')
  const started = run(detail, '已收到但未答完的问题')
  const savedReply = '从服务器恢复的已保存回复'
  detail.messages = [
    started.data.user_message,
    {
      ...started.data.user_message,
      id: '55555555-5555-4555-8555-555555555555',
      seq: 2,
      role: 'assistant',
      content: savedReply
    }
  ]
  detail.runs = [{ id: runId, status: 'cancelled', error: null, started_at: at, finished_at: at }]
  page('/chat', (url) => {
    if (url === '/v1/conversation/list') return ok({ items: [detail], next_cursor: null })
    if (url === '/v1/conversation/get') return ok(detail)
    if (url === '/v1/conversation/send')
      return stream(started, { type: 'delta', data: { text: '未保存的增量' } })
    throw new Error(`Unexpected request ${url}`)
  })

  edit(started.data.user_message.content ?? '')
  send()

  expect(await screen.findByText(savedReply)).toBeTruthy()
  expect(screen.getByLabelText('Location').textContent).toBe(`/chat/${first}`)
  expect(screen.queryByText('未保存的增量')).toBeNull()
  expect(await screen.findByText(messages['chat.cancelled'])).toBeTruthy()
})

it('shows an archived conversation as readable without a sender', async () => {
  const detail = conversation(first, '已存档会话')
  detail.archived_at = at
  detail.messages = [run(detail, '仍可阅读的问题').data.user_message]
  page(`/chat/${first}`, (url) => {
    if (url === '/v1/conversation/list') return ok({ items: [], next_cursor: null })
    if (url === '/v1/conversation/get') return ok(detail)
    throw new Error(`Unexpected request ${url}`)
  })

  expect(await screen.findByText('仍可阅读的问题')).toBeTruthy()
  expect(screen.queryByPlaceholderText(messages['chat.placeholder'])).toBeNull()
  expect(screen.getByText(messages['chat.archived'])).toBeTruthy()
})

it('explains the message limit and keeps long input editable without sending', async () => {
  const calls: string[] = []
  page('/chat', (url) => {
    calls.push(url)
    return ok({ items: [], next_cursor: null })
  })
  const long = 'x'.repeat(20_001)
  edit(long)
  send()
  expect(await screen.findByText(messages['chat.tooLong'])).toBeTruthy()
  expect(input().value).toBe(long)
  expect(calls).not.toContain('/v1/conversation/send')
  edit(String.fromCodePoint(0x1f4d8).repeat(10_001))
  expect(screen.queryByText(messages['chat.tooLong'])).toBeNull()
})

it('keeps the composer disabled while an existing run is in progress', async () => {
  const detail = conversation(first, '生成中')
  detail.runs = [{ id: runId, status: 'running', error: null, started_at: at, finished_at: null }]
  page(`/chat/${first}`, (url) =>
    url === '/v1/conversation/get' ? ok(detail) : ok({ items: [detail], next_cursor: null })
  )
  expect(await screen.findByText(messages['chat.runInProgress'])).toBeTruthy()
  expect(input().disabled).toBe(true)
})

it('searches titles across history without resetting the active composer', async () => {
  const a = conversation(first, 'Current thread')
  const old = conversation(second, 'Older thread')
  page(`/chat/${first}`, (url, init) => {
    if (url === '/v1/conversation/get') return ok(a)
    if (url !== '/v1/conversation/list') throw new Error(url)
    const { q } = JSON.parse(String(init.body))
    return ok({ items: !q ? [a] : q === 'Older' ? [old] : [], next_cursor: null })
  })
  await waitFor(() => expect(input().disabled).toBe(false))
  edit('Unsaved text')
  openConversations()
  const field = await screen.findByRole('searchbox', { name: messages['chat.search'] })
  fireEvent.change(field, { target: { value: '  Older ' } })
  expect(await screen.findByText('Older thread')).toBeTruthy()
  fireEvent.change(field, { target: { value: 'Missing' } })
  expect(await screen.findByText(messages['chat.noResults'])).toBeTruthy()
  expect(input().value).toBe('Unsaved text')
  expect(screen.getByLabelText('Location').textContent).toBe(`/chat/${first}`)
})
