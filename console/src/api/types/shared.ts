export type PrincipalRef = { type: 'user' | 'agent'; id: string; name: string | null }
export type Channel = 'console' | 'api' | 'mcp' | 'assistant' | 'review' | 'curate'

export type Items<T> = { items: T[] }
export type List<T> = Items<T> & { total: number }
