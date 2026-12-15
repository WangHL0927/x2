import {
  EditOutlined,
  FileSearchOutlined,
  HistoryOutlined,
  MenuOutlined,
  PlusOutlined,
  PushpinOutlined,
  ReadOutlined,
  SearchOutlined
} from '@ant-design/icons'
import { PageContainer } from '@ant-design/pro-components'
import Conversations from '@ant-design/x/es/conversations'
import Sender, { type SenderRef } from '@ant-design/x/es/sender'
import {
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient
} from '@tanstack/react-query'
import { Link, useIntl, useLocation, useNavigate, useParams } from '@umijs/max'
import {
  Alert,
  App,
  Button,
  Card,
  Drawer,
  Empty,
  Flex,
  Grid,
  Input,
  Modal,
  Spin,
  Tooltip,
  Typography
} from 'antd'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  archiveConversation,
  getConversation,
  listConversations,
  renameConversation,
  sendConversation
} from '@/api/agent'
import { ApiError } from '@/api/client'
import { sessionRevision } from '@/api/session'
import type { Conversation, ConversationItem, ConversationList } from '@/api/types/agent'
import ConversationMessages, { assistantText } from '@/components/ConversationMessages'
import QueryError from '@/components/QueryError'
import { chatErrorLabels, formatRequestError } from '@/labels'
import { browserTimezone } from '@/utils/timezone'
import { conversationBubbles } from './Messages'
import './style.css'
import { dialogWidth } from '@/theme'

const listKey = ['conversations'] as const
const detailKey = (id?: string) => ['conversation', id] as const

type MemoryContext = { query: string } | { pageId: string; title: string }

