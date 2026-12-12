import { useSearchParams } from '@umijs/max'
import { useMemo } from 'react'
import { useStatus } from '@/api/status'
import type { StatusSection } from '@/api/types'
import {
  type DateTimeRangeSelection,
  type QuickRange,
  readRangeSelection,
  writeRangeSelection
} from '@/utils/datetime-range'

/** The page's time range in the URL, shared by its charts and log details. */
export function useObserveRange(onUnchanged?: () => void, defaultPreset?: QuickRange) {
  const [params, setParams] = useSearchParams()
  const rangeParams = new URLSearchParams()
  for (const key of ['from', 'to', 'range']) {
    const value = params.get(key)
    if (value !== null) rangeParams.set(key, value)
  }
  const rangeSearch = rangeParams.toString()
  const selection = useMemo(
    () => readRangeSelection(rangeSearch, defaultPreset),
    [rangeSearch, defaultPreset]
  )
  const updateRange = (next: DateTimeRangeSelection) => {
    const search = params.toString()
    const rest = new URLSearchParams(params)
    // A log page cursor and a period picked on the stats charts belong to the old range.
    rest.delete('cursor')
    rest.delete('pick')
    const updated = writeRangeSelection(rest.toString(), next)
    if (updated.slice(1) === search) onUnchanged?.()
    else setParams(updated, { replace: next.preset !== null && next.preset === selection.preset })
  }
  return { selection, updateRange }
}

export function useObserveStatus<Section extends StatusSection>(
  sections: Section[],
  defaultPreset?: QuickRange
) {
  let refetch = () => {}
  const range = useObserveRange(() => refetch(), defaultPreset)
  const status = useStatus(range.selection.range, sections)
  refetch = () => void status.refetch()
  return { ...status, ...range }
}
