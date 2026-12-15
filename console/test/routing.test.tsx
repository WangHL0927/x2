import { MessageChannel } from 'node:worker_threads'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { AppContext } from '@umijs/renderer-react/dist/appContext'
import { createClientRoutes } from '@umijs/renderer-react/dist/routes'
import { App, ConfigProvider, Grid } from 'antd'
import type { MemoryHistory } from 'history'
import { useEffect, useState } from 'react'
import { MemoryRouter, Outlet, useLocation, useRoutes } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Provider } from '@/api/models'
import { setSession } from '@/api/session'
import type {
  Agent,
  BoardCard,
  Draft,
  DraftSummary,
  Hit,
  Page,
  Status,
  Task,
  TaskSummary
} from '@/api/types'
import type { BuiltinConversation, Conversation } from '@/api/types/agent'
import { innerProvider, layout as useLayoutConfig } from '@/app'
import { ErrorBoundary } from '@/components/Exception'
import english from '@/locales/en-US'
import messages from '@/locales/zh-CN'
import Account from '@/pages/Account'
import Agents from '@/pages/Agents'
import BuiltinDetail from '@/pages/Agents/BuiltinDetail'
import Replay from '@/pages/Agents/Replay'
import Board from '@/pages/Board'
import Chat from '@/pages/Chat'
import Drafts from '@/pages/Drafts'
import DraftDetail from '@/pages/Drafts/DraftDetail'
import Login from '@/pages/Login'
import Memory from '@/pages/Memory'
import MemoryStats from '@/pages/MemoryStats'
import ModelProviders from '@/pages/ModelProviders'
import NotFound from '@/pages/NotFound'
import Logs from '@/pages/Observe/Logs'
import Models from '@/pages/Observe/Models'
import Workers from '@/pages/Observe/Workers'
import PageDetail from '@/pages/PageDetail'
import Projects from '@/pages/Projects'
import Tasks from '@/pages/Tasks'
import { formatDateTime } from '@/utils/datetime'
import routes from '../config/routes'
import { _LocaleContainer as LocaleProvider } from '../src/.umi/plugin-locale/locale'
import { draftStatusFixture } from './status-fixture'

const umi = vi.hoisted(() => ({ history: undefined as unknown as MemoryHistory }))

vi.mock('../src/.umi/core/plugin', () => ({
  getPluginManager: () => ({
    applyPlugins: ({ initialValue }: { initialValue: unknown }) => initialValue
  })
}))

vi.mock('@umijs/max', async () => {
  const router = await import('react-router-dom')
  const { createMemoryHistory } = await import('history')
  const { getLocale, SelectLang, useIntl } = await import('../src/.umi/plugin-locale')
  umi.history = createMemoryHistory()
  return {
    ...router,
    history: umi.history,
    getLocale,
    SelectLang,
    useIntl
  }
})

beforeEach(() => {
  vi.stubGlobal('MessageChannel', MessageChannel)
  vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('zh-CN')
  vi.stubGlobal('navigator', window.navigator)
})
afterEach(() => {
  cleanup()
  setSession(undefined)
  window.localStorage.removeItem('umi_locale')
  vi.restoreAllMocks()
})

type Route = { path?: string; component?: string; redirect?: string; routes?: Route[] }

const pages: Record<string, React.ComponentType> = {
  './Account': Account,
  './Agents': Agents,
  './Agents/BuiltinDetail': BuiltinDetail,
  './Agents/Replay': Replay,
  './Board': Board,
  './Chat': Chat,
  './Drafts': Drafts,
  './Drafts/DraftDetail': DraftDetail,
  './Login': Login,
  './Memory': Memory,
  './MemoryStats': MemoryStats,
  './ModelProviders': ModelProviders,
  './NotFound': NotFound,
  './Observe/Logs': Logs,
  './Observe/Models': Models,
  './Observe/Workers': Workers,
  './PageDetail': PageDetail,
  './Projects': Projects,
  './Tasks': Tasks
}

const routesById: Parameters<typeof createClientRoutes>[0]['routesById'] = {}
const routeComponents: Record<string, React.ComponentType> = {}
const paths: string[] = []

function addRoutes(items: Route[], parentId?: string, parentHasPage = false) {
  for (const { routes: children, component, ...route } of items) {
    const id = String(Object.keys(routesById).length + 1)
    routesById[id] = { ...route, id, parentId } as (typeof routesById)[string]
    routeComponents[id] = component ? pages[component] : Outlet
    if (route.path && route.path !== '*' && (component || parentHasPage)) paths.push(route.path)
    if (children) addRoutes(children, id, Boolean(component))
  }
}

addRoutes(routes)
const clientRoutes = createClientRoutes({ routesById, routeComponents, useStream: false })
const appData = { clientRoutes } as unknown as React.ContextType<typeof AppContext>

function RoutedPages() {
  return useRoutes(clientRoutes)
}

function Address() {
  const { pathname, search } = useLocation()
  return <output aria-label="URL">{pathname + search}</output>
}

function renderRoutes(entry: string, showActions = false) {
  umi.history.replace(entry)
  render(
    <AppContext.Provider value={appData}>
      <LocaleProvider>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <ConfigProvider theme={{ token: { motion: false } }}>
            <App>
              <MemoryRouter initialEntries={[entry]}>
                <ErrorBoundary>
                  {showActions && <TestHeader showActions />}
                  <RoutedPages />
                </ErrorBoundary>
                <Address />
              </MemoryRouter>
            </App>
          </ConfigProvider>
        </QueryClientProvider>
      </LocaleProvider>
    </AppContext.Provider>
  )
}

