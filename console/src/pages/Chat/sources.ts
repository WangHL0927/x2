import type { ConversationMessage } from '@/api/types/agent'

export type ChatSource = {
  id: string
  title: string
  rev: number
  space: string
  kind: 'read' | 'match'
  excerpt: string
}

const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function source(value: unknown, kind: ChatSource['kind']): ChatSource | undefined {
  if (!isRecord(value) || 'error' in value) return
  const { id, title, rev, space } = value
  if (
    typeof id !== 'string' ||
    !uuid.test(id) ||
    typeof title !== 'string' ||
    !title.trim() ||
    !isPositiveInteger(rev) ||
    typeof space !== 'string' ||
    !space.trim()
  ) {
    return
  }

  const excerpt = kind === 'read' ? value.body : value.snippet
  if (typeof excerpt !== 'string') return
  if (
    kind === 'read' &&
    (!excerpt.trim() || (value.next_offset !== null && !isPositiveInteger(value.next_offset)))
  ) {
    return
  }

  return {
    id: id.toLowerCase(),
    title,
    rev,
    space,
    kind,
    excerpt: kind === 'read' ? Array.from(excerpt.trim()).slice(0, 220).join('') : excerpt
  }
}

function toolSources(name: string, content: string): ChatSource[] {
  let result: unknown
  try {
    result = JSON.parse(content)
  } catch {
    return []
  }
  if (!isRecord(result) || 'error' in result) return []
  if (name === 'read') {
    const page = source(result, 'read')
    return page ? [page] : []
  }
  if (!Array.isArray(result.pinned) || !Array.isArray(result.hits)) return []
  return [...result.pinned, ...result.hits].flatMap((hit) => {
    const page = source(hit, 'match')
    return page ? [page] : []
  })
}

export type Step = { key: string; name: string; args: string; result?: string | null }

export function conversationRetrieval(messages: ConversationMessage[]) {
  const steps = new Map<string, Step[]>()
  const calls = new Map<string, Map<string, Step>>()
  const pages = new Map<string, Map<string, ChatSource>>()
  for (const message of messages) {
    const { run_id: runId, role, content, tool_calls: toolCalls, tool_call_id: callId } = message
    if (role === 'assistant') {
      const pending = new Map<string, Step>()
      calls.set(runId, pending)
      for (const call of toolCalls ?? []) {
        const step = { key: `${message.id}/${call.id}`, name: call.name, args: call.arguments }
        const list = steps.get(runId) ?? []
        list.push(step)
        steps.set(runId, list)
        pending.set(call.id, step)
      }
    }
    if (role !== 'tool' || !callId) continue

    const pending = calls.get(runId)
    const step = pending?.get(callId)
    if (!step) continue
    step.result = content
    const { name } = step
    pending?.delete(callId)
    if (!content || (name !== 'query' && name !== 'read')) continue

    for (const page of toolSources(name, content)) {
      let runPages = pages.get(runId)
      if (!runPages) {
        runPages = new Map()
        pages.set(runId, runPages)
      }
      if (page.kind === 'read' || !runPages.has(page.id)) runPages.set(page.id, page)
    }
  }

  const sources = new Map<string, ChatSource[]>(
    Array.from(pages, ([id, runPages]) => {
      const sources = [...runPages.values()]
      return [
        id,
        [
          ...sources.filter((page) => page.kind === 'read'),
          ...sources.filter((page) => page.kind === 'match')
        ]
      ]
    })
  )
  return { steps, sources }
}
