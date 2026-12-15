import { DownOutlined, MessageOutlined, UpOutlined } from '@ant-design/icons'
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
  Steps,
  Switch,
  Tag,
  Typography
} from 'antd'
import { useEffect, useId, useRef, useState } from 'react'
import { useProjects, useSpaces } from '@/api/catalog'
import { post } from '@/api/client'
import { getSession } from '@/api/session'
import { useStatusSummary } from '@/api/status'
import { useTaskCreation } from '@/api/tasks'
import type { Hit, SearchResults } from '@/api/types'
import ConsolePage from '@/components/ConsolePage'
import KindTag from '@/components/KindTag'
import QueryError from '@/components/QueryError'
import { CorrectionLink, TaskCreated, TaskError } from '@/components/TaskNotice'
import { formatSpace } from '@/labels'
import { type Kind, semanticLabels } from '@/semantics'
import { formatDay, formatRelativeTime } from '@/utils/datetime'
import MarkdownSnippet from './MarkdownSnippet'

type GroupHeading = { heading: string }

const defaultPageSize = 20
const pageSizes = [10, defaultPageSize, 50]
const recent = 'updated'

function summary(snippet: string, mobile: boolean) {
  return (
    snippet && (
      <Typography.Paragraph
        ellipsis={{ rows: mobile ? 2 : 1 }}
        className="app-memory-summary"
        type="secondary"
      >
        <MarkdownSnippet markdown={snippet} />
      </Typography.Paragraph>
    )
  )
}

