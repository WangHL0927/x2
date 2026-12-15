import { expect, it } from 'vitest'
import type { ConversationMessage } from '@/api/types/agent'
import { conversationRetrieval } from '@/pages/Chat/sources'

const first = {
  id: '00000000-0000-4000-8000-000000000001',
  title: 'Page one',
  rev: 1,
  space: 'personal'
}
const second = { ...first, id: '00000000-0000-4000-8000-000000000002', title: 'Page two' }
const third = { ...first, id: '00000000-0000-4000-8000-000000000003', title: 'Page three' }

function transcript() {
  const messages: ConversationMessage[] = []
  function append(runId: string, data: Partial<ConversationMessage>) {
    const seq = messages.length + 1
    messages.push({
      id: `message-${seq}`,
      conversation_id: 'conversation',
      run_id: runId,
      seq,
      role: 'assistant',
      content: null,
      tool_calls: null,
      tool_call_id: null,
      created_at: '2026-12-15T00:00:00Z',
      ...data
    })
  }
  function call(runId: string, name: string) {
    append(runId, {
      tool_calls: [{ id: 'call-1', name, arguments: JSON.stringify({ id: first.id }) }]
    })
  }
  function tool(runId: string, content: string) {
    append(runId, { role: 'tool', tool_call_id: 'call-1', content })
  }
  function exchange(runId: string, name: string, result: unknown) {
    call(runId, name)
    tool(runId, JSON.stringify(result))
  }
  return { messages, append, call, tool, exchange }
}

it('lists successful reads ahead of matches and keeps the latest read for each page in each run', () => {
  const { messages, exchange } = transcript()
  const excerpt = '记📘'.repeat(110)
  const rev2 = { ...second, title: 'Revised page two', rev: 2 }
  exchange('run-1', 'query', {
    pinned: [{ ...first, snippet: 'Pinned match' }],
    hits: [{ ...second, snippet: 'Regular match' }]
  })
  exchange('run-1', 'read', { ...second, body: 'Old body', next_offset: null })
  exchange('run-1', 'read', { ...rev2, body: `${excerpt}Extra`, next_offset: 225 })
  exchange('run-1', 'read', { ...third, body: 'Direct read', next_offset: null })
  exchange('run-1', 'query', {
    pinned: [],
    hits: [{ ...second, rev: 3, snippet: 'Match at a newer revision' }]
  })
  exchange('run-2', 'query', { pinned: [], hits: [{ ...second, snippet: 'Match in a later run' }] })

  const { sources, steps } = conversationRetrieval(messages)
  expect(steps.get('run-1')?.some((step) => step.name === 'read' && step.result)).toBe(true)
  expect(sources.get('run-1')).toEqual([
    { ...rev2, kind: 'read', excerpt },
    { ...third, kind: 'read', excerpt: 'Direct read' },
    { ...first, kind: 'match', excerpt: 'Pinned match' }
  ])
  expect(sources.get('run-2')).toEqual([
    { ...second, kind: 'match', excerpt: 'Match in a later run' }
  ])
})

it('requires a matching read result that contains page text and valid page metadata', () => {
  const { messages, append, call, tool, exchange } = transcript()
  const read = { ...first, body: 'Page body', next_offset: null }
  exchange('run-1', 'query', {
    pinned: [],
    hits: [
      { ...first, snippet: 'Match only' },
      { ...second, id: '../account', snippet: 'Invalid' }
    ]
  })
  append('run-1', { content: `[Claimed read](/memory/${first.id})` })
  exchange('run-1', 'read', { error: { reason: 'not_found' } })
  exchange('run-1', 'read', { ...read, body: '' })
  exchange('run-1', 'read', { ...read, rev: '2' })
  exchange('run-1', 'read', { ...read, next_offset: -1 })
  exchange('run-1', 'other_tool', read)
  call('run-1', 'read')
  tool('run-1', '{malformed')
  call('run-1', 'read')
  tool('run-2', JSON.stringify(read))

  expect([...conversationRetrieval(messages).sources]).toEqual([
    ['run-1', [{ ...first, kind: 'match', excerpt: 'Match only' }]]
  ])
})
