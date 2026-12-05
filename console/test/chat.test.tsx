import { MessageChannel } from 'node:worker_threads'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { App } from 'antd'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import type { ConversationEvent, ConversationMessage } from '@/api/types/agent'
import messages from '@/locales/zh-CN'
import Chat from '@/pages/Chat'

vi.mock('@umijs/max', async () => ({
  ...(await import('react-router-dom')),
  useIntl: () => ({ formatMessage: ({ id }: { id: keyof typeof messages }) => messages[id] })
}))

afterEach(cleanup)

const Location: React.FC = () => <output>{useLocation().pathname}</output>

it('sends a message, shows the reply and replaces the conversation URL', async () => {
  vi.stubGlobal('MessageChannel', MessageChannel)
  const id = 'conversation-id'
  const at = '2026-12-01T00:00:00Z'
  const user: ConversationMessage = {
    id: 'user-message',
    conversation_id: id,
    run_id: 'run-id',
    seq: 1,
    role: 'user',
    content: '查一下记忆',
    tool_calls: null,
    tool_call_id: null,
    created_at: at
  }
  const answer: ConversationMessage = {
    ...user,
    id: 'assistant-message',
    seq: 2,
    role: 'assistant',
    content: '找到了一条记忆'
  }
  const events: ConversationEvent[] = [
    {
      type: 'run',
      data: { run_id: 'run-id', conversation_id: id, title: '查一下记忆', user_message: user }
    },
    { type: 'delta', data: { text: '找到了一条' } },
    { type: 'message', data: answer }
  ]
  let finish = () => {}
  const envelope = (result: unknown) => Response.json({ code: 0, message: 'ok', result })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string) => {
      if (path === '/v1/conversation/send') {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              const encoder = new TextEncoder()
              for (const { type, data } of events) {
                controller.enqueue(
                  encoder.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`)
                )
              }
              finish = () => {
                controller.enqueue(encoder.encode('event: done\ndata: {"run_id":"run-id"}\n\n'))
                controller.close()
              }
            }
          }),
          { headers: { 'Content-Type': 'text/event-stream' } }
        )
      }
      if (path === '/v1/conversation/get') {
        return envelope({
          id,
          title: '查一下记忆',
          title_source: 'auto',
          summary_seq: 0,
          archived_at: null,
          created_at: at,
          updated_at: at,
          messages: [user, answer],
          runs: [
            { id: 'run-id', status: 'succeeded', error: null, started_at: at, finished_at: at }
          ]
        })
      }
      return envelope({ items: [], next_cursor: null })
    })
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/chat']}>
        <App>
          <Routes>
            <Route path="/chat" element={<Chat />}>
              <Route path=":id" />
            </Route>
          </Routes>
          <Location />
        </App>
      </MemoryRouter>
    </QueryClientProvider>
  )

  const sender = screen.getByRole('textbox')
  fireEvent.change(sender, { target: { value: user.content } })
  fireEvent.keyDown(sender, { key: 'Enter', code: 'Enter' })

  try {
    expect(await screen.findByText('找到了一条记忆')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe(`/chat/${id}`)
  } finally {
    await act(async () => finish())
  }
})
