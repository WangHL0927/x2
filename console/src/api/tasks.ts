import { useMutation, useQueryClient } from '@tanstack/react-query'
import { post } from './client'
import type { Task, TaskKind } from './types'

export function useTaskCreation() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({
      kind,
      page_ids,
      instruction
    }: {
      kind: TaskKind
      page_ids: string[]
      instruction?: string
    }) => post<Task>('/task/create', { kind, page_ids, instruction }).then(({ result }) => result),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['tasks'] }),
        client.invalidateQueries({ queryKey: ['status'] })
      ])
    }
  })
}
