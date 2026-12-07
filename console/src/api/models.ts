import { useQuery } from '@tanstack/react-query'
import { post } from './client'
import type { Items } from './types'

export type Provider = {
  id: string
  name: string
  base_url: string
  api_key_hint: string
  created_at: string
  updated_at: string
}

export type ModelConfig = {
  provider_id: string
  model: string
  timeout_ms: number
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
      post<ModelConfig | null>('/embedding/get', {}, signal).then(({ result }) => result)
  })
}

export function useRerankConfig() {
  return useQuery({
    queryKey: ['rerank-config'],
    queryFn: ({ signal }) =>
      post<ModelConfig | null>('/rerank/get', {}, signal).then(({ result }) => result)
  })
}
