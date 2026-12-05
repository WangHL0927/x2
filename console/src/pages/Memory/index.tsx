import { ProList } from '@ant-design/pro-components'
import { useQuery } from '@tanstack/react-query'
import { Link, useIntl, useSearchParams } from '@umijs/max'
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Empty,
  Flex,
  Grid,
  Input,
  Pagination,
  Select,
  Switch,
  Tag,
  Typography
} from 'antd'
import dayjs from 'dayjs'
import 'dayjs/locale/zh-cn'
import relativeTime from 'dayjs/plugin/relativeTime'
import { useEffect, useState } from 'react'
import { useProjects, useSpaces } from '@/api/catalog'
import { post } from '@/api/client'
import { getSession } from '@/api/session'
import { useDraftStatus } from '@/api/status'
import { useTaskCreation } from '@/api/tasks'
import type { Hit, SearchResults } from '@/api/types'
import ConsolePage from '@/components/ConsolePage'
import KindTag from '@/components/KindTag'
import QueryError from '@/components/QueryError'
import { TaskCreated, TaskError } from '@/components/TaskNotice'
import { formatSpace } from '@/labels'
import { type Kind, semanticLabels } from '@/semantics'
import { formatDay } from '@/utils/datetime'
import MarkdownSnippet from './MarkdownSnippet'

dayjs.extend(relativeTime)

type GroupHeading = { heading: string }

const defaultPageSize = 20
const pageSizes = [10, defaultPageSize, 50]
const recent = 'updated'

function summary(snippet: string) {
  return (
    snippet && (
      <Typography.Paragraph ellipsis={{ rows: 1 }} className="app-memory-summary" type="secondary">
        <MarkdownSnippet markdown={snippet} />
      </Typography.Paragraph>
    )
  )
}

