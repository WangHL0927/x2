import { history, useIntl, useSearchParams } from '@umijs/max'
import { Button, Card, Flex, Skeleton, Typography } from 'antd'
import dayjs from 'dayjs'
import type { StatusBucket } from '@/api/types'
import ConsolePage from '@/components/ConsolePage'
import DatetimeRangeSelector from '@/components/DatetimeRangeSelector'
import QueryError from '@/components/QueryError'
import { useObserveStatus } from '@/pages/Observe/useObserveStatus'
import { type TimeRange, writeRangeSelection } from '@/utils/datetime-range'
import MemoryHealth from './MemoryHealth'
import RetrievalSection from './RetrievalSection'
import { pickBuckets } from './timeline'
import ZeroHitQueries from './ZeroHitQueries'

type Tab = 'health' | 'retrieval'

// sv-SE writes YYYY-MM-DD HH:mm; daily buckets are UTC days, as on the chart axis.
const utc = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'UTC',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
})
const format = (date: Date, bucket: StatusBucket) =>
  bucket === 'day' ? `${utc.format(date)} UTC` : dayjs(date).format('YYYY-MM-DD HH:mm')

const zoned = /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/
/** A period from the URL counts only if it is well formed and lies inside the page range. */
function readPick(value: string | null, within: TimeRange): TimeRange | undefined {
  const [from, to, ...rest] = value?.split('/') ?? []
  if (!from || !to || rest.length || !zoned.test(from) || !zoned.test(to)) return undefined
  const range = { from: new Date(from), to: new Date(to) }
  const valid = range.from < range.to && range.from >= within.from && range.to <= within.to
  return valid ? range : undefined
}

// Business statistics for the memory library live with the memory section, not under Observe.
const MemoryStats: React.FC = () => {
  const { formatMessage } = useIntl()
  const { data, error, isPending, refetch, selection, updateRange } = useObserveStatus(
    ['health', 'retrieval'],
    '30d'
  )
  // The tab and the dragged period live in the URL, so returning from the logs restores them.
  const [params, setParams] = useSearchParams()
  const tab: Tab = params.get('tab') === 'retrieval' ? 'retrieval' : 'health'
  const selected = readPick(params.get('pick'), selection.range)
  // Writing the range as well keeps a quick range from moving on, so a stored pick stays inside it.
  const update = (change: (next: URLSearchParams) => void) => {
    const next = new URLSearchParams(writeRangeSelection(params.toString(), selection))
    change(next)
    setParams(next, { replace: true })
  }
  const pick = (series: { t: string }[], bucket: StatusBucket) => (coords: [number, number]) => {
    const range = pickBuckets(series, bucket, coords, selection.range)
    if (range)
      update((next) => next.set('pick', `${range.from.toISOString()}/${range.to.toISOString()}`))
  }
  const logRange = selected ? { range: selected, preset: null } : selection
  const health = data?.sections.health
  const retrieval = data?.sections.retrieval
  const bucket = (tab === 'retrieval' ? retrieval : health)?.bucket ?? 'day'
  const scope =
    tab === 'retrieval'
      ? formatMessage({ id: 'status.selectedScopeRetrieval' })
      : formatMessage({ id: 'status.selectedScopeHealth' })
  // Placed under the summary: the summary keeps the whole range, only the parts named here follow the pick.
  const pickedBar = selected && (
    <Flex align="center" gap="small" wrap="wrap">
      <Typography.Text>
        {formatMessage(
          { id: 'status.selectedRange' },
          { from: format(selected.from, bucket), to: format(selected.to, bucket) }
        )}
      </Typography.Text>
      <Typography.Text type="secondary">{scope}</Typography.Text>
      <Button size="small" onClick={() => update((next) => next.delete('pick'))}>
        {formatMessage({ id: 'status.clearSelection' })}
      </Button>
    </Flex>
  )

  return (
    <ConsolePage
      title={formatMessage({ id: 'menu.memory.stats' })}
      extra={
        <Flex gap="small" wrap="wrap" className="app-stats-extra">
          <DatetimeRangeSelector value={selection} onChange={updateRange} />
          <Button
            onClick={() =>
              history.push(
                `/observe/logs${writeRangeSelection(tab === 'retrieval' ? 'stream=access&type=query' : 'stream=access', logRange)}`
              )
            }
          >
            {tab === 'retrieval'
              ? formatMessage({ id: 'status.searchLogs' })
              : formatMessage({ id: 'observe.viewLogs' })}
          </Button>
        </Flex>
      }
    >
      {isPending && (
        <Card variant="borderless" size="small">
          <Skeleton active />
        </Card>
      )}
      {error && <QueryError error={error} retry={() => void refetch()} />}
      {data && (
        <Card
          variant="borderless"
          activeTabKey={tab}
          onTabChange={(key) => {
            // Only a pick needs the range fixed in the URL; switching tabs keeps a quick range moving.
            const next = new URLSearchParams(params)
            if (key === 'retrieval') next.set('tab', key)
            else next.delete('tab')
            setParams(next, { replace: true })
          }}
          tabList={[
            { key: 'health', label: formatMessage({ id: 'status.health' }) },
            { key: 'retrieval', label: formatMessage({ id: 'status.retrieval' }) }
          ]}
        >
          <Flex vertical gap="middle" className="app-stats-rows">
            {tab === 'health' && health && (
              <MemoryHealth
                health={health}
                selected={selected}
                onBrush={pick(health.series, health.bucket)}
              >
                {pickedBar}
              </MemoryHealth>
            )}
            {tab === 'retrieval' && retrieval && (
              <>
                <RetrievalSection
                  retrieval={retrieval}
                  selected={selected}
                  onBrush={pick(retrieval.series, retrieval.bucket)}
                >
                  {pickedBar}
                </RetrievalSection>
                <ZeroHitQueries retrieval={retrieval} selected={selected} />
              </>
            )}
          </Flex>
        </Card>
      )}
    </ConsolePage>
  )
}

export default MemoryStats
