import type { ErrorObject } from '@/api/client'
import type { BuiltinConversation, ConversationMessage } from '@/api/types/agent'

type Page = { id: string; title: string; body?: string; rev?: number }
type Document = { title?: string; body?: string }
type Vocabulary = { tag: string }[]

export type ReplayInput = {
  draft?: Document & { proposed?: Document }
  target?: (Document & { id?: string; rev?: number }) | string | null
  target_page_id?: string
  instruction?: string
  page?: Page
  pages?: Page[]
  related_pages?: Page[]
  original_pages?: Page[]
  tag_vocabulary?: Vocabulary
  tag_vocabularies?: Record<string, Vocabulary>
}

type ToolResult = Partial<Page> & {
  hits?: Page[]
  content?: string
  path?: string
  next_offset?: number | null
  error?: ErrorObject
}

type Outcome = 'approve' | 'reject' | 'merge' | 'revise' | 'no_change' | 'retire' | 'uncertain'
type Conclusion = {
  outcome?: Outcome | 'pending' | 'queued_human'
  modelOutcome?: Outcome
  reason?: string
  references: string[]
}
const reviewOutcome = {
  approved: 'approve',
  rejected: 'reject',
  merged: 'merge',
  pending: 'pending',
  queued_human: 'queued_human'
} as const
type CallArguments = {
  q?: string
  id?: string
  path?: string
  prefix?: string
  sections?: string[]
  offset?: number
  outcome?: string
  no_change?: boolean
  retire?: boolean
  reason?: string
  duplicate_of?: string
  conflicts_with?: string[]
  target_page_id?: string
}
export type ReplayCall = NonNullable<ConversationMessage['tool_calls']>[number] & {
  args?: CallArguments
  result?: ToolResult
  rawResult?: string | null
}
type ReplayEntry =
  | { key: string; input: ReplayInput | string; initial: boolean }
  | { key: string; text: string | null; calls: ReplayCall[] }

function parse<T>(text: string | null | undefined): T | undefined {
  try {
    const value: unknown = JSON.parse(text ?? 'null')
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as T
  } catch {
    // Failed model calls can contain incomplete arguments.
  }
  return undefined
}

function outcomeOf(
  call: string,
  args: { outcome?: string; no_change?: boolean; retire?: boolean }
): Outcome | undefined {
  if (call === 'submit_consolidation' || call === 'submit_correction') {
    if (args.no_change) return 'no_change'
    if (args.retire) return 'retire'
    return call === 'submit_consolidation' ? 'merge' : 'revise'
  }
  if (call === 'submit_revision') return 'revise'
  if (call === 'submit_merge') return 'merge'
  if (call !== 'submit_verdict') return undefined
  if (args.outcome === 'supersede') return 'merge'
  switch (args.outcome) {
    case 'approve':
    case 'reject':
    case 'merge':
    case 'revise':
    case 'uncertain':
      return args.outcome
    default:
      return undefined
  }
}

function parseRun(messages: ConversationMessage[]) {
  const results = new Map(
    messages
      .filter(({ role }) => role === 'tool')
      .map(({ tool_call_id, content }) => [tool_call_id, content])
  )
  const titles = new Map<string, string>()
  let targetId: string | undefined
  let steps = 0
  let initial = true
  let draftBody: string | undefined
  const readBodies = new Map<string, string>()
  let conclusion: Conclusion | undefined
  const entries = messages.flatMap<ReplayEntry>((message) => {
    if (message.role === 'user') {
      const first = initial
      initial = false
      const input = parse<ReplayInput>(message.content)
      if (!input)
        return message.content ? [{ key: message.id, input: message.content, initial: first }] : []
      for (const page of [
        ...(input.pages ?? []),
        ...(input.related_pages ?? []),
        ...(input.original_pages ?? []),
        input.page,
        typeof input.target === 'object' ? input.target : undefined
      ]) {
        if (page?.id && page.title) titles.set(page.id, page.title)
      }
      targetId =
        input.target_page_id ??
        (typeof input.target === 'string' ? input.target : input.target?.id) ??
        input.page?.id ??
        targetId
      return first || input.target || input.tag_vocabulary?.length || input.tag_vocabularies
        ? [{ key: message.id, input, initial: first }]
        : []
    }
    if (message.role !== 'assistant') return []
    steps++
    const calls = (message.tool_calls ?? []).flatMap<ReplayCall>((call) => {
      const rawResult = results.get(call.id)
      const result = parse<ToolResult>(rawResult)
      const args = parse<CallArguments>(call.arguments)
      for (const hit of result?.hits ?? []) titles.set(hit.id, hit.title)
      if (result?.id && result.title) titles.set(result.id, result.title)
      // Only a complete read from the beginning can stand in for a missing input body.
      if (
        (args?.offset ?? 0) === 0 &&
        result?.next_offset === null &&
        typeof result.body === 'string'
      ) {
        if (call.name === 'read_draft') draftBody ??= result.body
        if (call.name === 'read' && result.id) {
          const key = `${result.id}/${result.rev ?? ''}`
          if (!readBodies.has(key)) readBodies.set(key, result.body)
        }
      }
      // The server writes an empty tool result only after validating an end call.
      const outcome = args && rawResult?.trim() === '{}' && outcomeOf(call.name, args)
      if (!outcome || !args) return [{ ...call, args, result, rawResult }]
      if (args.target_page_id) targetId = args.target_page_id
      if (
        !conclusion ||
        call.name === 'submit_verdict' ||
        call.name === 'submit_consolidation' ||
        call.name === 'submit_correction'
      ) {
        const references = [
          args.duplicate_of,
          ...(args.conflicts_with ?? []),
          args.target_page_id ??
            (outcome === 'merge' || call.name === 'submit_correction' ? targetId : undefined)
        ].filter((id): id is string => Boolean(id))
        conclusion = { outcome, reason: args.reason, references: [...new Set(references)] }
      }
      return []
    })
    return message.content || calls.length
      ? [{ key: message.id, text: message.content, calls }]
      : []
  })
  return {
    entries,
    titles,
    steps,
    draftBody,
    readBodies,
    conclusion: conclusion as Conclusion | undefined
  }
}

export function replayRuns(conversation: BuiltinConversation) {
  const messagesByRun = new Map<string, ConversationMessage[]>()
  for (const message of conversation.messages) {
    const messages = messagesByRun.get(message.run_id)
    if (messages) messages.push(message)
    else messagesByRun.set(message.run_id, [message])
  }
  return conversation.runs.map((run) => {
    const parsed = parseRun(messagesByRun.get(run.id) ?? [])
    if (!('draft_id' in conversation)) return { ...run, ...parsed }
    const modelOutcome = parsed.conclusion?.outcome as Outcome | undefined
    const conclusion =
      run.decision || modelOutcome
        ? {
            outcome: run.decision && reviewOutcome[run.decision.state],
            reason: run.decision?.reason,
            modelOutcome,
            references: []
          }
        : undefined
    return { ...run, ...parsed, conclusion }
  })
}
