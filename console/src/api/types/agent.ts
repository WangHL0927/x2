import type { ErrorObject } from '../client'
export type ConversationItem = { id: string; title: string; updated_at: string }

export type ConversationList = {
  items: ConversationItem[]
  next_cursor: string | null
}

export type ConversationMessage = {
  id: string
  conversation_id: string
  run_id: string
  seq: number
  role: 'user' | 'assistant' | 'tool'
  content: string | null
  tool_calls:
    | {
        id: string
        name: string
        arguments: string
        analysis?: {
          requests: number
          tokens: number | null
          status: 'running' | 'complete' | 'incomplete' | 'failed'
        }
      }[]
    | null
  tool_call_id: string | null
  created_at: string
}

export type ConversationRun = {
  id: string
  status: 'running' | 'succeeded' | 'failed' | 'cancelled'
  error: string | null
  started_at: string
  finished_at: string | null
}

export type Conversation = ConversationItem & {
  title_source: 'auto' | 'model' | 'user'
  summary_seq: number
  archived_at: string | null
  created_at: string
  messages: ConversationMessage[]
  runs: ConversationRun[]
}

type Events = {
  run: { run_id: string; conversation_id: string; title: string; user_message: ConversationMessage }
  compacting: Record<string, never>
  delta: { text: string }
  message: ConversationMessage
  title: { title: string }
  done: { run_id: string }
  error: ErrorObject
}

export type ConversationEvent = {
  [K in keyof Events]: { type: K; data: Events[K] }
}[keyof Events]

type BuiltinConversationMetrics = {
  duration_ms: number | null
  steps: number
  tokens: number | null
}

export type BuiltinConversation = ConversationItem &
  BuiltinConversationMetrics & {
    agent_id: string
    agent_name: string
    messages: ConversationMessage[]
    files: { path: string; content: string }[]
    runs: (ConversationRun & {
      attempt: number
      profile_rev: number
      decision?: { state: import('./intake').Draft['state']; reason: string }
    })[]
  } & ({ draft_id: string } | { task_id: string })

export type BuiltinConversationItem = ConversationItem &
  BuiltinConversationMetrics &
  (
    | { draft_id: string; state: import('./intake').Draft['state'] }
    | {
        task_id: string
        kind: 'consolidate' | 'correct'
        page_count: number
        state: import('./tasks').TaskState
      }
  )