const id = '00000000-0000-4000-8000-000000000001'
const at = '2026-11-20T00:00:00.000Z'
const user = { id, username: 'fixture-account' }
const hit: Hit = {
  id,
  title: 'fixture-memory-hit',
  kind: 'knowledge',
  snippet: 'fixture-snippet',
  tags: [],
  rev: 1,
  space: 'global',
  projects: [],
  updated_at: at,
  change: 'created',
  absorbed_count: 0,
  has_negative_feedback: false
}
const page: Page = {
  id,
  title: 'fixture-page-title',
  body: 'fixture-page-body',
  kind: 'knowledge',
  rev: 1,
  space: 'global',
  status: 'active',
  projects: [],
  origin: { kind: 'system' },
  tags: [],
  tags_locked: false,
  feedback: {},
  noted_quality_feedback: 0,
  recalls_30d: 0,
  updated_at: at,
  next_offset: null
}
const draft: Draft = {
  id,
  space: 'global',
  projects: [],
  op: 'create',
  state: 'queued_human',
  evidence: [],
  submitter: { type: 'user', id, name: user.username },
  channel: 'console',
  can_review: true,
  target_page_id: null,
  page_id: null,
  target_title: null,
  base_rev: null,
  review_attempts: 0,
  review_retry_at: null,
  review_judgment_failures: 0,
  review_judgment_limit: 3,
  review_error: null,
  proposed: { title: 'fixture-draft-title', kind: 'knowledge', body: 'fixture-draft-body' },
  created_at: at,
  decided_at: null,
  decision: null,
  page_titles: {},
  followup_draft: null
}
const draftSummary: DraftSummary = {
  id,
  op: draft.op,
  state: draft.state,
  review_error: draft.review_error,
  title: 'fixture-draft-row',
  created_at: at,
  decided_at: null,
  submitter: draft.submitter,
  channel: draft.channel,
  proposed: { kind: 'knowledge' },
  target: null,
  merge_target_id: null,
  merge_target_title: null
}
const task: Task = {
  id,
  kind: 'refresh_tags',
  state: 'done',
  space: 'global',
  pages: [{ id, title: 'fixture-task-page' }],
  input: {},
  attempts: 1,
  draft_count: 0,
  can_dismiss: false,
  can_retry: false,
  result: { tags: ['fixture-tag'] },
  conversation_id: null,
  draft: null,
  created_at: at
}
const taskSummary: TaskSummary = {
  last_scan_day: null,
  last_error: null,
  merged_pages: 0,
  rejected: 0,
  pending: 0
}
const agent: Agent = {
  id,
  name: 'reviewer',
  builtin: true,
  profile: {
    provider_id: null,
    model: null,
    timeout_ms: null,
    context_window: 8192,
    max_output_tokens: 1024,
    prompt: 'fixture-builtin-prompt',
    rev: 1,
    updated_at: at,
    updated_by: null
  },
  default_space_id: null,
  disabled_at: null,
  last_used_at: null,
  grants: [],
  keys: []
}
const conversation: Conversation = {
  id,
  title: 'fixture-conversation-detail',
  title_source: 'user',
  archived_at: null,
  summary_seq: 0,
  created_at: at,
  updated_at: at,
  messages: [],
  runs: []
}
const replay: BuiltinConversation = {
  id,
  title: 'fixture-replay-subject',
  agent_id: agent.id,
  agent_name: agent.name,
  draft_id: draft.id,
  updated_at: at,
  messages: [],
  runs: [],
  files: [],
  duration_ms: null,
  steps: 0,
  tokens: null
}
const provider: Provider = {
  id,
  name: 'fixture-provider',
  base_url: 'https://provider.test/v1',
  api_key_hint: 'fixture',
  created_at: at,
  updated_at: at
}
const status: Status = {
  notices: [],
  sections: {
    ...draftStatusFixture().sections,
    health: {
      bucket: 'day',
      counts: { untagged_pages: 0, pending_topics: 0, needs_review: 0, cold_pages: 0 },
      series: []
    },
    retrieval: {
      bucket: 'day',
      counts: { zero_hit_queries: 1, useful_feedback: 0, irrelevant_feedback: 0 },
      series: [],
      lists: {
        zero_hit_queries: [{ query: 'fixture-zero-hit-query', count: 1, last_at: at, sources: [] }]
      }
    },
    workers: {
      bucket: 'hour',
      counts: { pending_reviews: 0, pending_vectors: 0, index_failed_pages: 1, ready_tasks: 0 },
      lists: { index_failed_pages: [{ id, title: 'fixture-index-failure' }] },
      series: [],
      workers: []
    },
    usage: {
      bucket: 'hour',
      series: [{ t: at, by_model: null, by_provider: null, unknown_calls: 314159 }]
    }
  }
}

const boardCard: BoardCard = {
  space: 'global',
  key: 'fixture-status',
  name: null,
  type: 'text',
  text: 'fixture-board-status',
  data: null,
  description: null,
  expires_at: '2099-01-01T00:00:00Z',
  updated_at: at,
  updated_by: { type: 'user', name: user.username }
}

const envelope = (result: unknown) => Response.json({ code: 0, message: 'ok', result })
const list = (item: unknown) => ({ items: [item], total: 1 })
const results: Record<string, unknown> = {
  '/v1/agent/list': {
    items: [
      agent,
      {
        ...agent,
        id: '00000000-0000-4000-8000-000000000002',
        name: 'fixture-agent',
        builtin: false,
        profile: null
      }
    ],
    total: 2
  },
  '/v1/auth/key-list': { items: [{ id, name: 'fixture-account-key', revoked_at: null }] },
  '/v1/auth/me': user,
  '/v1/board/list': list(boardCard),
  '/v1/conversation/agent-list': { items: [], total: 0 },
  '/v1/conversation/by-draft': null,
  '/v1/conversation/list': {
    items: [{ id, title: 'fixture-conversation-list', updated_at: at }],
    next_cursor: null
  },
  '/v1/draft/list': list(draftSummary),
  '/v1/embedding/get': null,
  '/v1/log/list': {
    items: [{ time: at, type: 'fixture-log-type' }],
    next_cursor: null
  },
  '/v1/page/related': { items: [] },
  '/v1/project/list': { items: [{ id, name: 'fixture-project' }] },
  '/v1/provider/list': { items: [provider] },
  '/v1/space/list': list({ id, space: 'global', access: 'write', page_count: 1 }),
  '/v1/status/get': status,
  '/v1/task/list': list(task),
  '/v1/task/summary': taskSummary
}
const details: Record<string, unknown> = {
  '/v1/conversation/agent-get': replay,
  '/v1/conversation/get': conversation,
  '/v1/draft/get': draft,
  '/v1/page/get': page
}

async function fixtureResponse(path: string, init: RequestInit) {
  if (path === '/v1/memory/query') {
    return envelope({ hits: [hit], pinned: [], total: 1 })
  }
  if (Object.hasOwn(details, path) && JSON.parse(String(init.body)).id === id)
    return envelope(details[path])
  if (Object.hasOwn(results, path)) return envelope(results[path])
  throw new Error(path)
}

const pageContent: Record<string, () => Promise<unknown>> = {
  '/login': () => screen.findByRole('textbox', { name: messages['session.username'] }),
  '/chat': async () => {
    const conversations = screen.queryByRole('button', { name: messages['chat.conversations'] })
    if (conversations) fireEvent.click(conversations)
    await screen.findByText('fixture-conversation-list')
  },
  '/chat/:id': () => screen.findAllByText('fixture-conversation-detail'),
  '/memory': () => screen.findByRole('link', { name: hit.title }),
  '/board': () => screen.findByText(boardCard.text),
  '/drafts': () => screen.findByRole('link', { name: draftSummary.title ?? '' }),
  '/drafts/:id': () => screen.findByText('fixture-draft-body'),
  '/tasks': () => screen.findByRole('link', { name: /fixture-task-page/ }),
  '/stats': async () => {
    fireEvent.click(await screen.findByRole('tab', { name: messages['status.retrieval'] }))
    await screen.findByText('fixture-zero-hit-query')
  },
  '/memory/:id': () => screen.findByText(page.body),
  '/agents': () => screen.findByText('fixture-agent'),
  '/agents/:id': () => screen.findByText('fixture-builtin-prompt'),
  '/agents/conversations/:id': () => screen.findByRole('link', { name: replay.title }),
  '/observe/workers': () => screen.findByRole('link', { name: 'fixture-index-failure' }),
  '/observe/models': () => screen.findByText(/314,159/),
  '/observe/logs': () => screen.findByText('fixture-log-type'),
  '/settings/account': () => screen.findByText('fixture-account-key'),
  '/settings/projects': () => screen.findByText('fixture-project'),
  '/settings/providers': () => screen.findByText(provider.name)
}

it.each(paths)('renders the real page for %s with its fixture', async (path) => {
  vi.stubGlobal('fetch', vi.fn(fixtureResponse))
  setSession(user)
  renderRoutes(path.replace(':id', id))
  await pageContent[path]()
  expect(screen.queryByRole('button', { name: messages['exception.home'] })).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})

