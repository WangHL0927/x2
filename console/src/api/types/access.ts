import type { Space } from './catalog'

export type AgentProfile = {
  provider_id: string | null
  model: string | null
  timeout_ms: number | null
  context_window: number
  max_output_tokens: number
  prompt: string | null
  rev: number
  updated_at: string
  updated_by: string | null
}

export type Agent = {
  last_used_at: string | null
  id: string
  name: string
  builtin: boolean
  profile: AgentProfile | null
  default_space_id: string | null
  disabled_at: string | null
  grants: { space_id: string; space: string; access: Space['access'] }[]
  keys: { id: string; name: string; revoked_at: string | null }[]
}
