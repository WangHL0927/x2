import { useQuery } from '@tanstack/react-query'
import { buildDateTimeRangeSelection, type TimeRange } from '@/utils/datetime-range'
import { post } from './client'
import type { Status, StatusSection } from './types'

export function useStatus<Section extends StatusSection>(
  { from, to }: TimeRange,
  sections: Section[]
) {
  const range = { from: from.toISOString(), to: to.toISOString() }
  return useQuery({
    queryKey: ['status', range, sections],
    queryFn: ({ signal }) =>
      post<Status<Section>>('/status/get', { ...range, sections }, signal).then(
        ({ result }) => result
      ),
    staleTime: 15_000,
    refetchInterval: 30_000
  })
}

// The library and the bell use the same snapshot. Only the counts are needed here.
export function useStatusSummary() {
  return useQuery({
    queryKey: ['status', 'current'],
    queryFn: async ({ signal }) => {
      const { from, to } = buildDateTimeRangeSelection('1h').range
      return (
        await post<Status<'drafts'>>(
          '/status/get',
          { from: from.toISOString(), to: to.toISOString(), sections: ['drafts'] },
          signal
        )
      ).result
    },
    staleTime: 15_000,
    refetchInterval: 30_000
  })
}
