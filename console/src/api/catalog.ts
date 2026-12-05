import { useQuery } from '@tanstack/react-query'
import { post } from './client'
import type { Items, List, Project, Space } from './types'

export function useSpaces() {
  return useQuery({
    queryKey: ['spaces'],
    queryFn: async ({ signal }) => {
      const items: Space[] = []
      const rows = 1000
      let page = 1
      while (true) {
        const { result } = await post<List<Space>>('/space/list', { page, rows }, signal)
        items.push(...result.items)
        if (items.length >= result.total || result.items.length === 0) return items
        page += 1
      }
    }
  })
}

export function useProjects(enabled = true) {
  return useQuery({
    queryKey: ['projects'],
    enabled,
    queryFn: ({ signal }) =>
      post<Items<Project>>('/project/list', {}, signal).then(({ result }) => result.items)
  })
}
