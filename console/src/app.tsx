import { GithubOutlined, MoonOutlined, SunOutlined, UserOutlined } from '@ant-design/icons'
import { type Settings as LayoutSettings, SettingDrawer } from '@ant-design/pro-components'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { RunTimeLayoutConfig } from '@umijs/max'
import { getLocale, history, Link, useIntl } from '@umijs/max'
import { Alert, App, Button, ConfigProvider, Spin, Tooltip, theme } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import defaultSettings from '../config/defaultSettings'
import { ApiError, post } from './api/client'
import {
  getSession,
  loginPath,
  type SessionUser,
  safeRedirect,
  setSession,
  subscribeToSession
} from './api/session'
import AvatarDropdown from './components/AvatarDropdown'
import { ErrorBoundary } from './components/Exception'
import Footer from './components/Footer'
import LanguageSwitch from './components/LanguageSwitch'
import StatusNotices from './components/StatusNotices'
import { formatRequestError } from './labels'
import { initialTheme, storeTheme, ThemeContext, type ThemeMode, useTheme } from './theme'
import './global.css'

const ThemeSwitch: React.FC = () => {
  const { formatMessage } = useIntl()
  const { mode, setMode } = useTheme()
  const label =
    mode === 'dark' ? formatMessage({ id: 'theme.light' }) : formatMessage({ id: 'theme.dark' })
  return (
    <Tooltip title={label}>
      <Button
        type="text"
        aria-label={label}
        icon={mode === 'dark' ? <SunOutlined /> : <MoonOutlined />}
        onClick={() => setMode(mode === 'dark' ? 'light' : 'dark')}
      />
    </Tooltip>
  )
}

const GitHubLink: React.FC = () => {
  const { formatMessage } = useIntl()
  const label = formatMessage({ id: 'app.github' })
  return (
    <Button
      type="text"
      href="https://github.com/WangHL0927/x2"
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      title={label}
      icon={<GithubOutlined />}
    />
  )
}

// Umi calls this runtime config from its layout component during render.
export const layout = function useLayoutConfig() {
  const user = useSyncExternalStore(subscribeToSession, getSession)
  const { mode, setMode } = useTheme()
  const [devSettings, setDevSettings] = useState<Partial<LayoutSettings>>({})
  const path = useSyncExternalStore(subscribeToHistory, readPathname)
  const [collapsed, setCollapsed] = useState(false)
  const [expanded, setExpanded] = useState<string[]>([])
  useEffect(() => {
    if (collapsed) return
    const group = /^\/(memory|drafts|tasks|stats)(\/|$)/.test(path)
      ? 'memory'
      : path.startsWith('/observe/')
        ? 'observe'
        : path.startsWith('/settings/')
          ? '/settings'
          : undefined
    if (group) setExpanded((keys) => (keys.includes(group) ? keys : [...keys, group]))
  }, [path, collapsed])
  const settings = {
    ...defaultSettings,
    ...devSettings,
    navTheme: mode === 'dark' ? ('realDark' as const) : defaultSettings.navTheme
  }
  const username = user?.username ?? ''

  return {
    ...settings,
    actionsRender: () => [
      <LanguageSwitch key="lang" />,
      <GitHubLink key="github" />,
      <ThemeSwitch key="theme" />,
      <StatusNotices key="notices" />
    ],
    avatarProps: {
      icon: <UserOutlined aria-hidden="true" />,
      title: <span className="app-account-name">{username}</span>,
      render: (_: unknown, avatarChildren: React.ReactNode) => (
        <AvatarDropdown username={username}>{avatarChildren}</AvatarDropdown>
      )
    },
    footerRender: () => <Footer />,
    childrenRender:
      process.env.NODE_ENV === 'development'
        ? (children: React.ReactNode) => (
            <>
              {children}
              <SettingDrawer
                settings={settings}
                disableUrlParams
                enableDarkTheme
                onSettingChange={(next) => {
                  setDevSettings(next)
                  const nextMode = next.navTheme === 'realDark' ? 'dark' : 'light'
                  if (nextMode !== mode) setMode(nextMode)
                }}
              />
            </>
          )
        : undefined,
    rightContentRender: false,
    ErrorBoundary,
    // Open pathless groups on direct visits as well as menu navigation.
    onCollapse: setCollapsed,
    menuProps: { openKeys: expanded, onOpenChange: setExpanded },
    menu: { type: 'sub', locale: true, autoClose: false },
    menuItemRender: (item, dom) =>
      item.path && !item.isUrl ? (
        <Link to={item.path} onClick={item.isMobile ? item.onClick : undefined}>
          {dom}
        </Link>
      ) : (
        dom
      )
  } satisfies ReturnType<RunTimeLayoutConfig>
} satisfies RunTimeLayoutConfig

