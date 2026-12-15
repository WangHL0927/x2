import { useQuery } from '@tanstack/react-query'
import { ApiError, post, postResponse, ResponseFormatError } from './client'
import type { Agent, List } from './types'
import type {
  BuiltinConversation,
  BuiltinConversationItem,
  Conversation,
  ConversationEvent,
  ConversationList
} from './types/agent'

export function useAgents() {
  return useQuery({
    queryKey: ['agents'],
    queryFn: ({ signal }) =>
      post<List<Agent>>('/agent/list', {}, signal).then(({ result }) => result.items)
  })
}

export async function listConversations(cursor: string | null, signal: AbortSignal, q?: string) {
  return (
    await post<ConversationList>(
      '/conversation/list',
      { cursor: cursor ?? undefined, q: q || undefined },
      signal
    )
  ).result
}

export async function getConversation(id: string, signal: AbortSignal) {
  return (await post<Conversation>('/conversation/get', { id }, signal)).result
}

export function renameConversation(id: string, title: string) {
  return post<null>('/conversation/rename', { id, title })
}

export function archiveConversation(id: string) {
  return post<null>('/conversation/archive', { id })
}

export async function* sendConversation(
  body: { conversation_id?: string; content: string; timezone?: string },
  signal: AbortSignal
): AsyncGenerator<ConversationEvent> {
  const response = await postResponse('/conversation/send', body, signal, 'text/event-stream')
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new ApiError(payload?.message ?? '', response.status, payload?.code, payload?.details)
  }
  if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    throw new ResponseFormatError()
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) throw new ResponseFormatError()
      buffer += decoder.decode(value, { stream: true })
      let boundary = buffer.indexOf('\n\n')
      while (boundary >= 0) {
        const [event, data] = buffer.slice(0, boundary).split('\n')
        buffer = buffer.slice(boundary + 2)
        boundary = buffer.indexOf('\n\n')
        if (!event.startsWith('event: ') || !data?.startsWith('data: ')) {
          throw new ResponseFormatError()
        }
        const item = { type: event.slice(7), data: JSON.parse(data.slice(6)) } as ConversationEvent
        yield item
        if (item.type === 'done' || item.type === 'error') return
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export async function getBuiltinConversation(id: string, signal: AbortSignal) {
  return (await post<BuiltinConversation>('/conversation/agent-get', { id }, signal)).result
}

export async function conversationByDraft(draft_id: string, signal: AbortSignal) {
  return (await post<{ id: string } | null>('/conversation/by-draft', { draft_id }, signal)).result
}

export async function listBuiltinConversations(
  agent_id: string,
  page: number,
  rows: number,
  signal: AbortSignal
) {
  return (
    await post<{ items: BuiltinConversationItem[]; total: number }>(
      '/conversation/agent-list',
      { agent_id, page, rows },
      signal
    )
  ).result
}
