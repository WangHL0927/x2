import { MenuOutlined } from '@ant-design/icons'
import { PageContainer } from '@ant-design/pro-components'
import Conversations from '@ant-design/x/es/conversations'
import Sender from '@ant-design/x/es/sender'
import {
  type InfiniteData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient
} from '@tanstack/react-query'
import { useIntl, useNavigate, useParams } from '@umijs/max'
import { Alert, App, Button, Card, Drawer, Grid, Input, Modal } from 'antd'
import { useEffect, useRef, useState } from 'react'
import {
  archiveConversation,
  getConversation,
  listConversations,
  renameConversation,
  sendConversation
} from '@/api/agent'
import { ApiError } from '@/api/client'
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

const Chat: React.FC = () => {
  const { id } = useParams()
  const navigate = useNavigate()
  const { formatMessage } = useIntl()
  const { message: notifications } = App.useApp()
  const client = useQueryClient()
  const { md } = Grid.useBreakpoint()
  const [drawer, setDrawer] = useState(false)
  const [content, setContent] = useState('')
  const [sending, setSending] = useState(false)
  const [delta, setDelta] = useState('')
  const [compacting, setCompacting] = useState(false)
  const [requestError, setRequestError] = useState<string | null>(null)
  const [rename, setRename] = useState<ConversationItem | null>(null)
  const active = useRef<{ controller: AbortController; id?: string } | null>(null)
  const errorLabels = chatErrorLabels(formatMessage)

  const conversations = useInfiniteQuery({
    queryKey: listKey,
    queryFn: ({ pageParam, signal }) => listConversations(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next_cursor,
    retry: false
  })
  const detail = useQuery({
    queryKey: detailKey(id),
    queryFn: ({ signal }) => getConversation(id ?? '', signal),
    enabled: Boolean(id) && !(sending && active.current?.id === id),
    retry: false
  })

  useEffect(() => () => active.current?.controller.abort(), [])
  useEffect(() => {
    if (active.current && active.current.id !== id) active.current.controller.abort()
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
      listKey,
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
    },
    onError: (error) => notifications.error(formatRequestError(error, formatMessage))
  })
  const archiveAction = useMutation({
    mutationFn: archiveConversation,
    onSuccess: (_result, id) => {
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
    if (id !== selected) {
      active.current?.controller.abort()
      setContent('')
      setDelta('')
      setCompacting(false)
      setRequestError(null)
      navigate(selected ? `/chat/${selected}` : '/chat')
    }
    setDrawer(false)
  }

  async function send(text: string) {
    if (active.current || !text.trim() || Array.from(text).length > 20_000) return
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
        setRequestError(formatRequestError(error, formatMessage, reason && errorLabels[reason]))
      }
    } finally {
      active.current = null
      setSending(false)
      setDelta('')
      setCompacting(false)
      if (request.id) {
        void client.invalidateQueries({ queryKey: detailKey(request.id) })
        void client.invalidateQueries({ queryKey: listKey })
      }
    }
  }

  const revoked =
    detail.error instanceof ApiError &&
    detail.error.details?.reason === 'conversation_access_revoked'
  const items = conversationBubbles(detail.data, errorLabels)
  if (compacting) {
    items.push({
      key: 'compacting',
      role: 'ai',
      content: formatMessage({ id: 'chat.compacting' })
    })
  }
  if (delta) items.push(assistantText('delta', delta))

  const rows = conversations.data?.pages.flatMap((page) => page.items) ?? []
  const sidebar = conversations.isError ? (
    <QueryError error={conversations.error} />
  ) : (
    <div
      className="chat-conversations"
      onScroll={({ currentTarget }) => {
        const { scrollTop, scrollHeight, clientHeight } = currentTarget
        if (
          scrollHeight - scrollTop - clientHeight < 32 &&
          conversations.hasNextPage &&
          !conversations.isFetching
        )
          void conversations.fetchNextPage()
      }}
    >
      <Conversations
        activeKey={id ?? ''}
        items={rows.map(({ id, title }) => ({ key: id, label: title }))}
        creation={{ label: formatMessage({ id: 'chat.new' }), onClick: () => selectConversation() }}
        onActiveChange={selectConversation}
        menu={({ key }) => ({
          items: [
            { key: 'rename', label: formatMessage({ id: 'chat.rename' }) },
            { key: 'archive', label: formatMessage({ id: 'chat.archive' }) }
          ],
          onClick: ({ key: action, domEvent }) => {
            domEvent.stopPropagation()
            if (action === 'archive') archiveAction.mutate(key)
            else setRename(rows.find((row) => row.id === key) ?? null)
          }
        })}
      />
    </div>
  )

  return (
    <PageContainer
      title={detail.data?.title}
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
          <Card className="chat-sidebar" variant="borderless">
            {sidebar}
          </Card>
        )}
        <Card className="chat-main" variant="borderless" classNames={{ body: 'chat-main-body' }}>
          {detail.isError ? (
            revoked ? (
              <Alert type="error" showIcon title={errorLabels.conversation_access_revoked} />
            ) : (
              <QueryError error={detail.error} />
            )
          ) : (
            <ConversationMessages className="chat-messages" items={items} autoScroll />
          )}
          {requestError && <Alert type="error" showIcon title={requestError} />}
          <Sender
            value={content}
            onChange={setContent}
            onSubmit={(text) => void send(text)}
            loading={sending}
            readOnly={sending}
            disabled={
              revoked ||
              Boolean(id && !detail.data && !sending) ||
              Boolean(detail.data?.archived_at)
            }
            onCancel={() => active.current?.controller.abort()}
          />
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