const oldPage = { ...hit, id: '00000000-0000-4000-8000-000000000002', title: 'fixture-old-memory' }
async function libraryWithStats(path: string, init: RequestInit) {
  if (path === '/v1/status/get')
    return envelope({
      ...status,
      sections: {
        ...status.sections,
        health: {
          ...status.sections.health,
          counts: { untagged_pages: 1, pending_topics: 0, needs_review: 0, cold_pages: 1 }
        }
      }
    })
  if (path === '/v1/memory/query') {
    const filters = JSON.parse(String(init.body))
    const hits = filters.needs_review
      ? []
      : filters.cold || filters.untagged
        ? [oldPage]
        : [oldPage, { ...hit, tags: ['tag'] }]
    return envelope({ hits, pinned: [], total: hits.length })
  }
  return fixtureResponse(path, init)
}

it('opens cold memories from statistics and removes the filter', async () => {
  vi.stubGlobal('fetch', libraryWithStats)
  setSession(user)
  renderRoutes('/stats')
  fireEvent.click(
    await screen.findByRole('link', { name: new RegExp(messages['status.coldPages']) })
  )
  await screen.findByRole('link', { name: oldPage.title })
  expect(screen.queryByRole('link', { name: hit.title })).toBeNull()
  const remove = messages['memory.removeFilter'].replace('{filter}', messages['status.coldPages'])
  fireEvent.click(screen.getByRole('button', { name: remove }))
  await screen.findByRole('link', { name: hit.title })
  expect(screen.queryByRole('button', { name: remove })).toBeNull()
})

it('restores an untagged memory filter from its URL', async () => {
  vi.stubGlobal('fetch', libraryWithStats)
  setSession(user)
  renderRoutes('/memory?untagged=1')
  await screen.findByRole('link', { name: oldPage.title })
  expect(screen.queryByRole('link', { name: hit.title })).toBeNull()
  expect(screen.getByText(messages['status.untagged'])).toBeTruthy()
})

it('removes one active library filter and refreshes the list with the other still applied', async () => {
  const matchesBoth = { ...hit, has_negative_feedback: true }
  const matchesFeedback = {
    ...oldPage,
    kind: 'fragment' as const,
    has_negative_feedback: true
  }
  const matchesKind = {
    ...hit,
    id: '00000000-0000-4000-8000-000000000003',
    title: 'fixture-memory-without-negative-feedback'
  }
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path !== '/v1/memory/query') return fixtureResponse(path, init)
    const { kind, has_negative_feedback, needs_review } = JSON.parse(String(init.body))
    const hits = [matchesBoth, matchesFeedback, matchesKind].filter(
      (item) =>
        !needs_review &&
        (!kind || kind === item.kind) &&
        (!has_negative_feedback || item.has_negative_feedback)
    )
    return envelope({ hits, pinned: [], total: hits.length })
  })
  setSession(user)
  renderRoutes('/memory?kind=knowledge&negative=1')

  await screen.findByRole('link', { name: matchesBoth.title })
  expect(screen.queryByRole('link', { name: matchesFeedback.title })).toBeNull()
  expect(screen.queryByRole('link', { name: matchesKind.title })).toBeNull()
  const removeKind = messages['memory.removeFilter'].replace('{filter}', messages['kind.knowledge'])
  const removeFeedback = messages['memory.removeFilter'].replace(
    '{filter}',
    messages['feedback.negative']
  )
  expect(screen.getByRole('button', { name: removeFeedback })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: removeKind }))
  await screen.findByRole('link', { name: matchesFeedback.title })
  expect(screen.getByRole('link', { name: matchesBoth.title })).toBeTruthy()
  expect(screen.queryByRole('link', { name: matchesKind.title })).toBeNull()
  expect(screen.getByRole('button', { name: removeFeedback })).toBeTruthy()
  expect(screen.queryByRole('button', { name: removeKind })).toBeNull()
  expect(screen.getByLabelText('URL').textContent).toBe('/memory?negative=1&page=1')
})

it('shows the rating sample behind a helpful share', async () => {
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/status/get')
      return envelope({
        ...status,
        sections: {
          ...status.sections,
          retrieval: {
            ...status.sections.retrieval,
            counts: { zero_hit_queries: 1, useful_feedback: 3, irrelevant_feedback: 2 }
          }
        }
      })
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes('/stats?tab=retrieval')
  await screen.findByText('3/5')
  expect(screen.getByText('60%')).toBeTruthy()
})

it('distinguishes unrated searches and retries a missed term in the library', async () => {
  const q = 'release & 手册 #2'
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/status/get')
      return envelope({
        ...status,
        sections: {
          ...status.sections,
          retrieval: {
            ...status.sections.retrieval,
            lists: { zero_hit_queries: [{ query: q, count: 1, last_at: at, sources: ['agent'] }] }
          }
        }
      })
    if (path === '/v1/memory/query' && JSON.parse(String(init.body)).q !== q)
      return envelope({ hits: [], pinned: [], total: 0 })
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes('/stats?tab=retrieval')
  await screen.findByText(messages['status.noRatings'])
  fireEvent.click(screen.getByRole('link', { name: messages['status.searchAgain'] }))
  await screen.findByDisplayValue(q)
  await screen.findByRole('link', { name: hit.title })
})

it('summarizes query logs and keeps unknown records readable', async () => {
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/log/list')
      return envelope({
        items: [
          {
            time: at,
            tool: 'query',
            channel: 'mcp',
            query: 'fixture-search',
            hit_count: 0,
            degraded: true,
            fields: { duration_ms: 21 }
          },
          { time: at, tool: 'query', fields: { event: 'legacy-data' } }
        ],
        next_cursor: null
      })
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes('/observe/logs')
  await screen.findByText('fixture-search')
  expect(screen.getByText(/21 ms/).textContent).toContain(messages['log.degradedSearch'])
  expect(screen.getByText(/legacy-data/)).toBeTruthy()
})

it('shows only drafts needing attention in the default draft view', async () => {
  const errored: DraftSummary = {
    ...draftSummary,
    id: 'errored-draft',
    state: 'pending',
    title: 'Draft with failed review',
    review_error: 'ai_http_error'
  }
  const regular: DraftSummary = {
    ...errored,
    id: 'regular-draft',
    title: 'Ordinary pending draft',
    review_error: null
  }
  const request = vi.fn(async (path: string, init: RequestInit) => {
    if (path !== '/v1/draft/list') return fixtureResponse(path, init)
    const { filters } = JSON.parse(String(init.body))
    const items = [draftSummary, errored, regular].filter(
      (item) =>
        (!filters.state || filters.state.includes(item.state)) &&
        (!filters.attention ||
          item.state === 'queued_human' ||
          (item.state === 'pending' && item.review_error !== null))
    )
    return envelope({ items, total: items.length })
  })
  vi.stubGlobal('fetch', request)
  setSession(user)
  renderRoutes('/drafts')

  const erroredRow = await screen.findByRole('row', { name: /Draft with failed review/ })
  expect(within(erroredRow).getByText(messages['draft.reviewError'])).toBeTruthy()
  expect(screen.getByRole('link', { name: draftSummary.title ?? '' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: regular.title ?? '' })).toBeNull()
  const listRequest = request.mock.calls.find(([path]) => path === '/v1/draft/list')?.[1]
  const { filters, sort } = JSON.parse(String(listRequest?.body))
  expect(filters).toEqual({ attention: true })
  expect(sort).toBe('created_at')
})

