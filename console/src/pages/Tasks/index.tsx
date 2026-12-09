import { type ProColumns, type ProFormInstance, ProTable } from '@ant-design/pro-components'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useIntl, useSearchParams } from '@umijs/max'
import { Button, Card, Flex, Popconfirm, Tag, Typography, theme } from 'antd'
import { useEffect, useRef } from 'react'
import { useSpaces } from '@/api/catalog'
import { post } from '@/api/client'
import {
  type Draft,
  type List,
  type Task,
  type TaskKind,
  type TaskSummary,
  taskKinds
} from '@/api/types'
import ConsolePage from '@/components/ConsolePage'
import QueryError from '@/components/QueryError'
import { TaskError } from '@/components/TaskNotice'
import { taskReasonLabels } from '@/labels'
import { type DraftState, semanticLabels } from '@/semantics'
import { formatDateTime } from '@/utils/datetime'

const pageSize = 20
const reviewing: DraftState[] = ['pending', 'queued_human']
type Filters = { kind?: TaskKind }

const Tasks: React.FC = () => {
  const { formatMessage } = useIntl()
  const [params, setParams] = useSearchParams()
  const id = params.get('id') ?? undefined
  const kind = taskKinds.find((value) => value === params.get('kind'))
  const requestedPage = Number(params.get('page'))
  const page =
    Number.isInteger(requestedPage) && requestedPage > 0 && requestedPage <= 2147483647
      ? requestedPage
      : 1
  const form = useRef<ProFormInstance<Filters> | undefined>(undefined)
  const initialFilters = useRef<Filters>({ kind }).current
  useEffect(() => {
    form.current?.setFieldsValue({ kind })
  }, [kind])
  const client = useQueryClient()
  const spaces = useSpaces()
  const summary = useQuery({
    queryKey: ['task-summary'],
    queryFn: ({ signal }) =>
      post<TaskSummary>('/task/summary', {}, signal).then(({ result }) => result)
  })
  const list = useQuery({
    queryKey: ['tasks', kind, page, id],
    queryFn: ({ signal }) =>
      post<List<Task>>('/task/list', { id, kind, page, rows: pageSize }, signal).then(
        ({ result }) => result
      ),
    refetchInterval: 15_000
  })
  const total = list.data?.total ?? 0
  const lastPage = Math.max(1, Math.ceil(total / pageSize))
  useEffect(() => {
    if (!list.isSuccess || page <= lastPage) return
    const next = new URLSearchParams(params)
    next.set('page', String(lastPage))
    setParams(next, { replace: true })
  }, [lastPage, list.isSuccess, page, params, setParams])

  const action = useMutation({
    mutationFn: ({ id, op }: { id: string; op: 'retry' | 'dismiss' }) =>
      post<Task>(`/task/${op}`, { id }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['tasks'] }),
        client.invalidateQueries({ queryKey: ['status'] })
      ])
    }
  })
  const reasons = taskReasonLabels(formatMessage)
  const reasonText = (reason?: string) => (reason ? (reasons[reason] ?? reason) : '—')
  const semantics = semanticLabels(formatMessage)
  const kinds: Record<TaskKind, string> = {
    consolidate: formatMessage({ id: 'task.consolidate' }),
    correct: formatMessage({ id: 'task.correct' }),
    refresh_tags: formatMessage({ id: 'task.refresh_tags' })
  }
  function outcome(item: Task) {
    const page = item.pages[0]
    const count = item.pages.length
    if (item.result && 'no_change' in item.result) {
      return formatMessage({ id: 'organize.unchanged' }, { count })
    }
    if (item.kind === 'consolidate') {
      return item.draft?.page ? (
        <span>
          {formatMessage({ id: 'organize.merged' }, { count })}{' '}
          <Link to={`/memory/${item.draft.page.id}`}>
            {formatMessage({ id: 'page.quotedTitle' }, { title: item.draft.page.title })}
          </Link>
        </span>
      ) : (
        formatMessage({ id: 'organize.mergedUnpublished' }, { count })
      )
    }
    return (
      <span>
        {item.kind === 'correct'
          ? formatMessage({ id: 'organize.corrected' })
          : formatMessage({ id: 'organize.tagged' })}
        {page && (
          <Link to={`/memory/${page.id}`}>
            {formatMessage({ id: 'page.quotedTitle' }, { title: page.title })}
          </Link>
        )}
      </span>
    )
  }

  function status(item: Task) {
    const taskState = semantics.task_state[item.state]
    if (item.state !== 'done') return taskState
    const { draft, result } = item
    if (draft) {
      if (draft.state === 'approved') return semantics.organize_state.published
      if (reviewing.includes(draft.state)) return semantics.organize_state.reviewing
      return semantics.draft_state[draft.state]
    }
    if (result && 'no_change' in result) return semantics.organize_state.no_change
    return taskState
  }

  function description({ state, draft, result }: Task) {
    if (state === 'failed' && result && 'error' in result) return result.error
    if (state === 'done' && draft?.state === 'rejected') return draft.reason
    if (state === 'done' && !draft && result && 'no_change' in result) return result.reason
    return null
  }

  const columns: ProColumns<Task>[] = [
    {
      title: formatMessage({ id: 'task.kind' }),
      dataIndex: 'kind',
      hideInTable: true,
      valueType: 'select',
      fieldProps: {
        className: 'app-filter-select',
        virtual: false,
        'aria-label': formatMessage({ id: 'task.kind' }),
        options: taskKinds.map((value) => ({ value, label: kinds[value] }))
      }
    },
    {
      title: formatMessage({ id: 'task.result' }),
      search: false,
      render: (_, item) => outcome(item)
    },
    {
      title: formatMessage({ id: 'task.state' }),
      key: 'status',
      width: 140,
      search: false,
      render: (_, item) => {
        const { color, label } = status(item)
        const tag = <Tag color={color}>{label}</Tag>
        return (
          <Flex gap="small" wrap="wrap" align="center">
            {item.draft ? <Link to={`/drafts/${item.draft.id}`}>{tag}</Link> : tag}
            {item.draft_count > 1 && (
              <Typography.Text type="secondary">
                {formatMessage({ id: 'task.draftCount' }, { count: item.draft_count })}
              </Typography.Text>
            )}
            {taskActions(item)}
          </Flex>
        )
      }
    },
    {
      title: formatMessage({ id: 'task.description' }),
      key: 'description',
      width: '30%',
      search: false,
      render: (_, item) => {
        const reason = description(item)
        if (!reason) return '—'
        return (
          <Typography.Paragraph
            type={item.state === 'failed' ? 'danger' : 'secondary'}
            className="m-0"
            ellipsis={{ rows: 1, tooltip: reasonText(reason) }}
          >
            {reasonText(reason)}
          </Typography.Paragraph>
        )
      }
    },
    {
      title: formatMessage({ id: 'organize.process' }),
      key: 'process',
      width: 96,
      search: false,
      render: (_, item) => {
        if (!item.conversation_id) return '—'
        return (
          <Link to={`/agents/conversations/${item.conversation_id}`}>
            {formatMessage({ id: 'organize.viewProcess' })}
          </Link>
        )
      }
    },
    {
      title: formatMessage({ id: 'log.time' }),
      width: 160,
      search: false,
      render: (_, item) => formatDateTime(item.created_at)
    }
  ]

  function taskActions(item: Task) {
    if (!item.can_retry && !item.can_dismiss) return null
    if (!spaces.data?.some((space) => space.space === item.space && space.access === 'write')) {
      return null
    }
    return (
      <Flex gap="small" wrap="wrap">
        {item.can_retry && (
          <Button
            size="small"
            disabled={action.isPending}
            onClick={() => action.mutate({ id: item.id, op: 'retry' })}
          >
            {formatMessage({ id: 'task.retry' })}
          </Button>
        )}
        {item.can_dismiss && (
          <Popconfirm
            title={formatMessage({ id: 'task.dismissConfirm' })}
            onConfirm={() => action.mutate({ id: item.id, op: 'dismiss' })}
          >
            <Button size="small" disabled={action.isPending}>
              {formatMessage({ id: 'task.dismiss' })}
            </Button>
          </Popconfirm>
        )}
      </Flex>
    )
  }

  function updateFilters(values: Filters) {
    const next = new URLSearchParams(params)
    next.delete('page')
    next.delete('id')
    if (values.kind) next.set('kind', values.kind)
    else next.delete('kind')
    setParams(next)
  }

  const scan = summary.data
  return (
    <ConsolePage title={formatMessage({ id: 'menu.memory.organize' })}>
      {summary.error && <QueryError error={summary.error} retry={() => void summary.refetch()} />}
      {scan && (
        <Card variant="borderless" size="small">
          <Flex vertical gap={4}>
            <Typography.Text>
              {formatMessage(
                { id: 'organize.summary' },
                { merged: scan.merged_pages, rejected: scan.rejected, pending: scan.pending }
              )}
            </Typography.Text>
            <Typography.Text type={scan.last_error ? 'danger' : 'secondary'}>
              {formatMessage(
                { id: 'organize.lastScan' },
                { day: scan.last_scan_day ?? formatMessage({ id: 'common.unset' }) }
              )}
              {scan.last_error && ` · ${reasonText(scan.last_error)}`}
            </Typography.Text>
          </Flex>
        </Card>
      )}
      {list.error && <QueryError error={list.error} retry={() => void list.refetch()} />}
      {action.error && <TaskError error={action.error} />}
      <ProTable<Task, Filters>
        rowKey="id"
        size="small"
        columns={columns}
        dataSource={list.data?.items}
        loading={list.isPending || action.isPending}
        scroll={{ x: 800 }}
        tableLayout="fixed"
        formRef={form}
        form={{ initialValues: initialFilters }}
        search={{ labelWidth: 'auto', defaultCollapsed: false, collapseRender: false }}
        onSubmit={updateFilters}
        onReset={() => {
          form.current?.setFieldsValue({ kind: undefined })
          setParams(new URLSearchParams())
        }}
        options={{ reload: () => void list.refetch(), density: false, setting: false }}
        locale={{
          emptyText: list.error
            ? false
            : kind
              ? formatMessage({ id: 'task.emptyKind' })
              : formatMessage({ id: 'task.empty' })
        }}
        expandable={{
          rowExpandable: (item) => item.pages.length > 0 || Boolean(description(item)),
          expandedRowRender: (item) => {
            const reason = description(item)
            return (
              <TaskDetail
                task={item}
                reason={reason ? reasonText(reason) : undefined}
                failed={item.state === 'failed'}
              />
            )
          }
        }}
        pagination={{
          current: page,
          pageSize,
          total,
          onChange: (nextPage) => {
            const next = new URLSearchParams(params)
            next.set('page', String(nextPage))
            setParams(next)
          },
          showSizeChanger: false,
          hideOnSinglePage: true
        }}
      />
    </ConsolePage>
  )
}

