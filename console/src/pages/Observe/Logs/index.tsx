import { type ProColumns, type ProFormInstance, ProTable } from '@ant-design/pro-components'
import { useQuery } from '@tanstack/react-query'
import { useIntl, useSearchParams } from '@umijs/max'
import { Button, Flex, Grid, Typography } from 'antd'
import { useEffect, useRef, useState } from 'react'
import { post } from '@/api/client'
import ConsolePage from '@/components/ConsolePage'
import DatetimeRangeSelector from '@/components/DatetimeRangeSelector'
import QueryError from '@/components/QueryError'
import { formatDateTime } from '@/utils/datetime'
import {
  buildDateTimeRangeSelection,
  type DateTimeRangeSelection,
  DEFAULT_QUICK_RANGE,
  writeRangeSelection
} from '@/utils/datetime-range'
import { useObserveRange } from '../useObserveStatus'

const streams = ['access', 'audit', 'job'] as const
type Stream = (typeof streams)[number]
type LogRow = { time: string; type?: string; tool?: string; [field: string]: unknown }
type LogPage = { items: LogRow[]; next_cursor: string | null }
type Row = { key: number; item: LogRow; content: string }
type Draft = { stream: Stream; type?: string; selection: DateTimeRangeSelection }

/** Any log stream, filtered by its indexed common columns. */
const Logs: React.FC = () => {
  const { formatMessage } = useIntl()
  const [params, setParams] = useSearchParams()
  const { selection } = useObserveRange()
  const stream: Stream = streams.find((value) => value === params.get('stream')) ?? 'access'
  const compact = Grid.useBreakpoint().md === false
  const type = params.get('type') ?? undefined
  const worker =
    stream === 'job' && type === 'job_finished' ? params.get('worker') || undefined : undefined
  const from = selection.range.from.toISOString()
  const to = selection.range.to.toISOString()
  const cursor = params.get('cursor') ?? undefined
  const [previous, setPrevious] = useState(() => new Map<string, string | undefined>())
  const form = useRef<ProFormInstance<Draft> | undefined>(undefined)
  const initialFilters = useRef<Draft>({ stream, type, selection }).current
  useEffect(
    () => form.current?.setFieldsValue({ stream, type, selection }),
    [stream, type, selection]
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: Cursors from another query do not apply.
  useEffect(() => setPrevious(new Map()), [stream, type, worker, from, to])

  const filters = { stream, type, worker, from, to, cursor }
  const list = useQuery({
    queryKey: ['logs', filters],
    queryFn: ({ signal }) =>
      post<LogPage>('/log/list', { ...filters, limit: 20 }, signal).then(({ result }) => result)
  })
  const rows: Row[] | undefined = list.data?.items.map((item, key) => {
    const { time: _time, type: _type, ...rest } = item
    return { key, item, content: JSON.stringify(rest) }
  })
  function logType(item: LogRow) {
    if (item.type === 'job_finished' && item.name) return formatMessage({ id: 'log.jobFinished' })
    if (item.type === 'model_call' && item.name) return formatMessage({ id: 'log.modelCall' })
    if (item.type === 'board_set') return formatMessage({ id: 'log.boardSet' })
    if (item.type === 'board_delete') return formatMessage({ id: 'log.boardDelete' })
    return item.tool ?? item.type ?? '—'
  }
  function workerName(name: string) {
    return ['review', 'index', 'task', 'metrics'].includes(name)
      ? formatMessage({ id: `status.worker.${name}` })
      : name
  }
  const summary = ({ item, content }: Row) => {
    const { tool, channel, query, hit_count, degraded, fields } = item
    const duration =
      fields && typeof fields === 'object' && 'duration_ms' in fields
        ? fields.duration_ms
        : undefined
    if (
      stream === 'job' &&
      typeof item.name === 'string' &&
      fields &&
      typeof fields === 'object' &&
      'outcome' in fields
    ) {
      const { outcome } = fields
      const label =
        outcome === 'succeeded' || outcome === 'failed' || outcome === 'cancelled'
          ? formatMessage({ id: `log.${outcome}` })
          : String(outcome)
      const model = 'model' in fields && typeof fields.model === 'string' ? fields.model : undefined
      return (
        <Flex vertical gap={2} className="wrap-anywhere">
          <span>
            {[item.type === 'job_finished' ? workerName(item.name) : item.name, model]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <Typography.Text type={outcome === 'failed' ? 'danger' : 'secondary'}>
            {label}
            {typeof duration === 'number' && ` · ${duration} ms`}
          </Typography.Text>
          {'error' in fields && typeof fields.error === 'string' && (
            <Typography.Text type="danger">{fields.error}</Typography.Text>
          )}
        </Flex>
      )
    }
    const isQuery = tool === 'query' && typeof query === 'string'
    if (stream !== 'access' || typeof channel !== 'string' || (!isQuery && tool !== 'read')) {
      return <code className="wrap-anywhere">{content}</code>
    }
    return (
      <Flex vertical gap={2} className="wrap-anywhere">
        <span>
          {isQuery
            ? query.trim() || formatMessage({ id: 'log.browse' })
            : formatMessage({ id: 'log.readPage' })}
        </span>
        <Typography.Text type="secondary">
          {[
            channel,
            isQuery &&
              typeof hit_count === 'number' &&
              formatMessage({ id: 'log.hitCount' }, { count: hit_count }),
            degraded === true && formatMessage({ id: 'log.degradedSearch' }),
            typeof duration === 'number' && `${duration} ms`
          ]
            .filter(Boolean)
            .join(' · ')}
        </Typography.Text>
      </Flex>
    )
  }
  const columns: ProColumns<Row>[] = [
    {
      title: formatMessage({ id: 'log.stream' }),
      dataIndex: 'stream',
      hideInTable: true,
      valueType: 'select',
      fieldProps: {
        className: 'app-filter-select',
        allowClear: false,
        options: streams.map((value) => ({
          value,
          label: formatMessage({ id: `log.stream.${value}` })
        })),
        // Types differ between streams.
        onChange: () => form.current?.setFieldValue('type', undefined)
      }
    },
    {
      title: formatMessage({ id: 'log.type' }),
      dataIndex: 'type',
      hideInTable: true,
      fieldProps: { allowClear: true }
    },
    {
      title: formatMessage({ id: 'log.time' }),
      dataIndex: 'selection',
      hideInTable: true,
      formItemRender: () => (
        <DatetimeRangeSelector
          value={selection}
          onChange={(value) => form.current?.setFieldValue('selection', value)}
          showRefresh={false}
        />
      )
    },
    {
      title: formatMessage({ id: 'log.time' }),
      key: 'time',
      hideInTable: compact,
      width: 180,
      search: false,
      render: (_, { item }) => formatDateTime(item.time)
    },
    {
      title: formatMessage({ id: 'log.type' }),
      key: 'type',
      hideInTable: compact,
      width: 150,
      search: false,
      render: (_, { item }) => logType(item)
    },
    {
      title: formatMessage({ id: 'log.content' }),
      dataIndex: 'content',
      ellipsis: !compact && stream === 'audit',
      search: false,
      render: (_, row) =>
        compact ? (
          <Flex vertical gap={4}>
            <Typography.Text type="secondary" className="wrap-anywhere">
              {formatDateTime(row.item.time)} · {logType(row.item)}
            </Typography.Text>
            {summary(row)}
          </Flex>
        ) : (
          summary(row)
        )
    }
  ]

  function search(values: Draft) {
    const next = new URLSearchParams(params)
    next.delete('cursor')
    next.set('stream', values.stream)
    const nextType = values.type?.trim()
    if (values.stream !== 'job' || nextType !== 'job_finished') next.delete('worker')
    if (nextType) next.set('type', nextType)
    else next.delete('type')
    // A quick range like “last 2 days” moves up to now on every search.
    const range = values.selection.preset
      ? buildDateTimeRangeSelection(values.selection.preset)
      : values.selection
    const updated = writeRangeSelection(next.toString(), range)
    if (updated.slice(1) === params.toString()) void list.refetch()
    else setParams(updated)
  }

  function page(nextCursor?: string) {
    const next = new URLSearchParams(params)
    if (nextCursor) next.set('cursor', nextCursor)
    else next.delete('cursor')
    setParams(next)
  }

  const nextCursor = list.data?.next_cursor
  return (
    <ConsolePage title={formatMessage({ id: 'menu.observe.logs' })}>
      {worker && (
        <Flex wrap align="center" gap="small">
          <Typography.Text strong className="wrap-anywhere">
            {formatMessage({ id: 'log.workerLabel' }, { worker: workerName(worker) })}
          </Typography.Text>
          <Button
            type="link"
            onClick={() => {
              const next = new URLSearchParams(params)
              next.delete('worker')
              next.delete('cursor')
              setParams(next)
            }}
          >
            {formatMessage({ id: 'log.allWorkers' })}
          </Button>
        </Flex>
      )}
      {list.error && <QueryError error={list.error} retry={() => void list.refetch()} />}
      <ProTable<Row, Draft>
        formRef={form}
        form={{ initialValues: initialFilters }}
        dateFormatter={false}
        search={{
          labelWidth: 'auto',
          defaultCollapsed: false,
          collapseRender: false,
          searchText: formatMessage({ id: 'log.search' }),
          resetText: formatMessage({ id: 'log.reset' })
        }}
        onSubmit={search}
        onReset={() => {
          const defaults = {
            stream: 'access',
            type: undefined,
            selection: buildDateTimeRangeSelection(DEFAULT_QUICK_RANGE)
          } satisfies Draft
          form.current?.setFieldsValue(defaults)
          search(defaults)
        }}
        options={false}
        rowKey="key"
        size="small"
        columns={columns}
        dataSource={rows}
        loading={list.isPending}
        tableLayout="fixed"
        scroll={compact ? undefined : { x: 600 }}
        expandable={{
          expandedRowRender: ({ item }) => (
            <pre className="app-pre">{JSON.stringify(item, null, 2)}</pre>
          )
        }}
        pagination={false}
        footer={
          cursor || nextCursor
            ? () => (
                <Flex justify="end" gap="small">
                  <Button
                    disabled={!cursor || list.isPending}
                    onClick={() => page(previous.get(cursor ?? ''))}
                  >
                    {cursor && !previous.has(cursor)
                      ? formatMessage({ id: 'log.first' })
                      : formatMessage({ id: 'log.previous' })}
                  </Button>
                  <Button
                    disabled={!nextCursor || list.isPending}
                    onClick={() => {
                      if (!nextCursor) return
                      setPrevious((pages) => new Map(pages).set(nextCursor, cursor))
                      page(nextCursor)
                    }}
                  >
                    {formatMessage({ id: 'log.next' })}
                  </Button>
                </Flex>
              )
            : undefined
        }
      />
    </ConsolePage>
  )
}

export default Logs