it('redirects the root URL to memory and preserves its query', async () => {
  vi.stubGlobal('fetch', vi.fn(fixtureResponse))
  renderRoutes('/?q=部署&space=global')
  await screen.findByRole('link', { name: hit.title })
  expect(decodeURIComponent(screen.getByLabelText('URL').textContent ?? '')).toBe(
    '/memory?q=部署&space=global'
  )
})

function Synced({ children }: React.PropsWithChildren) {
  const [location, setLocation] = useState(umi.history.location)
  useEffect(() => umi.history.listen(({ location }) => setLocation(location)), [])
  return (
    <MemoryRouter key={location.key} initialEntries={[location]}>
      {children}
    </MemoryRouter>
  )
}

function TestHeader({ showActions }: { showActions: boolean }) {
  const { actionsRender, avatarProps } = useLayoutConfig()
  return (
    <>
      {showActions && actionsRender()}
      {avatarProps.render(avatarProps, avatarProps.title)}
    </>
  )
}

function SignedRoutes({ showActions }: { showActions: boolean }) {
  const { pathname } = useLocation()
  return (
    <>
      {pathname !== '/login' && <TestHeader showActions={showActions} />}
      <RoutedPages />
    </>
  )
}

function renderSession(entry: string, showActions = false) {
  umi.history.replace(entry)
  render(
    <LocaleProvider>
      {innerProvider(
        <AppContext.Provider value={appData}>
          <Synced>
            <SignedRoutes showActions={showActions} />
          </Synced>
        </AppContext.Provider>
      )}
    </LocaleProvider>
  )
}

it('shows the board in English after changing the header language', async () => {
  vi.stubGlobal('fetch', vi.fn(fixtureResponse))
  setSession(user)
  renderSession('/board', true)

  await screen.findByText('公告牌')
  fireEvent.click(screen.getByRole('button', { name: '语言' }))
  fireEvent.click(await screen.findByText('English'))

  expect(await screen.findByText('Board', { exact: true })).toBeTruthy()
})

it('has the same message keys in English and Simplified Chinese', () => {
  expect(Object.keys(english).sort()).toEqual(Object.keys(messages).sort())
})

async function logIn() {
  fireEvent.change(await screen.findByLabelText(messages['session.username']), {
    target: { value: 'fixture-user' }
  })
  fireEvent.change(await screen.findByLabelText(messages['session.password']), {
    target: { value: 'fixture-only-password' }
  })
  fireEvent.click(screen.getByRole('button', { name: /登\s*录/ }))
}

it('returns to the original page and query after a business 401 without JSON and shows the signed-in username', async () => {
  let expired = true
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      if (path === '/v1/auth/me') return envelope({ username: 'expired-user' })
      if (path === '/v1/auth/login') return envelope({ username: 'fixture-user' })
      if (path === '/v1/agent/list' && expired) {
        expired = false
        return new Response(null, { status: 401 })
      }
      return fixtureResponse(path, init)
    })
  )
  renderSession('/agents?tab=keys')

  await screen.findByLabelText(messages['session.username'])
  await logIn()
  await screen.findByText('fixture-agent')
  await screen.findByText('fixture-user')
  const { pathname, search } = umi.history.location
  expect(pathname + search).toBe('/agents?tab=keys')
})

it('stays in the console after login with a cross-site redirect', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      if (path === '/v1/auth/me') return new Response(null, { status: 401 })
      if (path === '/v1/auth/login') return envelope(user)
      return fixtureResponse(path, init)
    })
  )
  renderSession(`/login?${new URLSearchParams({ redirect: 'https://evil.test/x' })}`)

  await logIn()
  await screen.findByRole('link', { name: hit.title })
  const { pathname, search, hash } = umi.history.location
  expect(pathname + search + hash).toBe('/memory')
})

it('creates a board card and moves it into ended history after confirmation', async () => {
  let active: BoardCard | undefined
  let ended: (BoardCard & { reason: 'deleted'; ended_at: string }) | undefined
  const key = 'deployment'
  const value = 'deployment in progress'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      if (path === '/v1/board/list') {
        const item = body.status === 'ended' ? ended : active
        return envelope(item ? list(item) : { items: [], total: 0 })
      }
      if (path === '/v1/board/set') {
        if (
          body.space !== 'global' ||
          body.key !== key ||
          body.text !== value ||
          !body.ttl_hours ||
          body.create_only !== true
        )
          throw new Error('Invalid card from create form')
        active = { ...boardCard, key: body.key, text: body.text }
        return envelope(active)
      }
      if (path === '/v1/board/delete') {
        if (!active || body.space !== active.space || body.key !== active.key)
          throw new Error('Delete did not address the created card')
        ended = { ...active, reason: 'deleted', ended_at: at }
        active = undefined
        return envelope(ended)
      }
      return fixtureResponse(path, init)
    })
  )
  setSession(user)
  renderRoutes('/board')
  fireEvent.click(await screen.findByRole('button', { name: messages['board.create'] }))
  fireEvent.change(await screen.findByLabelText(messages['board.key']), { target: { value: key } })
  fireEvent.change(screen.getByLabelText(messages['board.text']), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: /保\s*存/ }))
  await screen.findByText(value)
  fireEvent.click(
    screen.getByRole('button', { name: messages['board.actions'].replace('{name}', key) })
  )
  fireEvent.click(await screen.findByRole('menuitem', { name: messages['board.delete'] }))
  fireEvent.click(await screen.findByRole('button', { name: /删\s*除/ }))
  await screen.findByRole('radio', { name: messages['board.ended'] })
  fireEvent.click(screen.getByText(messages['board.ended']))
  await screen.findByRole('cell', { name: value })
})

it('opens the correction behind a review flag and keeps the page feedback visible', async () => {
  const correction = { id: '00000000-0000-4000-8000-000000000002', outcome: 'failed' }
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/page/get') {
      return envelope({ ...page, feedback: { stale: 1 }, latest_correction: correction })
    }
    if (path === '/v1/task/list' && JSON.parse(String(init.body)).id === correction.id) {
      return envelope(
        list({
          ...task,
          id: correction.id,
          kind: 'correct',
          state: 'failed',
          result: { error: 'lease_expired' }
        })
      )
    }
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes(`/memory/${id}`)
  const link = await screen.findByRole('link', { name: messages['review.failed'] })
  expect(screen.getByText(`${messages['feedback.stale']} ×1`)).toBeTruthy()
  fireEvent.click(link)
  expect(await screen.findByText(messages['task.leaseExpired'])).toBeTruthy()
  expect(screen.getByLabelText('URL').textContent).toBe(`/tasks?id=${correction.id}`)
})

it('follows a new task receipt to the exact instruction even with other tasks in the list', async () => {
  const created = '00000000-0000-4000-8000-000000000003'
  const instruction = 'Check dates against the release note'
  let submitted: string | undefined
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/task/create') {
      const input = JSON.parse(String(init.body))
      submitted = input.instruction
      return envelope(input.return_id ? { id: created } : null)
    }
    if (path === '/v1/task/list' && JSON.parse(String(init.body)).id === created) {
      return envelope(
        list({
          ...task,
          id: created,
          kind: 'correct',
          state: 'queued',
          result: null,
          input: { instruction: submitted }
        })
      )
    }
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes(`/memory/${id}`)
  const name = messages['task.correct']
  fireEvent.click(await screen.findByRole('button', { name }))
  const modal = within(await screen.findByRole('dialog'))
  fireEvent.change(modal.getByRole('textbox'), { target: { value: instruction } })
  fireEvent.click(modal.getByRole('button', { name }))
  fireEvent.click(await screen.findByRole('link', { name: messages['task.view'] }))
  expect(await screen.findByText(instruction)).toBeTruthy()
  expect(screen.getByLabelText('URL').textContent).toBe(`/tasks?id=${created}`)
})

