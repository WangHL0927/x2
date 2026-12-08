export type ModelConfig = {
  provider_id: string
  model: string
  timeout_ms: number
}

export type EmbeddingConfig = ModelConfig & { min_similarity: number | null }