const Memory: React.FC = () => {
  const { formatMessage } = useIntl()
  const narrow = !Grid.useBreakpoint().sm
  const [params, setParams] = useSearchParams()
  const detailSearch = params.size ? `?${new URLSearchParams({ from: params.toString() })}` : ''
  const q = params.get('q')?.trim().slice(0, 512) ?? ''
  const [searchText, setSearchText] = useState(q)
  useEffect(() => setSearchText(q), [q])
  const wantedSpace = params.get('space')
  const wantedProject = params.get('project')
  const wantedKind = params.get('kind')
  const sort = !q || params.get('sort') === recent ? recent : undefined
  const hasNegativeFeedback = params.get('negative') === '1'
  const needsReview = params.get('review') === '1'
  const wantedPage = Number(params.get('page'))
  const page =
    Number.isInteger(wantedPage) && wantedPage > 0 && wantedPage <= 2147483647 ? wantedPage : 1
  const wantedRows = Number(params.get('rows'))
  const rows = pageSizes.includes(wantedRows) ? wantedRows : defaultPageSize

  const semantics = semanticLabels(formatMessage)
  const ownSpace = `user:${getSession()?.username}`
  const spaces = useSpaces()
  const projects = useProjects()
  const status = useDraftStatus()
  const task = useTaskCreation()
  const [chosen, setChosen] = useState<string[]>([])
  const selectionScope = params.toString()
  // biome-ignore lint/correctness/useExhaustiveDependencies: Search URL changes reset the selected results.
  useEffect(() => setChosen([]), [selectionScope])
  const selectedSpace = spaces.data?.find((item) => item.space === wantedSpace)?.space
  const selectedProject = projects.data?.find(({ id }) => id === wantedProject)
  const selectedKind =
    wantedKind && Object.hasOwn(semantics.kind, wantedKind) ? (wantedKind as Kind) : undefined
  const filtered = Boolean(
    q || wantedSpace || wantedKind || wantedProject || hasNegativeFeedback || needsReview
  )
  const canSearch = spaces.isSuccess && (!wantedProject || projects.isSuccess)
  const reviewCount = useQuery({
    queryKey: ['memory', 'review-count'],
    queryFn: async ({ signal }) =>
      (await post<SearchResults>('/memory/query', { rows: 1, needs_review: true }, signal)).result
        .total
  })
  const query = {
    spaces: selectedSpace ? [selectedSpace] : undefined,
    project: selectedProject?.name,
    project_only: selectedProject ? true : undefined,
    kind: selectedKind,
    has_negative_feedback: hasNegativeFeedback || undefined,
    needs_review: needsReview || undefined,
    sort,
    page,
    rows,
    q
  }
  const results = useQuery({
    queryKey: ['memory', query],
    enabled: canSearch,
    queryFn: async ({ signal }) =>
      (await post<SearchResults>('/memory/query', query, signal)).result
  })
  const hits = results.data?.hits ?? []
  const pinned = q ? (results.data?.pinned ?? []) : []
  const selectedHits = hits.filter(({ id }) => chosen.includes(id))
  const groupAnchor = selectedHits[0]
  const canWrite = new Set(
    spaces.data?.filter((space) => space.access === 'write').map(({ space }) => space)
  )
  const showSelection = hits.some(({ space, kind }) => kind !== 'rule' && canWrite.has(space))
  const total = results.data?.total ?? 0
  const lastPage = Math.max(1, Math.ceil(total / rows))
  const correctingPage = results.isSuccess && page > lastPage
  const processing = status.data?.sections.drafts.counts.processing ?? 0
  const emptyLibrary = !filtered && spaces.data?.every(({ page_count }) => page_count === 0)
  const reviewLabel =
    reviewCount.data === undefined
      ? formatMessage({ id: 'review.needs_review' })
      : formatMessage({ id: 'status.needsReview' }, { count: reviewCount.data })

  useEffect(() => {
    if (!correctingPage || results.isFetching) return
    const next = new URLSearchParams(params)
    next.set('page', String(lastPage))
    setParams(next, { replace: true })
  }, [correctingPage, lastPage, params, results.isFetching, setParams])

  function updateSearch(values: Record<string, string>) {
    const next = new URLSearchParams(params)
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    setParams(next)
  }

  function clearFilters() {
    setSearchText('')
    updateSearch({
      q: '',
      space: '',
      project: '',
      kind: '',
      negative: '',
      review: '',
      sort: '',
      page: ''
    })
  }

  const empty = results.data && !results.error && (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        emptyLibrary
          ? processing > 0
            ? formatMessage({ id: 'memory.processing' }, { count: processing })
            : formatMessage({ id: 'memory.empty' })
          : formatMessage({ id: 'memory.noResults' })
      }
    >
      {emptyLibrary && <Link to="/agents">{formatMessage({ id: 'memory.emptyAgentLink' })}</Link>}
    </Empty>
  )
  const groupedHits = sort
    ? Array.from(
        Map.groupBy(hits, (hit) => formatDay(hit.updated_at)),
        ([heading, group]) => [{ heading }, ...group]
      ).flat()
    : hits
  const items: (Hit | GroupHeading)[] = correctingPage
    ? []
    : pinned.length > 0
      ? [{ heading: semantics.kind.rule.label }, ...pinned, ...groupedHits]
      : groupedHits

  return (
    <ConsolePage title={formatMessage({ id: 'menu.memory.library' })}>
      {spaces.error && <QueryError error={spaces.error} retry={() => void spaces.refetch()} />}
      {projects.error && (
        <QueryError error={projects.error} retry={() => void projects.refetch()} />
      )}
      {results.error && <QueryError error={results.error} retry={() => void results.refetch()} />}
      {results.data?.degraded && !correctingPage && (
        <Alert type="warning" showIcon title={formatMessage({ id: 'memory.vectorDegraded' })} />
      )}
      {task.isSuccess && <TaskCreated />}
      {task.error && <TaskError error={task.error} />}
      <Card variant="borderless">
        <Flex vertical gap="middle">
          <Input.Search
            aria-label={formatMessage({ id: 'memory.search' })}
            placeholder={formatMessage({ id: 'memory.placeholder' })}
            value={searchText}
            maxLength={512}
            allowClear
            disabled={!spaces.isSuccess}
            onChange={(event) => setSearchText(event.target.value)}
            onSearch={(value) => {
              const nextQuery = value.trim().slice(0, 512)
              setSearchText(nextQuery)
              updateSearch({
                q: nextQuery,
                sort: q && nextQuery ? (sort ?? '') : '',
                page: '1'
              })
            }}
          />
          <Flex justify="space-between" align="center" gap="small" wrap="wrap">
            <Flex align="center" gap="small" wrap="wrap">
              <Select
                aria-label={formatMessage({ id: 'page.kind' })}
                className="app-filter-select"
                placeholder={formatMessage({ id: 'memory.allKinds' })}
                options={Object.entries(semantics.kind).map(([value, { label }]) => ({
                  value,
                  label
                }))}
                value={selectedKind}
                onChange={(value) => updateSearch({ kind: value ?? '', page: '1' })}
                allowClear
              />
              <Select
                aria-label={formatMessage({ id: 'memory.project' })}
                className="app-filter-select"
                placeholder={formatMessage({ id: 'memory.allProjects' })}
                options={projects.data?.map(({ id, name }) => ({ value: id, label: name }))}
                value={selectedProject?.id}
                onChange={(value) => updateSearch({ project: value ?? '', page: '1' })}
                allowClear
                loading={projects.isPending}
              />
              <Select
                aria-label={formatMessage({ id: 'memory.space' })}
                className="app-filter-select"
                placeholder={formatMessage({ id: 'memory.allSpaces' })}
                options={spaces.data?.map(({ space }) => ({
                  value: space,
                  label: formatSpace(space, formatMessage)
                }))}
                value={selectedSpace}
                onChange={(value) => updateSearch({ space: value ?? '', page: '1' })}
                allowClear
                loading={spaces.isPending}
              />
              <Flex align="center" gap="small">
                <Switch
                  aria-label={semantics.negativeFeedback.label}
                  checked={hasNegativeFeedback}
                  onChange={(checked) => updateSearch({ negative: checked ? '1' : '', page: '1' })}
                />
                <Typography.Text>{semantics.negativeFeedback.label}</Typography.Text>
              </Flex>
              <Flex align="center" gap="small">
                <Switch
                  aria-label={reviewLabel}
                  checked={needsReview}
                  onChange={(checked) => updateSearch({ review: checked ? '1' : '', page: '1' })}
                />
                <Typography.Text>{reviewLabel}</Typography.Text>
              </Flex>
              {filtered && (
                <Button onClick={clearFilters}>
                  {formatMessage({ id: 'common.clearFilters' })}
                </Button>
              )}
            </Flex>
            <Select
              aria-label={formatMessage({ id: 'memory.sort' })}
              value={sort ?? ''}
              options={[
                { value: recent, label: formatMessage({ id: 'memory.recentAdmission' }) },
                { value: '', label: formatMessage({ id: 'memory.defaultSort' }), disabled: !q }
              ]}
              onChange={(value) => updateSearch({ sort: value, page: '1' })}
            />
          </Flex>
        </Flex>
      </Card>
      <Card variant="borderless">
        {selectedHits.length > 0 && (
          <Flex gap="small" align="center">
            <Typography.Text>
              {formatMessage({ id: 'memory.selected' }, { count: selectedHits.length })}
            </Typography.Text>
            <Button
              loading={task.isPending}
              disabled={selectedHits.length < 2}
              onClick={() =>
                task.mutate(
                  { kind: 'consolidate', page_ids: selectedHits.map(({ id }) => id) },
                  { onSuccess: () => setChosen([]) }
                )
              }
            >
              {formatMessage({ id: 'page.organize' })}
            </Button>
          </Flex>
        )}
        <ProList<Hit | GroupHeading>
          className="app-memory-list"
          cardProps={false}
          rowKey={(item) => ('heading' in item ? `heading:${item.heading}` : item.id)}
          dataSource={items}
          loading={
            correctingPage ||
            spaces.isPending ||
            (Boolean(wantedProject) && projects.isPending) ||
            results.isLoading
          }
          locale={{ emptyText: empty || false }}
          columns={[
            {
              listSlot: 'title',
              render: (_, hit) =>
                'heading' in hit ? (
                  <Typography.Text type="secondary">{hit.heading}</Typography.Text>
                ) : (
                  <Flex align="center" gap="small" wrap="wrap">
                    {showSelection && (
                      <Checkbox
                        aria-label={formatMessage({ id: 'task.choose' }, { title: hit.title })}
                        checked={chosen.includes(hit.id)}
                        disabled={
                          hit.kind === 'rule' ||
                          !canWrite.has(hit.space) ||
                          task.isPending ||
                          Boolean(groupAnchor && groupAnchor.space !== hit.space) ||
                          (selectedHits.length >= 8 && !chosen.includes(hit.id))
                        }
                        onChange={(event) => {
                          task.reset()
                          setChosen((keys) =>
                            event.target.checked
                              ? [...keys, hit.id]
                              : keys.filter((key) => key !== hit.id)
                          )
                        }}
                      />
                    )}
                    <Link
                      to={`/memory/${hit.id}${detailSearch}`}
                      title={hit.title}
                      className="app-memory-title"
                    >
                      {hit.title}
                    </Link>
                    {hit.kind !== 'knowledge' && <KindTag kind={hit.kind} />}
                    {hit.change === 'created' ? (
                      <Tag color="success">{formatMessage({ id: 'memory.changeCreated' })}</Tag>
                    ) : (
                      <Tag color="processing">{formatMessage({ id: 'memory.changeUpdated' })}</Tag>
                    )}
                  </Flex>
                )
            },
            {
              listSlot: 'description',
              render: (_, item) => ('heading' in item || !q ? null : summary(item.snippet))
            },
            {
              listSlot: 'aside',
              render: (_, hit) =>
                'heading' in hit ? null : (
                  <Typography.Text type="secondary" className="app-meta">
                    {[
                      ...hit.projects,
                      ...(hit.space === ownSpace ? [] : [formatSpace(hit.space, formatMessage)]),
                      dayjs(hit.updated_at).locale('zh-cn').fromNow()
                    ].join(' · ')}
                  </Typography.Text>
                )
            }
          ]}
        />
        {results.data && !correctingPage && (
          <Pagination
            align="end"
            simple={narrow}
            current={page}
            pageSize={rows}
            total={total}
            showTotal={
              narrow
                ? undefined
                : // Pinned matches are listed separately but still count as results.
                  (count) => formatMessage({ id: 'memory.total' }, { total: count + pinned.length })
            }
            showSizeChanger={!narrow}
            pageSizeOptions={pageSizes}
            onChange={(next, size) => updateSearch({ page: String(next), rows: String(size) })}
          />
        )}
      </Card>
    </ConsolePage>
  )
}

export default Memory