it('shows one link to matching tasks when an older server returns no task ID', async () => {
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) =>
    path === '/v1/task/create' ? envelope(null) : fixtureResponse(path, init)
  )
  setSession(user)
  renderRoutes(`/memory/${id}`)
  fireEvent.click(await screen.findByRole('button', { name: messages['page.editTags'] }))
  const modal = within(await screen.findByRole('dialog'))
  fireEvent.click(modal.getByRole('button', { name: messages['task.refresh_tags'] }))
  const links = await screen.findAllByRole('link', { name: messages['task.open'] })
  expect(links).toHaveLength(1)
  fireEvent.click(links[0])
  expect(await screen.findByRole('link', { name: /fixture-task-page/ })).toBeTruthy()
  expect(screen.getByLabelText('URL').textContent).toBe('/tasks?kind=refresh_tags')
})

it('returns to the filtered task list after viewing a task', async () => {
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/task/list') {
      const filters = JSON.parse(String(init.body))
      const matching =
        filters.id === id
          ? !filters.state && !filters.kind
          : filters.kind === 'refresh_tags' && filters.state === 'failed'
      return envelope(matching ? list({ ...task, state: 'failed' }) : { items: [], total: 0 })
    }
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes('/tasks?kind=refresh_tags&state=failed')
  fireEvent.click(await screen.findByRole('link', { name: messages['task.detail'] }))
  fireEvent.click(await screen.findByRole('link', { name: messages['task.list'] }))
  expect(await screen.findByRole('link', { name: /fixture-task-page/ })).toBeTruthy()
  expect(screen.getByLabelText('URL').textContent).toBe('/tasks?kind=refresh_tags&state=failed')
})

const pendingReviewPage = {
  ...page,
  feedback: { stale: 1 },
  review: {
    needs_review: true,
    snapshot: {
      rev: page.rev,
      feedback_total: 1,
      correction_id: null,
      correction_generation: null
    },
    confirmed_by: null,
    confirmed_at: null
  }
} satisfies Page

it('shows a pending review to a reader without a confirmation action', async () => {
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/page/get') return envelope(pendingReviewPage)
    if (path === '/v1/space/list') {
      return envelope(list({ id, space: 'global', access: 'read', page_count: 1 }))
    }
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes(`/memory/${id}`)
  await screen.findByText(`${messages['feedback.stale']} ×1`)
  expect(screen.queryByRole('button', { name: messages['review.confirm'] })).toBeNull()
})

it('confirms the displayed review snapshot and returns to the filtered queue', async () => {
  let detail: Page = pendingReviewPage
  const queueSearch = 'review=1&space=global&rows=20'
  const reviewer = 'fixture-reviewer'
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/page/get') return envelope(detail)
    if (path === '/v1/page/review/confirm') {
      expect(JSON.parse(String(init.body))).toEqual({
        id,
        snapshot: pendingReviewPage.review.snapshot
      })
      detail = {
        ...detail,
        review: {
          ...pendingReviewPage.review,
          needs_review: false,
          confirmed_by: reviewer,
          confirmed_at: at
        }
      }
      return envelope(detail.review)
    }
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes(`/memory/${id}?${new URLSearchParams({ from: queueSearch })}`)
  const name = messages['review.confirm']
  fireEvent.click(await screen.findByRole('button', { name }))
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name }))
  const confirmation = await screen.findByText(new RegExp(reviewer))
  expect(confirmation.textContent).toContain(formatDateTime(at))
  expect(screen.queryByRole('button', { name })).toBeNull()
  expect(screen.getByText(`${messages['feedback.stale']} ×1`)).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: messages['review.backToQueue'] }))
  expect(screen.getByLabelText('URL').textContent).toBe(`/memory?${queueSearch}`)
})

it('shows a stale review conflict and loads the latest feedback', async () => {
  let detail: Page = pendingReviewPage
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/page/get') return envelope(detail)
    if (path === '/v1/page/review/confirm') {
      expect(JSON.parse(String(init.body))).toEqual({
        id,
        snapshot: pendingReviewPage.review.snapshot
      })
      detail = {
        ...detail,
        feedback: { stale: 2 },
        review: {
          ...pendingReviewPage.review,
          snapshot: { ...pendingReviewPage.review.snapshot, feedback_total: 2 }
        }
      }
      return Response.json(
        { code: 1, message: 'Review changed', details: { reason: 'review_stale' } },
        { status: 409 }
      )
    }
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes(`/memory/${id}`)
  const name = messages['review.confirm']
  fireEvent.click(await screen.findByRole('button', { name }))
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name }))
  await screen.findByText(`${messages['feedback.stale']} ×2`)
  expect(screen.getByText(messages['review.stale'])).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('button', { name })).toBeTruthy()
})

it('takes a search into an editable question and returns to the filtered library', async () => {
  vi.stubGlobal('fetch', fixtureResponse)
  setSession(user)
  const url = '/memory?q=release&space=global'
  renderRoutes(url)
  await screen.findByRole('link', { name: hit.title })
  fireEvent.click(screen.getByRole('link', { name: messages['memory.ask'] }))
  const sender = await screen.findByDisplayValue(/release/)
  expect(screen.getByLabelText('URL').textContent).toBe('/chat')
  fireEvent.change(sender, { target: { value: 'edited question' } })
  expect(screen.getByDisplayValue('edited question')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: messages['chat.library'] }))
  expect(await screen.findByDisplayValue('release')).toBeTruthy()
  expect(screen.getByLabelText('URL').textContent).toBe(url)
})

it('links to a visible source draft and takes the page ID into a new question', async () => {
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/page/get')
      return envelope({
        ...page,
        origin: { kind: 'draft', draft_id: id, submitter: draft.submitter }
      })
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes(`/memory/${id}`)
  await screen.findByRole('link', { name: messages['page.sourceDraft'] })
  expect(screen.queryByRole('link', { name: messages['page.reviewProcess'] })).toBeNull()
  fireEvent.click(screen.getByRole('link', { name: messages['memory.ask'] }))
  expect(await screen.findByDisplayValue(new RegExp(id))).toBeTruthy()
  expect(screen.getByLabelText('URL').textContent).toBe('/chat')
  fireEvent.click(screen.getByRole('button', { name: messages['chat.backToPage'] }))
  fireEvent.click(await screen.findByRole('link', { name: messages['page.sourceDraft'] }))
  expect(await screen.findByText('fixture-draft-body')).toBeTruthy()
})

