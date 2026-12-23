import { useMutation, useQueryClient } from '@tanstack/react-query'
import { post } from './client'
import type { CreatableTaskKind } from './types'

export function useTaskCreation() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({
      kind,
      page_ids,
      instruction
    }: {
      kind: CreatableTaskKind
      page_ids: string[]
      instruction?: string
    }) =>
      post<{ id: string } | null>('/task/create', {
        kind,
        page_ids,
        instruction,
        return_id: true
      }).then(({ result }) => result),
    onSuccess: async (_, { kind }) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['tasks'] }),
        client.invalidateQueries({ queryKey: ['status'] }),
        ...(kind === 'correct'
          ? [
              client.invalidateQueries({ queryKey: ['memory'] }),
              client.invalidateQueries({ queryKey: ['page'] })
            ]
          : [])
      ])
    }
  })
}