const Chat: React.FC = () => {
  const { id } = useParams()
  const navigate = useNavigate()
  const { formatMessage } = useIntl()
  const { message: notifications } = App.useApp()
  const client = useQueryClient()
  const { md } = Grid.useBreakpoint()
  const sender = useRef<SenderRef>(null)
  const [drawer, setDrawer] = useState(false)
  const state = useLocation().state as { memory?: MemoryContext } | null
  const [source, setSource] = useState<MemoryContext | undefined>(() =>
    id ? undefined : state?.memory
  )
  const revision = sessionRevision()
  const draftKey = useMemo(() => ['chat-drafts', revision], [revision])
  const slot = id ?? (source ? JSON.stringify(source) : '')
  const [drafts, setDrafts] = useState(() => {
    const previous = new Map(client.getQueryData<Map<string, string>>(draftKey))
    if (source && !previous.has(slot)) previous.set(slot, initialPrompt())
    return previous
  })
  function initialPrompt() {
    if (!source) return ''
    if ('pageId' in source)
      return formatMessage({ id: 'chat.pagePrompt' }, { title: source.title, id: source.pageId })
    return source.query ? formatMessage({ id: 'chat.searchPrompt' }, { query: source.query }) : ''
  }
  useEffect(() => {
    client.setQueryData(draftKey, drafts)
  }, [client, draftKey, drafts])
  const content = drafts.get(slot) ?? ''
  function setContent(value: string) {
    setDrafts((previous) => {
      const next = new Map(previous)
      if (value) next.set(slot, value)
      else next.delete(slot)
      return next
    })
  }
  function example(value: string) {
    setContent(value)
    sender.current?.focus()
  }
  // Consume the draft once so reload and forward navigation start clean.
  useEffect(() => {
    if (!id && state?.memory) navigate('/chat', { replace: true, state: null })
  }, [id, navigate, state])
  const pageSource = source && 'pageId' in source ? source : undefined
  const [sending, setSending] = useState(false)
  const [delta, setDelta] = useState('')
  const [compacting, setCompacting] = useState(false)
  const [requestError, setRequestError] = useState<string | null>(null)
  const [archive, setArchive] = useState<ConversationItem | null>(null)
  const [rename, setRename] = useState<ConversationItem | null>(null)
  const active = useRef<{ controller: AbortController; id?: string } | null>(null)
  const errorLabels = chatErrorLabels(formatMessage)

  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 180)
    return () => clearTimeout(timer)
  }, [search])
  const resultsKey = [...listKey, q] as const
  const conversations = useInfiniteQuery({
    queryKey: resultsKey,
    queryFn: ({ pageParam, signal }) => listConversations(pageParam, signal, q),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    retry: false
  })
  const detail = useQuery({
    queryKey: detailKey(id),
    queryFn: ({ signal }) => getConversation(id ?? '', signal),
    enabled: Boolean(id) && !(sending && active.current?.id === id),
    refetchInterval: (query) =>
      !query.state.error && query.state.data?.runs.some((run) => run.status === 'running')
        ? 3000
        : false,
    retry: false
  })

  useEffect(() => () => active.current?.controller.abort(), [])
  useEffect(() => {
    setRequestError(null)
    if (active.current && active.current.id !== id) {
      active.current.controller.abort()
      setDelta('')
      setCompacting(false)
    }
  }, [id])

  const updateTitle = (
    conversationId: string,
    title: string,
    source: Conversation['title_source']
  ) => {
    client.setQueryData<Conversation>(
      detailKey(conversationId),
      (current) => current && { ...current, title, title_source: source }
    )
    client.setQueryData<InfiniteData<ConversationList>>(
      resultsKey,
      (current) =>
        current && {
          ...current,
          pages: current.pages.map((page) => ({
            ...page,
            items: page.items.map((item) =>
              item.id === conversationId ? { ...item, title } : item
            )
          }))
        }
    )
  }

  const renameAction = useMutation({
    mutationFn: (item: ConversationItem) => renameConversation(item.id, item.title.trim()),
    onSuccess: (_result, item) => {
      updateTitle(item.id, item.title.trim(), 'user')
      setRename(null)
      void client.invalidateQueries({ queryKey: listKey })
    },
    onError: (error) => notifications.error(formatRequestError(error, formatMessage))
  })
  const archiveAction = useMutation({
    mutationFn: archiveConversation,
    onSuccess: (_result, id) => {
      setArchive(null)
      client.setQueryData<Conversation>(
        detailKey(id),
        (current) => current && { ...current, archived_at: new Date().toISOString() }
      )
      void client.invalidateQueries({ queryKey: listKey })
      void client.invalidateQueries({ queryKey: detailKey(id) })
    },
    onError: (error) => notifications.error(formatRequestError(error, formatMessage))
  })

  function selectConversation(selected?: string) {
    if (id !== selected || (!selected && source && !sending)) {
      setSource(undefined)
      active.current?.controller.abort()
      if (!id && !selected) setContent('')
      setDelta('')
      setCompacting(false)
      setRequestError(null)
      navigate(selected ? `/chat/${selected}` : '/chat')
    } else if (!id && !sending) sender.current?.focus()
    setDrawer(false)
  }

  async function send(text: string) {
    if (
      active.current ||
      running ||
      detail.data?.archived_at ||
      !text.trim() ||
      Array.from(text).length > 20_000
    )
      return
    const request = { id, controller: new AbortController() }
    active.current = request
    const { signal } = request.controller
    let runId: string | undefined
    setSending(true)
    setRequestError(null)
    if (id) await client.cancelQueries({ queryKey: detailKey(id) })
    try {
      for await (const event of sendConversation(
        { conversation_id: id, content: text, timezone: browserTimezone() },
        signal
      )) {
        if (signal.aborted) break
        switch (event.type) {
          case 'run': {
            const { conversation_id, run_id, title, user_message } = event.data
            request.id = conversation_id
            runId = run_id
            const at = user_message.created_at
            client.setQueryData<Conversation>(detailKey(conversation_id), (current) => ({
              id: conversation_id,
              title,
              title_source: 'auto',
              archived_at: null,
              summary_seq: 0,
              created_at: at,
              updated_at: at,
              ...current,
              messages: [...(current?.messages ?? []), user_message],
              runs: [
                ...(current?.runs ?? []),
                {
                  id: run_id,
                  status: 'running',
                  error: null,
                  started_at: at,
                  finished_at: null
                }
              ]
            }))
            setContent('')
            if (!id) {
              setSource(undefined)
              navigate(`/chat/${conversation_id}`, { replace: true })
              void client.invalidateQueries({ queryKey: listKey })
            }
            break
          }
          case 'compacting':
            setCompacting(true)
            break
          case 'delta':
            setCompacting(false)
            setDelta((previous) => previous + event.data.text)
            break
          case 'message':
            if (event.data.role === 'assistant') {
              setDelta('')
              setCompacting(false)
            }
            client.setQueryData<Conversation>(
              detailKey(request.id),
              (current) => current && { ...current, messages: [...current.messages, event.data] }
            )
            break
          case 'title':
            if (request.id) updateTitle(request.id, event.data.title, 'model')
            break
          case 'error':
          case 'done':
            client.setQueryData<Conversation>(
              detailKey(request.id),
              (current) =>
                current && {
                  ...current,
                  runs: current.runs.map((run) =>
                    run.id === runId
                      ? {
                          ...run,
                          status: event.type === 'error' ? 'failed' : 'succeeded',
                          error: event.type === 'error' ? event.data.reason : null
                        }
                      : run
                  )
                }
            )
            break
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        const reason = error instanceof ApiError ? error.details?.reason : undefined
        setRequestError(
          error instanceof ApiError
            ? formatRequestError(error, formatMessage, reason && errorLabels[reason])
            : runId
              ? null
              : formatMessage({ id: 'chat.deliveryUnknown' })
        )
      }
    } finally {
      active.current = null
      setSending(false)
      setDelta('')
      setCompacting(false)
      if (request.id) void client.invalidateQueries({ queryKey: detailKey(request.id) })
      void client.invalidateQueries({ queryKey: listKey })
    }
  }

  const running =
    !sending && !detail.isError && detail.data?.runs.some((run) => run.status === 'running')
  const tooLong = content.length > 20_000 && Array.from(content).length > 20_000
  const revoked =
    detail.error instanceof ApiError &&
    detail.error.details?.reason === 'conversation_access_revoked'
  const savedItems = useMemo(
    () =>
      conversationBubbles(
        detail.data,
        chatErrorLabels(formatMessage),
        formatMessage({ id: 'chat.cancelled' })
      ),
    [detail.data, formatMessage]
  )
  const items = [...savedItems]
  if (compacting) {
    items.push({
      key: 'compacting',
      role: 'ai',
      content: formatMessage({ id: 'chat.compacting' })
    })
  }
  if (delta) items.push(assistantText('delta', delta))

  const rows = conversations.data?.pages.flatMap((page) => page.items) ?? []
  const sidebar = (
    <Flex vertical gap="small" className="chat-history">
      <Button
        type="primary"
        icon={<PlusOutlined aria-hidden />}
        onClick={() => selectConversation()}
      >
        {formatMessage({ id: 'chat.new' })}
      </Button>
      <Input
        type="search"
        prefix={<SearchOutlined aria-hidden />}
        allowClear
        value={search}
        maxLength={100}
        placeholder={formatMessage({ id: 'chat.search' })}
        aria-label={formatMessage({ id: 'chat.search' })}
        onChange={(event) => setSearch(event.target.value)}
      />
      {conversations.isError && !conversations.isFetchNextPageError ? (
        <QueryError error={conversations.error} retry={() => void conversations.refetch()} />
      ) : conversations.isPending || q !== search.trim() ? (
        <Spin />
      ) : !rows.length ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            q ? formatMessage({ id: 'chat.noResults' }) : formatMessage({ id: 'chat.noHistory' })
          }
        />
      ) : (
        <div
          className="chat-conversations"
          key={q}
          onScroll={({ currentTarget }) => {
            const { scrollTop, scrollHeight, clientHeight } = currentTarget
            if (
              scrollHeight - scrollTop - clientHeight < 32 &&
              conversations.hasNextPage &&
              !conversations.isFetching &&
              !conversations.isError
            )
              void conversations.fetchNextPage()
          }}
        >
          <Conversations
            activeKey={id ?? ''}
            items={rows.map(({ id: key, title }) => ({
              key,
              label: title,
              icon:
                key !== id && drafts.get(key)?.trim() ? (
                  <Tooltip title={formatMessage({ id: 'chat.unsent' })}>
                    <EditOutlined aria-label={formatMessage({ id: 'chat.unsent' })} />
                  </Tooltip>
                ) : undefined
            }))}
            onActiveChange={selectConversation}
            menu={({ key }) => ({
              items: [
                { key: 'rename', label: formatMessage({ id: 'chat.rename' }) },
                {
                  key: 'archive',
                  disabled: Boolean((sending || running) && id === key),
                  label: formatMessage({ id: 'chat.archive' })
                }
              ],
              onClick: ({ key: action, domEvent }) => {
                domEvent.stopPropagation()
                if (action === 'archive') setArchive(rows.find((row) => row.id === key) ?? null)
                else setRename(rows.find((row) => row.id === key) ?? null)
              }
            })}
          />
          {conversations.hasNextPage && (
            <Button
              block
              type="link"
              loading={conversations.isFetchingNextPage}
              onClick={() => void conversations.fetchNextPage()}
            >
              {conversations.isFetchNextPageError
                ? formatMessage({ id: 'common.retry' })
                : formatMessage({ id: 'chat.more' })}
            </Button>
          )}
        </div>
      )}
    </Flex>
  )

  return (
    <PageContainer
      title={detail.isError ? undefined : detail.data?.title}
      extra={
        md ? undefined : (
          <Button icon={<MenuOutlined />} onClick={() => setDrawer(true)}>
            {formatMessage({ id: 'chat.conversations' })}
          </Button>
        )
      }
    >
      <div className="chat-layout">
        {md && (
          <Card
            className="chat-sidebar"
            classNames={{ body: 'chat-sidebar-body' }}
            variant="borderless"
          >
            {sidebar}
          </Card>
        )}
        <Card className="chat-main" variant="borderless" classNames={{ body: 'chat-main-body' }}>
          {detail.isError ? (
            revoked ? (
              <Alert type="error" showIcon title={errorLabels.conversation_access_revoked} />
            ) : (
              <QueryError error={detail.error} retry={() => void detail.refetch()} />
            )
          ) : !id && !sending && !items.length ? (
            <Flex
              vertical
              className="chat-messages overflow-auto"
              align="center"
              justify="center"
              gap="middle"
            >
              <Flex align="center" gap="small" className="chat-assistant">
                <ReadOutlined aria-hidden />
                {formatMessage({ id: 'agent.builtin.assistant' })}
              </Flex>
              <Typography.Title level={3} className="text-center">
                {pageSource
                  ? formatMessage({ id: 'chat.fromPage' })
                  : source && 'query' in source && source.query
                    ? formatMessage({ id: 'chat.fromSearch' })
                    : formatMessage({ id: 'chat.welcome' })}
              </Typography.Title>
              <Typography.Text type="secondary" className="text-center">
                {content
                  ? formatMessage({ id: 'chat.editFirst' })
                  : formatMessage({ id: 'chat.choose' })}
              </Typography.Text>
              {!content && (
                <Flex gap="small" wrap justify="center">
                  <Button
                    size="large"
                    icon={<HistoryOutlined aria-hidden />}
                    onClick={() => example(formatMessage({ id: 'chat.recentPrompt' }))}
                  >
                    {formatMessage({ id: 'chat.recent' })}
                  </Button>
                  <Button
                    size="large"
                    icon={<PushpinOutlined aria-hidden />}
                    onClick={() => example(formatMessage({ id: 'chat.rulesPrompt' }))}
                  >
                    {formatMessage({ id: 'chat.rules' })}
                  </Button>
                  <Button
                    size="large"
                    icon={<FileSearchOutlined aria-hidden />}
                    onClick={() => example(formatMessage({ id: 'chat.decisionsPrompt' }))}
                  >
                    {formatMessage({ id: 'chat.decisions' })}
                  </Button>
                </Flex>
              )}
              {source ? (
                <Button type="link" onClick={() => navigate(-1)}>
                  {pageSource
                    ? formatMessage({ id: 'chat.backToPage' })
                    : formatMessage({ id: 'chat.library' })}
                </Button>
              ) : (
                <Link to="/memory">{formatMessage({ id: 'chat.library' })}</Link>
              )}
            </Flex>
          ) : (
            <ConversationMessages
              key={`messages-${id ?? 'new'}`}
              className="chat-messages"
              items={items}
              autoScroll
            />
          )}
          {requestError && <Alert type="error" showIcon title={requestError} />}
          {running && (
            <Alert type="info" showIcon title={formatMessage({ id: 'chat.runInProgress' })} />
          )}
          {tooLong && !detail.data?.archived_at && (
            <Alert type="warning" showIcon title={formatMessage({ id: 'chat.tooLong' })} />
          )}
          {detail.data?.archived_at ? (
            <Alert
              type="info"
              showIcon
              title={formatMessage({ id: 'chat.archived' })}
              action={
                <Button onClick={() => selectConversation()}>
                  {formatMessage({ id: 'chat.new' })}
                </Button>
              }
            />
          ) : (
            <Sender
              ref={sender}
              key={`sender-${id ?? 'new'}`}
              placeholder={formatMessage({ id: 'chat.placeholder' })}
              value={content}
              onChange={setContent}
              onSubmit={(text) => void send(text)}
              loading={sending}
              readOnly={sending}
              disabled={
                running || revoked || Boolean(id && (!detail.data || detail.isError) && !sending)
              }
              onCancel={() => active.current?.controller.abort()}
            />
          )}
        </Card>
      </div>
      {!md && (
        <Drawer
          title={formatMessage({ id: 'chat.conversations' })}
          placement="left"
          open={drawer}
          onClose={() => setDrawer(false)}
        >
          {sidebar}
        </Drawer>
      )}
      <Modal
        open={!!archive}
        title={formatMessage({ id: 'chat.confirmArchive' })}
        okText={formatMessage({ id: 'chat.archive' })}
        confirmLoading={archiveAction.isPending}
        onOk={() => archive && archiveAction.mutate(archive.id)}
        onCancel={() => setArchive(null)}
      >
        <Typography.Paragraph strong>{archive?.title}</Typography.Paragraph>
        {formatMessage({ id: 'chat.archiveNote' })}
      </Modal>
      <Modal
        title={formatMessage({ id: 'chat.rename' })}
        width={dialogWidth.form}
        open={rename !== null}
        okText={formatMessage({ id: 'common.save' })}
        okButtonProps={{
          disabled: !rename?.title.trim() || Array.from(rename.title.trim()).length > 100
        }}
        confirmLoading={renameAction.isPending}
        onCancel={() => setRename(null)}
        onOk={() => rename && renameAction.mutate(rename)}
      >
        <Input
          value={rename?.title ?? ''}
          onChange={(event) => setRename((item) => item && { ...item, title: event.target.value })}
          onPressEnter={() => {
            if (rename?.title.trim() && Array.from(rename.title.trim()).length <= 100) {
              renameAction.mutate(rename)
            }
          }}
        />
      </Modal>
    </PageContainer>
  )
}

export default Chat
