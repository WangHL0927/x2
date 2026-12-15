import { DownOutlined, LinkOutlined, UpOutlined } from '@ant-design/icons'
import { type ProColumns, type ProFormInstance, ProTable } from '@ant-design/pro-components'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link, useIntl, useSearchParams } from '@umijs/max'
import { Button, Empty, Flex, Grid, Tag, Tooltip, Typography } from 'antd'
import { useEffect, useRef } from 'react'
import { useProjects } from '@/api/catalog'
import { post } from '@/api/client'
import type { Agent, DraftSummary, Items } from '@/api/types'
import ConsolePage from '@/components/ConsolePage'
import DatetimeRangeSelector from '@/components/DatetimeRangeSelector'
import KindTag from '@/components/KindTag'
import QueryError from '@/components/QueryError'
import { operationLabels, reviewReasonLabels } from '@/labels'
import Section from '@/pages/Observe/Section'
import { useObserveStatus } from '@/pages/Observe/useObserveStatus'
import { type DraftState, type Kind, semanticLabels } from '@/semantics'
import { formatDateTime } from '@/utils/datetime'
import { draftPageSize, listDrafts } from './queue'
import DraftStats from './Stats'

type StateFilter =
  | 'errors'
  | 'attention'
  | 'queued_human'
  | 'pending'
  | 'admitted'
  | 'rejected'
  | 'all'
type Filters = {
  state: StateFilter
  q?: string
  kind?: Kind[]
  project?: string[]
  submitter?: string[]
}
const defaultFilter = 'attention'
const statesByFilter: Record<StateFilter, DraftState[] | undefined> = {
  attention: undefined,
  errors: ['pending'],
  queued_human: ['queued_human'],
  pending: ['pending'],
  admitted: ['approved', 'merged'],
  rejected: ['rejected'],
  all: ['pending', 'queued_human', 'approved', 'merged', 'rejected']
}

function filtersFromSearch(
  params: URLSearchParams,
  semantics: ReturnType<typeof semanticLabels>
): Filters {
  const state = params.get('state')
  return {
    state: state && Object.hasOwn(statesByFilter, state) ? (state as StateFilter) : defaultFilter,
    q: params.get('q')?.trim().slice(0, 512),
    kind: (Object.keys(semantics.kind) as Kind[]).filter((kind) =>
      params.getAll('kind').includes(kind)
    ),
    project: params.getAll('project'),
    submitter: params.getAll('submitter')
  }
}