const TaskDetail: React.FC<{ task: Task; reason?: string; failed: boolean }> = ({
  task,
  reason,
  failed
}) => {
  const { formatMessage } = useIntl()
  const { token } = theme.useToken()
  const draftId = task.draft?.id
  const draft = useQuery({
    queryKey: ['draft', draftId],
    queryFn: ({ signal }) =>
      post<Draft>('/draft/get', { id: draftId }, signal).then(({ result }) => result),
    enabled: Boolean(draftId)
  })
  const label = (id: string, values?: Record<string, number>) => (
    <Typography.Text type="secondary">{formatMessage({ id }, values)}</Typography.Text>
  )
  return (
    <Flex vertical gap="middle" style={{ paddingInlineStart: token.paddingXL }}>
      {reason && (
        <Flex vertical gap="small">
          {label('task.description')}
          <Typography.Paragraph type={failed ? 'danger' : undefined} className="m-0">
            {reason}
          </Typography.Paragraph>
        </Flex>
      )}
      {task.pages.length > 0 && (
        <Flex vertical gap="small">
          {label('organize.originalPages', { count: task.pages.length })}
          <ol className="m-0 list-decimal" style={{ paddingInlineStart: token.paddingLG }}>
            {task.pages.map(({ id, title }) => {
              const rev =
                draft.data?.consolidate_pages?.find((page) => page.id === id)?.base_rev ??
                (draft.data?.target_page_id === id ? draft.data.base_rev : undefined)
              return (
                <li key={id}>
                  <Flex gap="small" align="baseline" wrap="wrap">
                    <Link to={`/memory/${id}`}>{title}</Link>
                    {rev != null && (
                      <Typography.Text type="secondary">
                        {formatMessage({ id: 'organize.originalVersion' }, { version: rev })}
                      </Typography.Text>
                    )}
                  </Flex>
                </li>
              )
            })}
          </ol>
        </Flex>
      )}
      {task.conversation_id && (
        <Flex vertical gap="small">
          {label('organize.process')}
          <Link to={`/agents/conversations/${task.conversation_id}`}>
            {formatMessage({ id: 'organize.viewProcess' })}
          </Link>
        </Flex>
      )}
    </Flex>
  )
}

export default Tasks
