import { type ProColumns, type ProFormInstance, ProTable } from '@ant-design/pro-components'
import { useQuery } from '@tanstack/react-query'
import { useIntl, useSearchParams } from '@umijs/max'
import { Button, Flex } from 'antd'
import { useEffect, useRef } from 'react'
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
  const type = params.get('type') ?? undefined
  const from = selection.range.from.toISOString()
  const to = selection.range.to.toISOString()
  const cursor = params.get('cursor') ?? undefined
  const previous = useRef(new Map<string, string | undefined>())
  const form = useRef<ProFormInstance<Draft> | undefined>(undefined)
  const initialFilters = useRef<Draft>({ stream, type, selection }).current
  useEffect(
    () => form.current?.setFieldsValue({ stream, type, selection }),
    [stream, type, selection]
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: Cursors from another query do not apply.
  useEffect(() => previous.current.clear(), [stream, type, from, to])

  const filters = { stream, type, from, to, cursor }
  const list = useQuery({
    queryKey: ['logs', filters],
    queryFn: ({ signal }) =>
      post<LogPage>('/log/list', { ...filters, limit: 20 }, signal).then(({ result }) => result)
  })
  const rows: Row[] | undefined = list.data?.items.map((item, key) => {
    const { time: _time, type: _type, ...rest } = item
    return { key, item, content: JSON.stringify(rest) }
  })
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
      width: 180,
      search: false,
      render: (_, { item }) => formatDateTime(item.time)
    },
    {
      title: formatMessage({ id: 'log.type' }),
      key: 'type',
      width: 150,
      search: false,
      render: (_, { item }) => {
        if (item.type === 'board_set') return formatMessage({ id: 'log.boardSet' })
        if (item.type === 'board_delete') return formatMessage({ id: 'log.boardDelete' })
        return item.tool ?? item.type ?? '—'
      }
    },
    {
      title: formatMessage({ id: 'log.content' }),
      dataIndex: 'content',
      ellipsis: true,
      search: false,
      render: (_, { content }) => <code>{content}</code>
    }
  ]

  function search(values: Draft) {
    const next = new URLSearchParams(params)
    next.delete('cursor')
    next.set('stream', values.stream)
    const nextType = values.type?.trim()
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
        scroll={{ x: 600 }}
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
                    onClick={() => page(previous.current.get(cursor ?? ''))}
                  >
                    {formatMessage({ id: 'log.previous' })}
                  </Button>
                  <Button
                    disabled={!nextCursor || list.isPending}
                    onClick={() => {
                      if (!nextCursor) return
                      previous.current.set(nextCursor, cursor)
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