const Drafts: React.FC = () => {
  const { formatMessage } = useIntl()
  const [params, setParams] = useSearchParams()
  const semantics = semanticLabels(formatMessage)
  const reviewReasons = reviewReasonLabels(formatMessage)
  const operations = operationLabels(formatMessage)
  const fallbackTitle = formatMessage({ id: 'draft.untitled' })
  const unset = formatMessage({ id: 'common.unset' })
  const datetime = (date: string | null) => (date ? formatDateTime(date) : unset)
  const filters = filtersFromSearch(params, semantics)
  const initialFilters = useRef(filters).current
  const { state: stateFilter, q, kind, project, submitter } = filters
  const requestedPage = Number(params.get('page'))
  const page =
    Number.isInteger(requestedPage) && requestedPage > 0 && requestedPage <= 2147483647
      ? requestedPage
      : 1
  const detailSearch = params.size ? `?${new URLSearchParams({ from: params.toString() })}` : ''
  const form = useRef<ProFormInstance<Filters> | undefined>(undefined)

  const status = useObserveStatus(['drafts'])
  const projects = useProjects()
  const user = useQuery({
    queryKey: ['draft-submitter-user'],
    queryFn: ({ signal }) =>
      post<{ id: string; username: string }>('/auth/me', {}, signal).then(({ result }) => result)
  })
  const agents = useQuery({
    queryKey: ['agents'],
    queryFn: ({ signal }) =>
      post<Items<Agent>>('/agent/list', {}, signal).then(({ result }) => result.items)
  })
  const listFilters = {
    attention: stateFilter === 'attention' || stateFilter === 'errors' ? true : undefined,
    state: statesByFilter[stateFilter],
    kind: kind?.length ? kind : undefined,
    project: project?.length ? project : undefined,
    q: q || undefined,
    submitter: submitter?.length ? submitter : undefined
  }
  const listKey = ['drafts', page, listFilters]
  const drafts = useQuery({
    queryKey: listKey,
    queryFn: ({ signal }) => listDrafts(page, listFilters, signal),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000
  })
  const items = drafts.isPlaceholderData ? [] : (drafts.data?.items ?? [])
  const total = drafts.data?.total ?? 0
  const submitterOptions = new Map(
    items.flatMap(({ submitter }) =>
      submitter?.name ? [[`${submitter.type}:${submitter.id}`, submitter.name]] : []
    )
  )
  if (user.data) submitterOptions.set(`user:${user.data.id}`, user.data.username)
  for (const agent of agents.data ?? []) submitterOptions.set(`agent:${agent.id}`, agent.name)
  const filterLocation = params.toString()
  // biome-ignore lint/correctness/useExhaustiveDependencies: Sync the form when the URL changes.
  useEffect(() => {
    form.current?.setFieldsValue({ state: stateFilter, kind, project, submitter })
  }, [filterLocation])
  useEffect(() => form.current?.setFieldsValue({ q }), [q])

  useEffect(() => {
    if (!drafts.data || drafts.isPlaceholderData) return
    const lastPage = Math.max(1, Math.ceil(drafts.data.total / draftPageSize))
    if (page > lastPage) {
      const next = new URLSearchParams(params)
      next.set('page', String(lastPage))
      setParams(next, { replace: true })
    }
  }, [drafts.data, drafts.isPlaceholderData, page, params, setParams])

  function updateFilters(values: Filters) {
    const next = new URLSearchParams(params)
    for (const key of ['page', 'state', 'q', 'kind', 'project', 'submitter']) next.delete(key)
    if (values.state && values.state !== defaultFilter) next.set('state', values.state)
    if (values.q?.trim()) next.set('q', values.q.trim().slice(0, 512))
    for (const key of ['kind', 'project', 'submitter'] as const) {
      for (const value of values[key] ?? []) next.append(key, value)
    }
    if (next.toString() !== params.toString()) setParams(next)
  }

  function clearFilters(state: StateFilter = defaultFilter) {
    const values = { state, q: '', kind: [], project: [], submitter: [] }
    form.current?.setFieldsValue(values)
    updateFilters(values)
  }

  function searchSelect(
    key: keyof Filters,
    title: string,
    options: { value: string; label: string }[],
    multiple = false,
    loading = false
  ): ProColumns<DraftSummary> {
    return {
      title,
      dataIndex: key,
      hideInTable: true,
      valueType: 'select',
      fieldProps: {
        className: 'app-filter-select',
        'aria-label': title,
        virtual: false,
        mode: multiple ? 'multiple' : undefined,
        options,
        loading,
        allowClear: multiple
      }
    }
  }

  const searchColumns: ProColumns<DraftSummary>[] = [
    searchSelect('state', formatMessage({ id: 'draft.filter' }), [
      { value: defaultFilter, label: formatMessage({ id: 'draft.needsAttention' }) },
      { value: 'errors', label: formatMessage({ id: 'draft.reviewError' }) },
      { value: 'queued_human', label: semantics.draft_state.queued_human.label },
      { value: 'pending', label: semantics.draft_state.pending.label },
      { value: 'admitted', label: formatMessage({ id: 'draft.admittedFilter' }) },
      { value: 'rejected', label: semantics.draft_state.rejected.label },
      { value: 'all', label: formatMessage({ id: 'draft.all' }) }
    ]),
    {
      title: formatMessage({ id: 'draft.search' }),
      dataIndex: 'q',
      hideInTable: true,
      fieldProps: {
        'aria-label': formatMessage({ id: 'draft.search' }),
        placeholder: formatMessage({ id: 'draft.search' }),
        maxLength: 512
      }
    },
    searchSelect(
      'kind',
      formatMessage({ id: 'page.kind' }),
      Object.entries(semantics.kind).map(([value, { label }]) => ({ value, label })),
      true
    ),
    searchSelect(
      'project',
      formatMessage({ id: 'memory.project' }),
      projects.data?.map(({ id, name }) => ({ value: id, label: name })) ?? [],
      true,
      projects.isPending
    ),
    searchSelect(
      'submitter',
      formatMessage({ id: 'draft.authorFilter' }),
      Array.from(submitterOptions, ([value, label]) => ({ value, label })),
      true,
      user.isPending || agents.isPending
    )
  ]
  const compact = Grid.useBreakpoint().md === false
  const draftState = (draft: DraftSummary) =>
    draft.state === 'pending' && draft.review_error !== null ? (
      <Tag color="error">{formatMessage({ id: 'draft.reviewError' })}</Tag>
    ) : (
      <Tag color={semantics.draft_state[draft.state].color}>
        {semantics.draft_state[draft.state].label}
      </Tag>
    )
  const errorReason = (draft: DraftSummary) =>
    draft.state === 'pending' &&
    draft.review_error !== null && (
      <Typography.Text type="secondary" className="wrap-anywhere">
        {reviewReasons[draft.review_error] ?? reviewReasons.unknown}
      </Typography.Text>
    )
  const draftTitle = (draft: DraftSummary) => {
    const title = draft.title || fallbackTitle
    const mergeLabel =
      draft.merge_target_id && draft.merge_target_title
        ? formatMessage({ id: 'draft.mergeTargetLink' }, { title: draft.merge_target_title })
        : undefined
    return (
      <Flex align="center" gap="small">
        <Tooltip title={title} trigger={['hover', 'focus']}>
          <Link
            className={compact ? 'wrap-anywhere' : 'app-draft-record-title'}
            to={`/drafts/${draft.id}${detailSearch}`}
          >
            {title}
          </Link>
        </Tooltip>
        {draft.merge_target_id && mergeLabel && (
          <Tooltip title={mergeLabel}>
            <Link to={`/memory/${draft.merge_target_id}`} aria-label={mergeLabel}>
              <LinkOutlined aria-hidden="true" />
            </Link>
          </Tooltip>
        )}
      </Flex>
    )
  }
  const draftKind = (draft: DraftSummary) => {
    const kind = draft.proposed.kind ?? draft.target?.kind
    return kind ? <KindTag kind={kind} /> : unset
  }
  const draftTimes = (draft: DraftSummary) => (
    <Flex vertical>
      <span>
        {formatMessage({ id: 'draft.submittedAt' })} {datetime(draft.created_at)}
      </span>
      {draft.decided_at && (
        <span>
          {formatMessage({ id: 'draft.decidedAt' })} {datetime(draft.decided_at)}
        </span>
      )}
    </Flex>
  )

  const compactColumn: ProColumns<DraftSummary> = {
    title: formatMessage({ id: 'memory.title' }),
    key: 'record',
    search: false,
    render: (_, draft) => (
      <Flex vertical gap="small" className="wrap-anywhere">
        {draftTitle(draft)}
        <Flex gap="small" align="center" wrap>
          {draftState(draft)}
          {operations[draft.op]}
          {draftKind(draft)}
        </Flex>
        {errorReason(draft)}
        <Typography.Text>{draft.submitter?.name ?? unset}</Typography.Text>
        <div>{draftTimes(draft)}</div>
      </Flex>
    )
  }
  const detailColumns: ProColumns<DraftSummary>[] = [
    {
      title: formatMessage({ id: 'draft.filter' }),
      key: 'stateLabel',
      search: false,
      render: (_, draft) => (
        <Flex vertical align="start" gap={4}>
          {draftState(draft)}
          {errorReason(draft)}
        </Flex>
      )
    },
    {
      title: formatMessage({ id: 'draft.operation' }),
      key: 'op',
      search: false,
      render: (_, draft) => operations[draft.op]
    },
    {
      title: formatMessage({ id: 'memory.title' }),
      key: 'title',
      search: false,
      width: '30%',
      render: (_, draft) => draftTitle(draft)
    },
    {
      title: formatMessage({ id: 'draft.submitter' }),
      key: 'author',
      search: false,
      render: (_, draft) => draft.submitter?.name ?? unset
    },
    {
      title: formatMessage({ id: 'page.kind' }),
      key: 'kindLabel',
      search: false,
      render: (_, draft) => draftKind(draft)
    },
    {
      title: formatMessage({ id: 'draft.timestamps' }),
      key: 'timestamps',
      search: false,
      render: (_, draft) => draftTimes(draft)
    }
  ]

  const filtered =
    q ||
    kind?.length ||
    project?.length ||
    submitter?.length ||
    (stateFilter !== 'all' && stateFilter !== defaultFilter)
  const defaultQueue = !filtered && stateFilter === defaultFilter
  const showLoading = drafts.isPending || drafts.isPlaceholderData

  return (
    <ConsolePage title={formatMessage({ id: 'menu.memory.drafts' })}>
      {projects.error && (
        <QueryError error={projects.error} retry={() => void projects.refetch()} />
      )}
      {drafts.error && <QueryError error={drafts.error} retry={() => void drafts.refetch()} />}
      <ProTable<DraftSummary, Filters>
        rowKey="id"
        columns={[...searchColumns, ...(compact ? [compactColumn] : detailColumns)]}
        dataSource={items}
        size="small"
        tableLayout="fixed"
        scroll={compact ? undefined : { x: 880 }}
        loading={showLoading}
        formRef={form}
        form={{
          initialValues: initialFilters,
          onValuesChange: (changed: Partial<Filters>, values: Partial<Filters>) => {
            if ('q' in changed && changed.q !== '') return
            updateFilters({
              ...values,
              state: values.state ?? stateFilter,
              q: 'q' in changed ? '' : q
            })
          }
        }}
        search={{
          labelWidth: 'auto',
          ...(compact && {
            collapseRender: (collapsed: boolean) => (
              <Button
                type="text"
                size="small"
                aria-label={formatMessage({ id: 'memory.filters' })}
                aria-expanded={!collapsed}
                icon={collapsed ? <DownOutlined /> : <UpOutlined />}
              />
            )
          })
        }}
        onSubmit={updateFilters}
        onReset={() => clearFilters()}
        options={{ reload: () => void drafts.refetch(), density: false, setting: false }}
        locale={{
          emptyText:
            showLoading || drafts.error ? (
              false
            ) : (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  filtered
                    ? formatMessage({ id: 'draft.emptyFilter' })
                    : defaultQueue
                      ? formatMessage({ id: 'draft.emptyQueue' })
                      : formatMessage({ id: 'draft.emptyRecords' })
                }
              >
                {(filtered || defaultQueue) && (
                  <Button onClick={() => clearFilters(defaultQueue ? 'all' : defaultFilter)}>
                    {defaultQueue
                      ? formatMessage({ id: 'draft.viewAll' })
                      : formatMessage({ id: 'common.clearFilters' })}
                  </Button>
                )}
              </Empty>
            )
        }}
        pagination={{
          simple: compact,
          current: page,
          pageSize: draftPageSize,
          total,
          showSizeChanger: false,
          hideOnSinglePage: true,
          onChange: (nextPage) => {
            const next = new URLSearchParams(params)
            next.set('page', String(nextPage))
            setParams(next)
          }
        }}
      />
      <Section
        title={formatMessage({ id: 'status.drafts' })}
        extra={<DatetimeRangeSelector value={status.selection} onChange={status.updateRange} />}
      >
        {status.error && <QueryError error={status.error} retry={() => void status.refetch()} />}
        {status.data && <DraftStats drafts={status.data.sections.drafts} />}
      </Section>
    </ConsolePage>
  )
}

export default Drafts
