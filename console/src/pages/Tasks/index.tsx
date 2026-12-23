import { type ProColumns, ProTable } from '@ant-design/pro-components'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useIntl, useSearchParams } from '@umijs/max'
import {
  Button,
  Card,
  Checkbox,
  Empty,
  Flex,
  Grid,
  Popconfirm,
  Select,
  Skeleton,
  Tag,
  Typography,
  theme
} from 'antd'
import { useEffect } from 'react'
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
import { organizeModeLabels, taskReasonLabels } from '@/labels'
import { type DraftState, semanticLabels } from '@/semantics'
import { formatDateTime } from '@/utils/datetime'

const pageSize = 20
const reviewing: DraftState[] = ['pending', 'queued_human']

const Tasks: React.FC = () => {
  const { formatMessage } = useIntl()
  const [params, setParams] = useSearchParams()
  const id = params.get('id') || undefined
  const kind = id ? undefined : taskKinds.find((value) => value === params.get('kind'))
  const state = !id && params.get('state') === 'failed' ? 'failed' : undefined
  const requestedPage = Number(params.get('page'))
  const page =
    !id && Number.isInteger(requestedPage) && requestedPage > 0 && requestedPage <= 2147483647
      ? requestedPage
      : 1
  const compact = Grid.useBreakpoint().sm === false
  const client = useQueryClient()
  const spaces = useSpaces()
  const summary = useQuery({
    queryKey: ['task-summary'],
    enabled: !id,
    queryFn: ({ signal }) =>
      post<TaskSummary>('/task/summary', {}, signal).then(({ result }) => result)
  })
  const list = useQuery({
    queryKey: ['tasks', kind, state, page, id],
    queryFn: ({ signal }) =>
      post<List<Task>>('/task/list', { id, kind, state, page, rows: pageSize }, signal).then(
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
      post<null>(`/task/${op}`, { id }),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['tasks'] }),
        client.invalidateQueries({ queryKey: ['status'] }),
        client.invalidateQueries({ queryKey: ['page'] }),
        client.invalidateQueries({ queryKey: ['memory'] })
      ])
    }
  })
  const reasons = taskReasonLabels(formatMessage)
  const reasonText = (reason?: string) => (reason ? (reasons[reason] ?? reason) : '—')
  const semantics = semanticLabels(formatMessage)
  const modes = organizeModeLabels(formatMessage)
  const kinds: Record<TaskKind, string> = {
    consolidate: formatMessage({ id: 'task.consolidate' }),
    correct: formatMessage({ id: 'task.correct' }),
    refresh_tags: formatMessage({ id: 'task.refresh_tags' }),
    organize: formatMessage({ id: 'task.organize' })
  }
  function duplicates(item: Task) {
    return item.result && 'duplicates' in item.result
      ? formatMessage({ id: 'organize.duplicates' }, { count: item.result.duplicates })
      : undefined
  }

  function outcome(item: Task) {
    if (item.kind === 'organize') {
      const duplicateResult = duplicates(item)
      const overview = item.draft?.page ?? (item.input.mode === 'group' ? undefined : item.pages[0])
      return (
        <Flex vertical>
          <span>
            {kinds.organize} · {modes[item.input.mode]}
            {overview && (
              <Link to={`/memory/${overview.id}`}>
                {formatMessage({ id: 'page.quotedTitle' }, { title: overview.title })}
              </Link>
            )}
          </span>
          {duplicateResult && <Typography.Text type="secondary">{duplicateResult}</Typography.Text>}
        </Flex>
      )
    }
    const page = item.pages[0]
    const count = item.pages.length
    if (item.kind === 'consolidate' && item.result && 'no_change' in item.result) {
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

  function taskStatus(item: Task) {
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

  function taskDescription(item: Task) {
    const reason = description(item)
    if (!reason) return compact ? null : '—'
    return (
      <Typography.Paragraph
        type={item.state === 'failed' ? 'danger' : 'secondary'}
        className="m-0"
        ellipsis={{ rows: compact ? 2 : 1, tooltip: reasonText(reason) }}
      >
        {reasonText(reason)}
      </Typography.Paragraph>
    )
  }

  function taskLinks(item: Task) {
    const target = new URLSearchParams(params)
    target.set('id', item.id)
    return (
      <Flex vertical={!compact} gap={compact ? 'middle' : 0} wrap="wrap" align="start">
        <Link to={`/tasks?${target}`}>{formatMessage({ id: 'task.detail' })}</Link>
        {item.conversation_id && (
          <Link to={`/agents/conversations/${item.conversation_id}`}>
            {formatMessage({ id: 'organize.viewProcess' })}
          </Link>
        )}
      </Flex>
    )
  }

  const columns: ProColumns<Task>[] = [
    {
      title: formatMessage({ id: 'task.result' }),
      render: (_, item) =>
        compact ? (
          <Flex vertical gap="small" className="wrap-anywhere">
            {outcome(item)}
            {taskStatus(item)}
            {taskDescription(item)}
            <Flex wrap="wrap" align="center" justify="space-between" gap="small">
              {taskLinks(item)}
              <Typography.Text type="secondary">{formatDateTime(item.created_at)}</Typography.Text>
            </Flex>
          </Flex>
        ) : (
          outcome(item)
        )
    },
    {
      title: formatMessage({ id: 'task.state' }),
      hideInTable: compact,
      key: 'status',
      width: 140,
      render: (_, item) => taskStatus(item)
    },
    {
      title: formatMessage({ id: 'task.description' }),
      hideInTable: compact,
      key: 'description',
      width: '30%',
      render: (_, item) => taskDescription(item)
    },
    {
      title: formatMessage({ id: 'organize.process' }),
      hideInTable: compact,
      key: 'process',
      width: 112,
      render: (_, item) => taskLinks(item)
    },
    {
      title: formatMessage({ id: 'log.time' }),
      hideInTable: compact,
      width: 160,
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

  function updateFilter(name: 'kind' | 'state', value?: TaskKind | 'failed') {
    const next = new URLSearchParams(params)
    next.delete('page')
    next.delete('id')
    if (value) next.set(name, value)
    else next.delete(name)
    setParams(next)
  }

  if (id) {
    const item = list.data?.items.find((entry) => entry.id === id)
    const back = new URLSearchParams(params)
    back.delete('id')
    const listUrl = back.size ? `/tasks?${back}` : '/tasks'
    const reason = item && description(item)
    const duplicateResult = item && duplicates(item)
    const state = item && status(item)
    const title = formatMessage({ id: 'task.detail' })
    return (
      <ConsolePage
        title={title}
        breadcrumb={{
          items: [
            { title: <Link to={listUrl}>{formatMessage({ id: 'task.list' })}</Link> },
            { title }
          ]
        }}
        extra={
          <Button loading={list.isFetching} onClick={() => void list.refetch()}>
            {formatMessage({ id: 'task.refresh' })}
          </Button>
        }
      >
        {list.error && <QueryError error={list.error} retry={() => void list.refetch()} />}
        {action.error && <TaskError error={action.error} />}
        {list.isPending ? (
          <Card variant="borderless">
            <Skeleton active />
          </Card>
        ) : item && state ? (
          <Card variant="borderless">
            <Flex vertical gap="large" className="wrap-anywhere">
              <Flex wrap="wrap" align="center" justify="space-between" gap="small">
                <Flex wrap="wrap" align="center" gap="small">
                  <Typography.Text strong>{kinds[item.kind]}</Typography.Text>
                  {item.kind === 'organize' && (
                    <Typography.Text type="secondary">{modes[item.input.mode]}</Typography.Text>
                  )}
                  <Tag color={state.color}>{state.label}</Tag>
                </Flex>
                {taskActions(item)}
              </Flex>
              <Typography.Text type="secondary">
                {formatMessage({ id: 'task.createdAt' })} · {formatDateTime(item.created_at)}
              </Typography.Text>
              {item.draft && (
                <Flex wrap="wrap" gap="small">
                  <Link to={`/drafts/${item.draft.id}`}>{formatMessage({ id: 'task.draft' })}</Link>
                  {item.draft.page && (
                    <Link to={`/memory/${item.draft.page.id}`}>{item.draft.page.title}</Link>
                  )}
                  {item.draft_count > 1 &&
                    formatMessage({ id: 'task.draftCount' }, { count: item.draft_count })}
                </Flex>
              )}
              {duplicateResult && <Typography.Text>{duplicateResult}</Typography.Text>}
              <TaskDetail
                task={item}
                reason={reason ? reasonText(reason) : undefined}
                failed={item.state === 'failed'}
                standalone
              />
            </Flex>
          </Card>
        ) : (
          !list.error && (
            <Card variant="borderless">
              <Empty description={formatMessage({ id: 'task.missing' })}>
                <Link to={listUrl}>{formatMessage({ id: 'task.list' })}</Link>
              </Empty>
            </Card>
          )
        )}
      </ConsolePage>
    )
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
      <ProTable<Task>
        rowKey="id"
        size="small"
        columns={columns}
        dataSource={list.data?.items}
        loading={list.isPending || action.isPending}
        scroll={compact ? undefined : { x: 800 }}
        tableLayout="fixed"
        search={false}
        headerTitle={
          <Flex wrap gap="small" align="center">
            <Select<TaskKind>
              allowClear
              className={compact ? 'app-select' : 'app-select-wide'}
              aria-label={formatMessage({ id: 'task.kind' })}
              placeholder={formatMessage({ id: 'memory.allKinds' })}
              value={kind}
              options={taskKinds.map((value) => ({ value, label: kinds[value] }))}
              onChange={(value) => updateFilter('kind', value)}
            />
            <Checkbox
              checked={state === 'failed'}
              onChange={(event) =>
                updateFilter('state', event.target.checked ? 'failed' : undefined)
              }
            >
              {formatMessage({ id: 'task.failedOnly' })}
            </Checkbox>
          </Flex>
        }
        options={{ reload: () => void list.refetch(), density: false, setting: false }}
        locale={{
          emptyText: list.error
            ? false
            : state === 'failed'
              ? formatMessage({ id: 'task.emptyFailed' })
              : kind
                ? formatMessage({ id: 'task.emptyKind' })
                : formatMessage({ id: 'task.empty' })
        }}
        expandable={
          compact
            ? undefined
            : {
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
              }
        }
        pagination={{
          simple: compact,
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

const TaskDetail: React.FC<{
  task: Task
  reason?: string
  failed: boolean
  standalone?: boolean
}> = ({ task, reason, failed, standalone }) => {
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
    <Flex
      vertical
      gap="middle"
      style={standalone ? undefined : { paddingInlineStart: token.paddingXL }}
    >
      {reason && (
        <Flex vertical gap="small">
          {label('task.description')}
          <Typography.Paragraph type={failed ? 'danger' : undefined} className="m-0">
            {reason}
          </Typography.Paragraph>
        </Flex>
      )}
      {task.input.instruction && (
        <Flex vertical gap="small">
          {label('task.originalInstruction')}
          <Typography.Paragraph className="m-0 whitespace-pre-wrap">
            {task.input.instruction}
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