it('opens the historical read excerpt, visits the current page and returns with the draft', async () => {
  const shared = {
    conversation_id: id,
    run_id: id,
    created_at: at,
    tool_calls: null,
    tool_call_id: null
  }
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/conversation/get')
      return envelope({
        ...conversation,
        messages: [
          {
            ...shared,
            id: 'call',
            seq: 1,
            role: 'assistant',
            content: null,
            tool_calls: [{ id: 'read-1', name: 'read', arguments: '{}' }]
          },
          {
            ...shared,
            id: 'tool',
            seq: 2,
            role: 'tool',
            content: JSON.stringify({
              id,
              title: 'Read page',
              rev: 2,
              space: 'global',
              body: 'Historical excerpt',
              next_offset: null
            }),
            tool_call_id: 'read-1'
          },
          {
            ...shared,
            id: 'answer',
            seq: 3,
            role: 'assistant',
            content: `[Current page](/memory/${id})`
          }
        ]
      })
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes(`/chat/${id}`)
  const source = await screen.findByRole('button', { name: 'Read page' })
  fireEvent.change(screen.getByPlaceholderText(messages['chat.placeholder']), {
    target: { value: 'Follow up' }
  })
  fireEvent.click(source)
  expect(await screen.findByText('Historical excerpt')).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: messages['chat.openPage'] }))
  await screen.findByRole('button', { name: messages['feedback.mark'] })
  fireEvent.click(await screen.findByRole('button', { name: messages['chat.back'] }))
  expect(await screen.findByDisplayValue('Follow up')).toBeTruthy()
  fireEvent.click(await screen.findByRole('link', { name: 'Current page' }))
  fireEvent.click(await screen.findByRole('button', { name: messages['chat.back'] }))
  expect(await screen.findByDisplayValue('Follow up')).toBeTruthy()
  expect(screen.getByLabelText('URL').textContent).toBe(`/chat/${id}`)
})

it('fills an example in the empty chat before sending', async () => {
  vi.stubGlobal('fetch', fixtureResponse)
  setSession(user)
  renderRoutes('/chat')
  fireEvent.click(await screen.findByRole('button', { name: messages['chat.recent'] }))
  expect(screen.getByDisplayValue(messages['chat.recentPrompt'])).toBeTruthy()
  expect(screen.getByLabelText('URL').textContent).toBe('/chat')
})

async function attentionResponse(path: string, init: RequestInit) {
  if (path === '/v1/status/get') {
    const data = draftStatusFixture()
    data.sections.drafts.counts.attention = 2
    data.notices.push({ type: 'tasks_failed', count: 1 })
    return envelope(data)
  }
  if (path === '/v1/task/list') {
    const filters = JSON.parse(String(init.body))
    if (filters.state !== 'failed') return envelope({ items: [], total: 0 })
    return envelope(list({ ...task, state: 'failed' }))
  }
  return fixtureResponse(path, init)
}

it('shows actionable counts and opens failed tasks from memory', async () => {
  vi.stubGlobal('fetch', attentionResponse)
  setSession(user)
  renderRoutes('/memory')
  await screen.findByRole('link', { name: messages['memory.drafts'].replace('{count}', '2') })
  fireEvent.click(
    screen.getByRole('link', { name: messages['memory.failures'].replace('{count}', '1') })
  )
  expect(await screen.findByRole('link', { name: /fixture-task-page/ })).toBeTruthy()
  expect(screen.getByLabelText('URL').textContent).toBe('/tasks?state=failed')
})

it('opens only failed tasks from the failure notice', async () => {
  vi.stubGlobal('fetch', attentionResponse)
  setSession(user)
  renderSession('/memory', true)
  fireEvent.click(await screen.findByRole('button', { name: messages['notice.center'] }))
  fireEvent.click(
    await screen.findByRole('link', {
      name: messages['notice.tasks_failed'].replace('{count, number}', '1')
    })
  )
  expect(await screen.findByRole('link', { name: /fixture-task-page/ })).toBeTruthy()
  expect(
    screen.getByRole('checkbox', { name: messages['task.failedOnly'], checked: true })
  ).toBeTruthy()
})

it('uses the same draft count in the library and notifications', async () => {
  let attention = 5
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path !== '/v1/status/get') return fixtureResponse(path, init)
    const data = draftStatusFixture()
    data.sections.drafts.counts.attention = attention
    data.sections.drafts.counts.queued_human = 2
    data.notices.push({ type: 'drafts_queued_human', count: 2 })
    attention = 9
    const { sections } = JSON.parse(String(init.body))
    return envelope(sections?.includes('drafts') ? data : { notices: data.notices, sections: {} })
  })
  setSession(user)
  renderRoutes('/memory', true)

  const countFrom = (link: HTMLElement) => Number(link.textContent?.match(/\d+/)?.[0])
  const library = await screen.findByRole('link', {
    name: messages['memory.drafts'].replace('{count}', '5')
  })
  fireEvent.click(screen.getByRole('button', { name: messages['notice.center'] }))
  const drawer = within(await screen.findByRole('dialog', { name: messages['notice.center'] }))
  const queued = await drawer.findByRole('link', { name: /\d+ 份草稿等待人工审核/ })
  const errors = drawer.getByRole('link', { name: /\d+ 份草稿审核出错/ })
  expect(countFrom(queued) + countFrom(errors)).toBe(countFrom(library))
})

it('opens only pending drafts with review errors from the memory notification', async () => {
  const data = draftStatusFixture()
  data.sections.drafts.counts.attention = 5
  data.sections.drafts.counts.queued_human = 2
  data.notices.push(
    { type: 'drafts_queued_human', count: 2 },
    { type: 'drafts_configuration_paused', count: 1 }
  )
  const errored: DraftSummary = {
    ...draftSummary,
    id: 'errored-draft',
    state: 'pending',
    title: 'Draft with failed review',
    review_error: 'ai_http_error'
  }
  const pending: DraftSummary = {
    ...draftSummary,
    id: 'pending-draft',
    state: 'pending',
    title: 'Ordinary pending draft'
  }
  const approved: DraftSummary = {
    ...draftSummary,
    id: 'approved-draft',
    state: 'approved',
    title: 'Published draft'
  }
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/status/get') return envelope(data)
    if (path !== '/v1/draft/list') return fixtureResponse(path, init)
    const { filters } = JSON.parse(String(init.body))
    const items = [errored, pending, approved, draftSummary].filter(
      (item) =>
        (!filters.state || filters.state.includes(item.state)) &&
        (!filters.attention ||
          item.state === 'queued_human' ||
          (item.state === 'pending' && item.review_error !== null))
    )
    return envelope({ items, total: items.length })
  })
  setSession(user)
  renderRoutes('/memory', true)

  fireEvent.click(screen.getByRole('button', { name: messages['notice.center'] }))
  const drawer = within(await screen.findByRole('dialog', { name: messages['notice.center'] }))
  const memory = within(await drawer.findByRole('region', { name: messages['notice.memory'] }))
  const errors = await memory.findByRole('link', { name: /3 份草稿审核出错/ })
  expect(memory.getByText('其中 1 份因配置问题暂停，修复后自动重试。')).toBeTruthy()
  fireEvent.click(errors)
  expect(screen.getByLabelText('URL').textContent).toBe('/drafts?state=errors')
  const row = within(await screen.findByRole('row', { name: /Draft with failed review/ }))
  expect(row.getByText(messages['draft.reviewError'])).toBeTruthy()
  expect(row.getByText(messages['draft.aiHttpError'])).toBeTruthy()
  for (const { title } of [pending, approved, draftSummary]) {
    expect(screen.queryByRole('link', { name: title ?? '' })).toBeNull()
  }
})

