import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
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

export function useDraftStatus() {
  const [range] = useState(() => buildDateTimeRangeSelection('7d').range)
  return useStatus(range, ['drafts'])
}

// Notices do not depend on the range or sections; asking for no sections skips the series.
export function useStatusSummary() {
  const [range] = useState(() => buildDateTimeRangeSelection('1h').range)
  return useStatus<never>(range, [])
}
