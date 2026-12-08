import { useQuery } from '@tanstack/react-query'
import { post } from './client'
import type { EmbeddingConfig, Items } from './types'

export type Provider = {
  id: string
  name: string
  base_url: string
  api_key_hint: string
  created_at: string
  updated_at: string
}

export type ModelTestResult =
  | { ok: true }
  | { ok: false; code: number; message: string; reason: string }

export function useProviders(enabled = true) {
  return useQuery({
    queryKey: ['providers'],
    enabled,
    queryFn: ({ signal }) =>
      post<Items<Provider>>('/provider/list', {}, signal).then(({ result }) => result.items)
  })
}

export function useEmbeddingConfig() {
  return useQuery({
    queryKey: ['embedding-config'],
    queryFn: ({ signal }) =>
      post<EmbeddingConfig | null>('/embedding/get', {}, signal).then(({ result }) => result)
  })
}