it('shows only the manual review notification when no draft reviews failed', async () => {
  const data = draftStatusFixture()
  data.sections.drafts.counts.attention = 2
  data.sections.drafts.counts.queued_human = 2
  data.notices.push({ type: 'drafts_queued_human', count: 2 })
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) =>
    path === '/v1/status/get' ? envelope(data) : fixtureResponse(path, init)
  )
  setSession(user)
  renderRoutes('/memory', true)

  fireEvent.click(screen.getByRole('button', { name: messages['notice.center'] }))
  const drawer = within(await screen.findByRole('dialog', { name: messages['notice.center'] }))
  await drawer.findByRole('link', { name: /2 份草稿等待人工审核/ })
  expect(drawer.queryByRole('link', { name: /审核出错/ })).toBeNull()
  expect(drawer.queryByText(/0 份草稿审核出错/)).toBeNull()
})

it('opens the exact source task from a draft', async () => {
  const sourceId = '00000000-0000-4000-8000-000000000009'
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/draft/get')
      return envelope({ ...draft, task: { id: sourceId, kind: 'correct' } })
    if (path === '/v1/task/list' && JSON.parse(String(init.body)).id === sourceId)
      return envelope(
        list({
          ...task,
          id: sourceId,
          kind: 'correct',
          input: { instruction: 'source task instruction' }
        })
      )
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes(`/drafts/${id}`)
  fireEvent.click(
    await screen.findByRole('link', {
      name: messages['task.attribution'].replace('{name}', user.username)
    })
  )
  expect(await screen.findByText('source task instruction')).toBeTruthy()
  expect(screen.getByLabelText('URL').textContent).toBe(`/tasks?id=${sourceId}`)
})

it.each([false, true])(
  'guides an empty library according to draft attention (%s)',
  async (pending) => {
    const data = draftStatusFixture()
    if (pending) {
      data.sections.drafts.counts.attention = 1
      data.sections.drafts.counts.queued_human = 1
    }
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      if (path === '/v1/status/get') return envelope(data)
      if (path === '/v1/space/list')
        return envelope(list({ id, space: 'global', access: 'write', page_count: 0 }))
      if (path === '/v1/memory/query') return envelope({ hits: [], pinned: [], total: 0 })
      return fixtureResponse(path, init)
    })
    setSession(user)
    renderRoutes('/memory')
    if (pending) {
      fireEvent.click(await screen.findByRole('link', { name: messages['setup.drafts'] }))
      expect(await screen.findByRole('link', { name: draftSummary.title ?? '' })).toBeTruthy()
    } else {
      expect(
        (await screen.findByRole('link', { name: messages['setup.connect'] })).getAttribute('href')
      ).toBe('/agents')
      fireEvent.click(screen.getByRole('link', { name: messages['setup.models'] }))
      expect(await screen.findByText(provider.name)).toBeTruthy()
      fireEvent.click(await screen.findByRole('link', { name: messages['setup.reviewer'] }))
      expect(await screen.findByText('fixture-builtin-prompt')).toBeTruthy()
    }
  }
)

it('shows the first published memory while other drafts remain pending', async () => {
  let attention = 3
  let published = false
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/status/get') {
      const data = draftStatusFixture()
      data.sections.drafts.counts.attention = attention
      data.sections.drafts.counts.queued_human = attention
      if (attention > 0) data.notices.push({ type: 'drafts_queued_human', count: attention })
      return envelope(data)
    }
    if (path === '/v1/space/list') {
      return envelope(list({ id, space: 'global', access: 'write', page_count: published ? 1 : 0 }))
    }
    if (path === '/v1/memory/query') {
      const { needs_review } = JSON.parse(String(init.body))
      const hits = published && !needs_review ? [hit] : []
      return envelope({ hits, pinned: [], total: hits.length })
    }
    return fixtureResponse(path, init)
  })
  const draftCount = (count: number) => messages['memory.drafts'].replace('{count}', String(count))
  const tick = () => act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))
  setSession(user)
  vi.useFakeTimers()
  try {
    renderRoutes('/memory')
    await vi.waitFor(() => {
      expect(screen.getByText(messages['setup.waiting'])).toBeTruthy()
      expect(screen.getByRole('link', { name: draftCount(3) })).toBeTruthy()
      expect(screen.queryByRole('link', { name: hit.title })).toBeNull()
    })

    published = true
    attention = 2
    await tick()
    await vi.waitFor(() => {
      expect(screen.getByRole('link', { name: hit.title })).toBeTruthy()
      expect(screen.getByRole('link', { name: draftCount(2) })).toBeTruthy()
    })

    attention = 0
    await tick()
    await vi.waitFor(() => {
      expect(screen.getByRole('link', { name: hit.title })).toBeTruthy()
      expect(screen.queryByRole('link', { name: /待处理草稿/ })).toBeNull()
      expect(screen.queryByText(messages['setup.waiting'])).toBeNull()
    })
  } finally {
    cleanup()
    vi.useRealTimers()
  }
})

it('offers provider creation before a model can be selected', async () => {
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) =>
    path === '/v1/provider/list' ? envelope({ items: [] }) : fixtureResponse(path, init)
  )
  setSession(user)
  renderRoutes('/settings/providers')
  await screen.findByText(messages['setup.provider'])
  expect(screen.queryByRole('combobox')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: messages['provider.create'] }))
  expect(await screen.findByRole('dialog')).toBeTruthy()
})

it('shows the saved reviewer model and the active key count for an external agent', async () => {
  const external = {
    ...agent,
    id: '00000000-0000-4000-8000-000000000002',
    name: 'external-fixture',
    builtin: false,
    profile: null,
    keys: [{ id, name: 'laptop', revoked_at: null }]
  }
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) =>
    path === '/v1/agent/list'
      ? envelope({
          items: [
            {
              ...agent,
              profile: {
                ...agent.profile,
                provider_id: provider.id,
                model: 'review-model',
                timeout_ms: 10000
              }
            },
            external
          ],
          total: 2
        })
      : fixtureResponse(path, init)
  )
  setSession(user)
  renderRoutes('/agents')
  expect(await screen.findByText('review-model')).toBeTruthy()
  expect(await screen.findByText(messages['setup.keyCount'].replace('{count}', '1'))).toBeTruthy()
})

it('retains an unsuccessful name and opens the newly created agent after correction', async () => {
  const existing: Agent = {
    ...agent,
    id: '00000000-0000-4000-8000-000000000002',
    name: 'existing-host',
    builtin: false,
    profile: null
  }
  const items = [agent, existing]
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/agent/list') return envelope({ items })
    if (path === '/v1/agent/create') {
      const { name } = JSON.parse(String(init.body))
      if (name === existing.name)
        return Response.json(
          { code: 40008, message: 'Agent already exists', details: { reason: 'agent_exists' } },
          { status: 409 }
        )
      const created = {
        ...existing,
        id: '00000000-0000-4000-8000-000000000003',
        name: name.trim().toLowerCase()
      }
      items.push(created)
      return envelope(null)
    }
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes('/agents')
  await screen.findByText(messages['setup.noKey'])
  fireEvent.click(screen.getByRole('button', { name: messages['agent.create'] }))
  const dialog = within(await screen.findByRole('dialog'))
  const input = dialog.getByRole('textbox')
  const save = dialog.getByRole('button', {
    name: new RegExp(messages['common.save'].split('').join(' *'))
  })
  fireEvent.change(input, { target: { value: existing.name } })
  fireEvent.click(save)
  await dialog.findByRole('alert')
  expect(dialog.getByDisplayValue(existing.name)).toBeTruthy()
  fireEvent.change(input, { target: { value: 'New-Host' } })
  fireEvent.click(save)
  const drawer = within(await screen.findByRole('dialog', { name: 'new-host' }))
  expect(drawer.getByRole('combobox', { name: messages['agent.default'] })).toBeTruthy()
  expect(drawer.getByRole('button', { name: messages['agent.keyCreate'] })).toBeTruthy()
  expect(drawer.getByRole('link', { name: messages['setup.guide'] })).toBeTruthy()
})