const QuerySession: React.FC<React.PropsWithChildren> = ({ children }) => {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            networkMode: 'always',
            refetchOnReconnect: true,
            retry: (failures, error) =>
              failures < 1 && (!(error instanceof ApiError) || error.status >= 500)
          },
          mutations: { networkMode: 'always' }
        }
      })
  )
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

const readPathname = () => history.location.pathname
const subscribeToHistory = (listener: () => void) => history.listen(listener)

async function loadSession(setError: (error: Error | null) => void, signal?: AbortSignal) {
  setError(null)
  try {
    const { result: user } = await post<SessionUser>('/auth/me', {}, signal)
    if (!signal?.aborted && getSession() === undefined) setSession(user)
  } catch (error) {
    if (!signal?.aborted && getSession() === undefined) {
      setError(error instanceof Error ? error : new Error())
    }
  }
}

const AppProviders: React.FC<React.PropsWithChildren> = ({ children }) => {
  const user = useSyncExternalStore(subscribeToSession, getSession)
  const pathname = useSyncExternalStore(subscribeToHistory, readPathname)
  const [sessionError, setSessionError] = useState<Error | null>(null)
  const { formatMessage, locale } = useIntl()
  // Umi falls back to Chinese messages for unsupported browser locales.
  const usesDefaultLocale = getLocale() !== locale
  const [mode, setMode] = useState<ThemeMode>(initialTheme)
  const themeContext = useMemo(
    () => ({
      mode,
      setMode: (next: ThemeMode) => {
        storeTheme(next)
        setMode(next)
      }
    }),
    [mode]
  )
  const needsLogin = user === null && pathname !== loginPath
  const connected = !!user && pathname === loginPath

  useEffect(() => {
    const controller = new AbortController()
    if (getSession() === undefined) void loadSession(setSessionError, controller.signal)
    return () => controller.abort()
  }, [])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  useEffect(() => {
    document.documentElement.dataset.theme = mode
  }, [mode])

  useEffect(() => {
    if (pathname === loginPath) {
      document.title = formatMessage(
        { id: 'session.title' },
        { name: formatMessage({ id: 'app.title' }) }
      )
    }
  }, [formatMessage, pathname])

  useEffect(() => {
    if (needsLogin) {
      const { pathname, search, hash } = history.location
      const target = pathname + search + hash
      history.replace(
        target === '/' ? loginPath : `${loginPath}?redirect=${encodeURIComponent(target)}`
      )
    } else if (connected) {
      history.replace(safeRedirect(new URLSearchParams(history.location.search).get('redirect')))
    }
  }, [needsLogin, connected])

  return (
    <ThemeContext.Provider value={themeContext}>
      <ConfigProvider
        locale={usesDefaultLocale ? zhCN : undefined}
        direction={usesDefaultLocale ? 'ltr' : undefined}
        theme={{
          cssVar: { key: 'app' },
          token: { colorPrimary: defaultSettings.colorPrimary },
          algorithm: mode === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm
        }}
      >
        <App className="app-root">
          {user === undefined && (
            <div className="login-screen">
              {sessionError ? (
                <Alert
                  type="error"
                  showIcon
                  title={formatMessage({ id: 'common.loadError' })}
                  description={formatRequestError(sessionError, formatMessage, '')}
                  action={
                    <Button onClick={() => void loadSession(setSessionError)}>
                      {formatMessage({ id: 'common.retry' })}
                    </Button>
                  }
                />
              ) : (
                <Spin />
              )}
            </div>
          )}
          {user !== undefined && (
            <QuerySession key={user?.username ?? ''}>
              {needsLogin || connected ? null : children}
            </QuerySession>
          )}
        </App>
      </ConfigProvider>
    </ThemeContext.Provider>
  )
}

// Umi wraps innerProvider with its locale provider.
export function innerProvider(container: React.ReactNode) {
  return <AppProviders>{container}</AppProviders>
}
