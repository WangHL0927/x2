export type BoardData = { value: number; unit?: string }
export type BoardCard = {
  space: string
  key: string
  name: string | null
  type: 'text' | 'number'
  text: string
  data: BoardData | null
  description: string | null
  expires_at: string
  updated_at: string
  updated_by: { type: 'agent' | 'user'; name: string | null }
}

export type EndedBoardCard = BoardCard & { reason: 'deleted' | 'expired'; ended_at: string }

export type BoardSet = {
  create_only?: boolean
  space: string
  key: string
  name?: string
  type: BoardCard['type']
  text: string
  data?: BoardData
  description?: string
} & ({ ttl_hours: number } | { expires_at: string })