it('links projects to their filtered memories and opens account settings from the avatar', async () => {
  vi.stubGlobal('fetch', vi.fn(fixtureResponse))
  setSession(user)
  renderSession('/settings/projects')
  const project = await screen.findByRole('link', { name: /fixture-project/ })
  expect(project.getAttribute('href')).toBe(`/memory?project=${id}`)
  fireEvent.click(project)
  await screen.findByRole('link', { name: hit.title })
  fireEvent.click(screen.getByRole('button', { name: /fixture-account/ }))
  fireEvent.click(await screen.findByRole('link', { name: messages['menu.settings.account'] }))
  await screen.findByText('fixture-account-key')
})

it('keeps a duplicate board entry editable and defaults to the personal space', async () => {
  let submitted: unknown
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/space/list')
      return envelope({
        items: ['agent:fixture-agent', 'global', `user:${user.username}`].map((space, i) => ({
          space,
          id: String(i),
          access: 'write',
          page_count: 0
        })),
        total: 3
      })
    if (path === '/v1/board/set') {
      submitted = JSON.parse(String(init.body))
      return Response.json(
        { code: 40022, details: { reason: 'board_card_exists' } },
        { status: 409 }
      )
    }
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes('/board')
  fireEvent.click(await screen.findByRole('button', { name: messages['board.create'] }))
  fireEvent.change(await screen.findByLabelText(messages['board.key']), {
    target: { value: 'sample' }
  })
  fireEvent.change(screen.getByLabelText(messages['board.text']), {
    target: { value: 'new-content' }
  })
  fireEvent.click(screen.getByRole('button', { name: /保\s*存/ }))
  await screen.findByText(messages['board.exists'])
  expect(submitted).toMatchObject({
    create_only: true,
    key: 'sample',
    space: `user:${user.username}`
  })
  expect(screen.getByDisplayValue('new-content')).toBeTruthy()
})

it('keeps effective access visible for a redundant read grant and links directly to agent history', async () => {
  const external = {
    ...agent,
    id: 'external-id',
    name: 'external',
    builtin: false,
    profile: null,
    grants: [{ space: 'global', space_id: id, access: 'read' }]
  }
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/agent/list') return envelope({ items: [agent, external], total: 2 })
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes('/agents')
  const history = await screen.findByRole('link', {
    name: messages['agent.historyFor'].replace('{name}', messages['agent.builtin.reviewer'])
  })
  expect(history.getAttribute('href')).toBe(`/agents/${agent.id}?tab=history`)
  fireEvent.click(
    screen.getByRole('button', {
      name: messages['agent.manageFor'].replace('{name}', external.name)
    })
  )
  await screen.findByText(messages['agent.fixedWrite'])
  expect(screen.getByRole('button', { name: messages['agent.clearGrant'] })).toBeTruthy()
  expect(screen.queryByRole('button', { name: messages['agent.revokeGrant'] })).toBeNull()
})

it('opens reviewer history in a separate tab and keeps the current page across configuration', async () => {
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/conversation/agent-list') {
      const { page } = JSON.parse(String(init.body))
      return envelope({
        items: [{ ...replay, title: `Review page ${page}`, state: 'pending' }],
        total: 24
      })
    }
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes(`/agents/${id}?page=2`)
  await screen.findByRole('link', { name: 'Review page 2' })
  fireEvent.click(screen.getByRole('tab', { name: messages['agent.profile'] }))
  await screen.findByText('fixture-builtin-prompt')
  fireEvent.click(screen.getByRole('tab', { name: messages['chat.conversations'] }))
  await screen.findByRole('link', { name: 'Review page 2' })
})

it('queries just the selected worker and keeps the time range when clearing it', async () => {
  const from = '2026-03-06T11:15:00.000Z',
    to = '2026-03-06T11:30:00.000Z'
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/v1/log/list') {
      const body = JSON.parse(String(init.body))
      if (
        body.from !== from ||
        body.to !== to ||
        body.stream !== 'job' ||
        body.type !== 'job_finished'
      )
        throw Error('unexpected log range')
      return envelope({
        items: [
          {
            time: from,
            name: body.worker ?? 'index',
            type: 'job_finished',
            fields: { duration_ms: 90, outcome: 'succeeded' }
          }
        ],
        next_cursor: null
      })
    }
    return fixtureResponse(path, init)
  })
  setSession(user)
  renderRoutes(`/observe/workers?from=${from}&to=${to}`)
  fireEvent.click(
    await screen.findByRole('link', {
      name: messages['log.workerLogs'].replace('{worker}', messages['status.worker.review'])
    })
  )
  await screen.findByText(messages['status.worker.review'])
  fireEvent.click(screen.getByRole('button', { name: messages['log.allWorkers'] }))
  await screen.findByText(messages['status.worker.index'])
})

it('previews a related page without leaving the article and returns through the reading path to the original search', async () => {
  const bp = vi.spyOn(Grid, 'useBreakpoint').mockReturnValue({ lg: true, md: true, sm: true })
  try {
    const second = '00000000-0000-4000-8000-000000000002'
    const third = '00000000-0000-4000-8000-000000000003'
    const from = new URLSearchParams({ q: 'release', preview: id }).toString()
    const start = `/memory/${id}?${new URLSearchParams({ from })}`
    const secondPath = `/memory/${second}?${new URLSearchParams({ from, via: id })}`
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      const input = JSON.parse(String(init.body))
      if (path === '/v1/page/get')
        return envelope({
          ...page,
          id: input.id,
          title: `Title ${input.id}`,
          body: `Body ${input.id}${input.id === id ? `\n\n[Direct link](/memory/${second})` : ''}`
        })
      if (path === '/v1/page/related') {
        const next = input.id === id ? second : input.id === second ? third : id
        return envelope({ items: [{ id: next, title: `Title ${next}`, reason: 'reference' }] })
      }
      return fixtureResponse(path, init)
    })
    setSession(user)
    renderRoutes(start)
    const url = () => screen.getByLabelText('URL').textContent
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(second) }))
    await screen.findByText(`Body ${second}`)
    screen.getByText(`Body ${id}`)
    expect(url()).toBe(start)
    expect(
      screen.getByRole('link', { name: 'Direct link', hidden: true }).getAttribute('href')
    ).toBe(secondPath)
    fireEvent.click(screen.getByRole('link', { name: messages['memory.openPage'] }))
    fireEvent.click(await screen.findByRole('link', { name: `Title ${third}` }))
    await screen.findByText(`Body ${third}`)
    expect(
      screen.getByRole('link', { name: messages['page.previousPage'] }).getAttribute('href')
    ).toBe(secondPath)
    expect((await screen.findByRole('link', { name: `Title ${id}` })).getAttribute('href')).toBe(
      start
    )
    fireEvent.click(screen.getByRole('link', { name: messages['page.readingStart'] }))
    await screen.findByText(`Body ${id}`)
    expect(url()).toBe(start)
    expect(
      screen.getByRole('link', { name: messages['menu.memory.library'] }).getAttribute('href')
    ).toBe(`/memory?${from}`)
  } finally {
    bp.mockRestore()
  }
})
