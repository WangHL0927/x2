import { MessageChannel } from 'node:worker_threads'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { AppContext } from '@umijs/renderer-react/dist/appContext'
import { createClientRoutes } from '@umijs/renderer-react/dist/routes'
import { App, ConfigProvider } from 'antd'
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

function renderRoutes(entry: string) {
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
        if (body.space !== 'global' || body.key !== key || body.text !== value || !body.ttl_hours)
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
  fireEvent.click(screen.getByRole('button', { name: messages['common.actions'] }))
  fireEvent.click(await screen.findByRole('menuitem', { name: messages['board.delete'] }))
  fireEvent.click(await screen.findByRole('button', { name: /删\s*除/ }))
  await screen.findByRole('radio', { name: messages['board.ended'] })
  fireEvent.click(screen.getByText(messages['board.ended']))
  await screen.findByRole('cell', { name: value })
})