const Memory: React.FC = () => {
  const { formatMessage, locale } = useIntl()
  const { sm } = Grid.useBreakpoint()
  const narrow = !sm
  const mobileFilters = sm === false
  const [filtersExpanded, setFiltersExpanded] = useState(false)
  const filterPanelId = useId()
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
  const cold = params.get('cold') === '1'
  const untagged = params.get('untagged') === '1'
  const wantedPage = Number(params.get('page'))
  const page =
    Number.isInteger(wantedPage) && wantedPage > 0 && wantedPage <= 2147483647 ? wantedPage : 1
  const wantedRows = Number(params.get('rows'))
  const rows = pageSizes.includes(wantedRows) ? wantedRows : defaultPageSize

  const semantics = semanticLabels(formatMessage)
  const ownSpace = `user:${getSession()?.username}`
  const spaces = useSpaces()
  const projects = useProjects()
  const status = useStatusSummary()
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
    q ||
      wantedSpace ||
      wantedKind ||
      wantedProject ||
      hasNegativeFeedback ||
      needsReview ||
      cold ||
      untagged
  )
  const canSearch = spaces.isSuccess && (!wantedProject || projects.isSuccess)
  const reviewNotice = status.data?.notices.find((notice) => notice.type === 'pages_needs_review')
  const reviewCount = reviewNotice && 'count' in reviewNotice ? reviewNotice.count : 0
  const emptyLibrary = !filtered && spaces.data?.every(({ page_count }) => page_count === 0)
  const attention = status.data?.sections.drafts.counts.attention ?? 0
  const processing = status.data?.sections.drafts.counts.processing ?? 0
  const pending = attention > 0 || processing > 0
  const query = {
    spaces: selectedSpace ? [selectedSpace] : undefined,
    project: selectedProject?.name,
    project_only: selectedProject ? true : undefined,
    kind: selectedKind,
    has_negative_feedback: hasNegativeFeedback || undefined,
    needs_review: needsReview || undefined,
    cold: cold || undefined,
    untagged: untagged || undefined,
    sort,
    page,
    rows,
    q
  }
  const results = useQuery<SearchResults>({
    queryKey: ['memory', query],
    enabled: canSearch,
    // An empty library can get its first page while other drafts are still waiting.
    refetchInterval: ({ state }) =>
      (!q && needsReview) || (emptyLibrary && pending && state.data?.total === 0) ? 30_000 : false,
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
  const failure = status.data?.notices.find((notice) => notice.type === 'tasks_failed')
  const failures = failure && 'count' in failure ? failure.count : 0
  const reviewLabel =
    !status.data || status.error
      ? formatMessage({ id: 'review.needs_review' })
      : formatMessage({ id: 'status.needsReview' }, { count: reviewCount })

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
      cold: '',
      untagged: '',
      sort: '',
      page: ''
    })
  }

  const filterSelectClass = mobileFilters ? undefined : 'app-filter-select'
  const filterSelectStyle = mobileFilters ? { inlineSize: '100%' } : undefined
  const hasSortOverride = Boolean(q && sort === recent)
  const activeFilters = [
    wantedKind && ['kind', selectedKind ? semantics.kind[selectedKind].label : wantedKind],
    wantedProject && ['project', selectedProject?.name ?? wantedProject],
    wantedSpace && [
      'space',
      selectedSpace ? formatSpace(selectedSpace, formatMessage) : wantedSpace
    ],
    cold && ['cold', formatMessage({ id: 'status.coldPages' })],
    untagged && ['untagged', formatMessage({ id: 'status.untagged' })],
    hasNegativeFeedback && ['negative', semantics.negativeFeedback.label],
    hasSortOverride && ['sort', formatMessage({ id: 'memory.recentAdmission' })]
  ].filter((entry): entry is string[] => Boolean(entry))
  const additionalFilters = (
    <>
      <Select
        aria-label={formatMessage({ id: 'page.kind' })}
        className={filterSelectClass}
        style={filterSelectStyle}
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
        className={filterSelectClass}
        style={filterSelectStyle}
        placeholder={formatMessage({ id: 'memory.allProjects' })}
        options={projects.data?.map(({ id, name }) => ({ value: id, label: name }))}
        value={selectedProject?.id}
        onChange={(value) => updateSearch({ project: value ?? '', page: '1' })}
        allowClear
        loading={projects.isPending}
      />
      <Select
        aria-label={formatMessage({ id: 'memory.space' })}
        className={filterSelectClass}
        style={filterSelectStyle}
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
    </>
  )
  const reviewFilter = (
    <Flex align="center" gap="small">
      <Switch
        aria-label={reviewLabel}
        checked={needsReview}
        onChange={(checked) => updateSearch({ review: checked ? '1' : '', page: '1' })}
      />
      <Typography.Text>{reviewLabel}</Typography.Text>
    </Flex>
  )
  const sortFilter = (
    <Select
      aria-label={formatMessage({ id: 'memory.sort' })}
      value={sort ?? ''}
      style={filterSelectStyle}
      options={[
        { value: recent, label: formatMessage({ id: 'memory.recentAdmission' }) },
        { value: '', label: formatMessage({ id: 'memory.defaultSort' }), disabled: !q }
      ]}
      onChange={(value) => updateSearch({ sort: value, page: '1' })}
    />
  )
  const filterToggle = (
    <Button
      aria-controls={filterPanelId}
      aria-expanded={filtersExpanded}
      icon={filtersExpanded ? <UpOutlined aria-hidden /> : <DownOutlined aria-hidden />}
      onClick={() => setFiltersExpanded(!filtersExpanded)}
    >
      {formatMessage({ id: 'memory.filters' })}
    </Button>
  )
  const clearFiltersButton = (
    <Button onClick={clearFilters}>{formatMessage({ id: 'common.clearFilters' })}</Button>
  )

  const reviewOnly =
    needsReview &&
    !q &&
    !wantedSpace &&
    !wantedKind &&
    !wantedProject &&
    !hasNegativeFeedback &&
    !cold &&
    !untagged
  const attentionLinks = !status.error && (attention > 0 || failures > 0) && (
    <Flex gap="middle" wrap>
      {attention > 0 && (
        <Link to="/drafts">{formatMessage({ id: 'memory.drafts' }, { count: attention })}</Link>
      )}
      {failures > 0 && (
        <Link to="/tasks?state=failed">
          {formatMessage({ id: 'memory.failures' }, { count: failures })}
        </Link>
      )}
    </Flex>
  )
  const firstRun = emptyLibrary && results.data?.total === 0 && !results.error
  const waitingForFirstPage = useRef(false)
  const { refetch: reloadResults } = results
  useEffect(() => {
    if (waitingForFirstPage.current && firstRun && !pending) void reloadResults()
    waitingForFirstPage.current = Boolean(firstRun && pending)
  }, [firstRun, pending, reloadResults])
  if (firstRun && status.data && !status.error) {
    return (
      <ConsolePage title={formatMessage({ id: 'menu.memory.library' })} extra={attentionLinks}>
        <Card
          variant="borderless"
          title={pending ? undefined : formatMessage({ id: 'setup.start' })}
        >
          {pending ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                attention > 0
                  ? formatMessage({ id: 'setup.waiting' })
                  : formatMessage({ id: 'memory.processing' }, { count: processing })
              }
            >
              <Link to={attention > 0 ? '/drafts' : '/drafts?state=pending'}>
                {formatMessage({ id: 'setup.drafts' })}
              </Link>
            </Empty>
          ) : (
            <Steps
              orientation="vertical"
              current={-1}
              items={[
                {
                  title: (
                    <Link to="/settings/providers">{formatMessage({ id: 'setup.models' })}</Link>
                  ),
                  content: formatMessage({ id: 'setup.modelHelp' })
                },
                {
                  title: <Link to="/agents">{formatMessage({ id: 'setup.connect' })}</Link>,
                  content: formatMessage({ id: 'setup.agentHelp' })
                },
                {
                  title: formatMessage({ id: 'setup.recall' }),
                  content: formatMessage({ id: 'setup.readHelp' })
                }
              ]}
            />
          )}
        </Card>
      </ConsolePage>
    )
  }
  const empty = results.data && !results.error && (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        emptyLibrary
          ? processing > 0
            ? formatMessage({ id: 'memory.processing' }, { count: processing })
            : formatMessage({ id: 'memory.empty' })
          : reviewOnly
            ? formatMessage({ id: 'review.empty' })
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

  const askAssistant = (
    <Link to="/chat" state={{ memory: { query: searchText.trim() } }}>
      <MessageOutlined aria-hidden /> {formatMessage({ id: 'memory.ask' })}
    </Link>
  )
  return (
    <ConsolePage title={formatMessage({ id: 'menu.memory.library' })} extra={askAssistant}>
      {status.error && <QueryError error={status.error} retry={() => void status.refetch()} />}
      {spaces.error && <QueryError error={spaces.error} retry={() => void spaces.refetch()} />}
      {projects.error && (
        <QueryError error={projects.error} retry={() => void projects.refetch()} />
      )}
      {results.error && <QueryError error={results.error} retry={() => void results.refetch()} />}
      {results.data?.degraded && !correctingPage && (
        <Alert type="warning" showIcon title={formatMessage({ id: 'memory.vectorDegraded' })} />
      )}
      {task.isSuccess && <TaskCreated kind="consolidate" id={task.data?.id} />}
      {task.error && <TaskError error={task.error} />}
      <Card variant="borderless" size={mobileFilters ? 'small' : 'medium'}>
        <Flex vertical gap="middle">
          <Flex align="center" gap="middle">
            <Input.Search
              style={{ flex: 1, minWidth: 0 }}
              aria-label={formatMessage({ id: 'memory.search' })}
              placeholder={
                mobileFilters
                  ? formatMessage({ id: 'memory.search' })
                  : formatMessage({ id: 'memory.placeholder' })
              }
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
            {!mobileFilters && filterToggle}
          </Flex>
          <Flex align="center" gap="middle" wrap="wrap">
            {mobileFilters && filterToggle}
            {reviewFilter}
            {attentionLinks}
          </Flex>
          <div id={filterPanelId} hidden={!filtersExpanded}>
            {filtersExpanded && (
              <Flex
                vertical={mobileFilters}
                wrap="wrap"
                gap="small"
                align={mobileFilters ? 'stretch' : 'center'}
              >
                {additionalFilters}
                {sortFilter}
              </Flex>
            )}
          </div>
          {filtered && (
            <Flex align="center" gap="small" wrap>
              {activeFilters.map(([key, label]) => (
                <Tag
                  key={key}
                  style={{
                    marginInlineEnd: 0,
                    maxInlineSize: '100%',
                    overflowWrap: 'anywhere',
                    whiteSpace: 'normal'
                  }}
                  closable={{
                    'aria-label': formatMessage({ id: 'memory.removeFilter' }, { filter: label })
                  }}
                  onClose={(event) => {
                    event.preventDefault()
                    updateSearch({ [key]: '', page: '1' })
                  }}
                >
                  {label}
                </Tag>
              ))}
              {clearFiltersButton}
            </Flex>
          )}
          {cold && (
            <Typography.Text type="secondary">
              {formatMessage({ id: 'status.coldHint' })}
            </Typography.Text>
          )}
        </Flex>
      </Card>
      <Card variant="borderless" size={mobileFilters ? 'small' : 'medium'}>
        {selectedHits.length > 0 && (
          <Flex gap="small" align="center" wrap="wrap">
            <Typography.Text role="status">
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
              {formatMessage({ id: 'task.consolidate' })}
            </Button>
            <Button
              type="link"
              disabled={task.isPending}
              onClick={() => {
                task.reset()
                setChosen([])
              }}
            >
              {formatMessage({ id: 'memory.clearSelection' })}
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
                    {hit.has_negative_feedback && (
                      <Tag color={semantics.negativeFeedback.color}>
                        {semantics.negativeFeedback.label}
                      </Tag>
                    )}
                    {hit.needs_review === false &&
                      (hit.has_negative_feedback || hit.latest_correction) && (
                        <Tag>{formatMessage({ id: 'review.confirmed' })}</Tag>
                      )}
                    {hit.needs_review === true &&
                      !hit.has_negative_feedback &&
                      !hit.latest_correction && (
                        <Tag>{formatMessage({ id: 'review.needs_review' })}</Tag>
                      )}
                    {needsReview &&
                      hit.needs_review === undefined &&
                      hit.latest_correction === undefined &&
                      !hit.has_negative_feedback && (
                        <Tag style={{ maxWidth: '100%', whiteSpace: 'normal' }}>
                          {formatMessage({ id: 'review.lastCorrection' })}
                        </Tag>
                      )}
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
              render: (_, item) =>
                'heading' in item || (!q && !item.latest_correction) ? null : (
                  <Flex vertical align="start" gap={4}>
                    {item.latest_correction && (
                      <CorrectionLink correction={item.latest_correction} />
                    )}
                    {q && summary(item.snippet, mobileFilters)}
                  </Flex>
                )
            },
            {
              listSlot: 'aside',
              render: (_, hit) =>
                'heading' in hit ? null : (
                  <Typography.Text type="secondary" className="app-meta">
                    {[
                      ...hit.projects,
                      ...(hit.space === ownSpace ? [] : [formatSpace(hit.space, formatMessage)]),
                      formatRelativeTime(hit.updated_at, locale)
                    ].join(' · ')}
                  </Typography.Text>
                )
            }
          ]}
        />
        {results.data && total > 0 && !correctingPage && (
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
