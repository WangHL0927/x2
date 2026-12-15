import { history, useIntl } from '@umijs/max'
import { Button, Card, Flex, Skeleton } from 'antd'
import type { Status, StatusSection } from '@/api/types'
import ConsolePage from '@/components/ConsolePage'
import DatetimeRangeSelector from '@/components/DatetimeRangeSelector'
import QueryError from '@/components/QueryError'
import {
  type DateTimeRangeSelection,
  type QuickRange,
  writeRangeSelection
} from '@/utils/datetime-range'
import { useObserveStatus } from './useObserveStatus'

/** One observe dashboard: its own sections under the shared time range, with a button to its logs. */
function Dashboard<Section extends StatusSection>({
  title,
  sections,
  defaultPreset,
  logs,
  children
}: {
  title: string
  sections: Section[]
  defaultPreset?: QuickRange
  /** The log page query for this dashboard's rows, without the time range. */
  logs?: string
  children: (
    sections: Status<Section>['sections'],
    range: DateTimeRangeSelection
  ) => React.ReactNode
}) {
  const { formatMessage } = useIntl()
  const { data, error, isPending, refetch, selection, updateRange } = useObserveStatus(
    sections,
    defaultPreset
  )
  return (
    <ConsolePage
      title={title}
      extra={
        <Flex gap="small" wrap="wrap">
          <DatetimeRangeSelector value={selection} onChange={updateRange} />
          {logs && (
            <Button
              onClick={() => history.push(`/observe/logs${writeRangeSelection(logs, selection)}`)}
            >
              {formatMessage({ id: 'observe.viewLogs' })}
            </Button>
          )}
        </Flex>
      }
    >
      {isPending && (
        <Card variant="borderless" size="small">
          <Skeleton active />
        </Card>
      )}
      {error && <QueryError error={error} retry={() => void refetch()} />}
      {data && children(data.sections, selection)}
    </ConsolePage>
  )
}

export default Dashboard
