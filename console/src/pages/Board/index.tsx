import { EllipsisOutlined, PlusOutlined } from '@ant-design/icons'
import { ProTable } from '@ant-design/pro-components'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useIntl, useSearchParams } from '@umijs/max'
import {
  App,
  Button,
  Card,
  Col,
  Dropdown,
  Empty,
  Flex,
  Grid,
  Row,
  Segmented,
  Select,
  Spin,
  Statistic,
  Tag,
  Typography
} from 'antd'
import { useState } from 'react'
import { activeCards, endedCards, removeCard, saveCard } from '@/api/board'
import { useSpaces } from '@/api/catalog'
import type { BoardCard, EndedBoardCard } from '@/api/types'
import ConsolePage from '@/components/ConsolePage'
import QueryError from '@/components/QueryError'
import { formatRequestError, formatSpace } from '@/labels'
import { formatDateTime } from '@/utils/datetime'
import CardForm from './CardForm'

const rows = 20
const author = ({ updated_by }: BoardCard) =>
  updated_by.name ? `${updated_by.type}:${updated_by.name}` : updated_by.type

export default function Board() {
  const { formatMessage: t } = useIntl()
  const compact = Grid.useBreakpoint().lg === false
  const [params, setParams] = useSearchParams()
  const [editing, setEditing] = useState<BoardCard | null>()
  const client = useQueryClient()
  const { message, modal } = App.useApp()
  const status = params.get('status') === 'ended' ? 'ended' : 'active'
  const space = params.get('space') ?? undefined
  const pageParam = Number(params.get('page'))
  const page =
    Number.isInteger(pageParam) && pageParam > 0 && pageParam <= 2147483647 ? pageParam : 1
  const spaces = useSpaces()
  const writable = spaces.data?.filter((item) => item.access === 'write') ?? []
  const current = useQuery({
    queryKey: ['board', 'active', space],
    queryFn: ({ signal }) => activeCards(space, signal),
    enabled: status === 'active',
    refetchInterval: ({ state }) => {
      const now = Date.now()
      return (
        state.data?.reduce((wait, card) => {
          const until = Date.parse(card.expires_at) - now
          return until > 0 ? Math.min(wait, until + 250) : wait
        }, 30_000) ?? 30_000
      )
    }
  })
  const history = useQuery({
    queryKey: ['board', 'ended', space, page],
    queryFn: ({ signal }) => endedCards(space, page, rows, signal),
    enabled: status === 'ended'
  })
  const refresh = () => client.invalidateQueries({ queryKey: ['board'] })
  const save = useMutation({
    mutationFn: saveCard,
    onSuccess: async ({ result }) => {
      setEditing(undefined)
      if (space && space !== result.space) update('space', result.space)
      await refresh()
    }
  })

  function update(key: string, value?: string) {
    const next = new URLSearchParams(params)
    next.delete('page')
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next)
  }

  function edit(card: BoardCard | null) {
    save.reset()
    setEditing(card)
  }

  function endedTag(card: EndedBoardCard) {
    return (
      <Tag color={card.reason === 'deleted' ? 'error' : 'default'}>
        {card.reason === 'deleted' ? t({ id: 'board.deleted' }) : t({ id: 'board.expired' })}
      </Tag>
    )
  }

  function content(card: EndedBoardCard) {
    return (
      <Flex vertical gap={4} className="wrap-anywhere">
        {card.data && (
          <Typography.Text strong>
            {card.data.value} {card.data.unit}
          </Typography.Text>
        )}
        <span>{card.text}</span>
        {card.description && <Typography.Text type="secondary">{card.description}</Typography.Text>}
      </Flex>
    )
  }

  function endedInfo(card: EndedBoardCard) {
    return (
      <Flex vertical gap={4} className="wrap-anywhere">
        <Typography.Text type="secondary">{formatDateTime(card.ended_at)}</Typography.Text>
        <Typography.Text type="secondary">
          {t({ id: 'board.author' })} · {author(card)}
        </Typography.Text>
      </Flex>
    )
  }

  function confirmDelete(card: BoardCard) {
    modal.confirm({
      title: t({ id: 'board.confirmDelete' }, { name: card.name || card.key }),
      okText: t({ id: 'board.delete' }),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await removeCard(card)
          await refresh()
        } catch (error) {
          void message.error(formatRequestError(error, t))
          throw error
        }
      }
    })
  }

  return (
    <ConsolePage
      title={t({ id: 'menu.board' })}
      extra={
        status === 'active' && writable.length > 0
          ? [
              <Button
                key="create"
                type="primary"
                icon={<PlusOutlined aria-hidden="true" />}
                onClick={() => edit(null)}
              >
                {t({ id: 'board.create' })}
              </Button>
            ]
          : []
      }
    >
      {spaces.error && <QueryError error={spaces.error} retry={() => void spaces.refetch()} />}
      <Card variant="borderless">
        <Flex vertical gap="small">
          <Flex gap="middle" wrap>
            <Segmented
              aria-label={t({ id: 'board.status' })}
              value={status}
              onChange={(value) => update('status', value === 'ended' ? value : undefined)}
              options={[
                { value: 'active', label: t({ id: 'board.active' }) },
                { value: 'ended', label: t({ id: 'board.ended' }) }
              ]}
            />
            <Select
              aria-label={t({ id: 'board.space' })}
              className="app-filter-select"
              style={{ inlineSize: '100%' }}
              allowClear
              placeholder={t({ id: 'board.allSpaces' })}
              value={space}
              options={spaces.data?.map(({ space }) => ({
                value: space,
                label: formatSpace(space, t)
              }))}
              onChange={(value) => update('space', value)}
            />
          </Flex>
          {status === 'active' && (
            <Typography.Text type="secondary">{t({ id: 'board.hint' })}</Typography.Text>
          )}
        </Flex>
      </Card>
      {status === 'active' ? (
        <>
          {current.error && (
            <QueryError error={current.error} retry={() => void current.refetch()} />
          )}
          {current.isPending && <Spin />}
          {current.data?.length === 0 && (
            <Card variant="borderless">
              <Empty description={t({ id: 'board.none' })} />
            </Card>
          )}
          <Row gutter={[16, 16]}>
            {current.data?.map((card) => (
              <Col key={JSON.stringify([card.space, card.key])} xs={24} md={12} xl={8}>
                <Card
                  variant="borderless"
                  title={
                    <span className="wrap-anywhere whitespace-normal">{card.name || card.key}</span>
                  }
                  extra={
                    writable.some((item) => item.space === card.space) && (
                      <Dropdown
                        menu={{
                          items: [
                            {
                              key: 'edit',
                              label: t({ id: 'board.edit' }),
                              onClick: () => edit(card)
                            },
                            {
                              key: 'delete',
                              label: t({ id: 'board.delete' }),
                              danger: true,
                              onClick: () => confirmDelete(card)
                            }
                          ]
                        }}
                        trigger={['click']}
                      >
                        <Button
                          type="text"
                          aria-label={t({ id: 'board.actions' }, { name: card.name || card.key })}
                          icon={<EllipsisOutlined />}
                        />
                      </Dropdown>
                    )
                  }
                >
                  <Flex vertical gap="small">
                    <Typography.Text type="secondary">{formatSpace(card.space, t)}</Typography.Text>
                    {card.type === 'number' && card.data && (
                      <Statistic value={card.data.value} suffix={card.data.unit} />
                    )}
                    <Typography.Text className="wrap-anywhere">{card.text}</Typography.Text>
                    {card.description && (
                      <Typography.Text className="wrap-anywhere" type="secondary">
                        {card.description}
                      </Typography.Text>
                    )}
                    {card.name && (
                      <Typography.Text type="secondary" className="wrap-anywhere">
                        {t({ id: 'board.key' })} · {card.key}
                      </Typography.Text>
                    )}
                    <Typography.Text type="secondary">
                      {t({ id: 'board.expiryLabel' }, { time: formatDateTime(card.expires_at) })}
                    </Typography.Text>
                    <Typography.Text type="secondary">
                      {t(
                        { id: 'board.updatedLabel' },
                        { author: author(card), time: formatDateTime(card.updated_at) }
                      )}
                    </Typography.Text>
                  </Flex>
                </Card>
              </Col>
            ))}
          </Row>
        </>
      ) : (
        <>
          {history.error && (
            <QueryError error={history.error} retry={() => void history.refetch()} />
          )}
          <ProTable<EndedBoardCard>
            rowKey={(card) =>
              JSON.stringify([card.space, card.key, card.updated_at, card.ended_at])
            }
            search={false}
            options={false}
            tableLayout="fixed"
            showHeader={!compact}
            locale={{ emptyText: history.error ? false : t({ id: 'board.noHistory' }) }}
            loading={history.isPending}
            dataSource={history.data?.items}
            pagination={{
              current: page,
              pageSize: rows,
              total: history.data?.total,
              showSizeChanger: false,
              hideOnSinglePage: true,
              onChange: (next) => update('page', next === 1 ? undefined : String(next))
            }}
            columns={[
              {
                key: 'card',
                title: t({ id: 'board.name' }),
                render: (_, card) => (
                  <Flex vertical gap={4} className="wrap-anywhere">
                    <Flex gap="small" wrap align="center">
                      <Typography.Text strong>{card.name || card.key}</Typography.Text>
                      {compact && endedTag(card)}
                    </Flex>
                    <Typography.Text type="secondary">
                      {formatSpace(card.space, t)}
                      {card.name && ` · ${card.key}`}
                    </Typography.Text>
                    {compact && (
                      <>
                        {content(card)}
                        {endedInfo(card)}
                      </>
                    )}
                  </Flex>
                )
              },
              {
                key: 'text',
                title: t({ id: 'board.text' }),
                hideInTable: compact,
                render: (_, card) => content(card)
              },
              {
                key: 'reason',
                title: t({ id: 'board.endReason' }),
                width: 120,
                hideInTable: compact,
                render: (_, card) => endedTag(card)
              },
              {
                key: 'ended',
                title: t({ id: 'board.endedAt' }),
                hideInTable: compact,
                render: (_, card) => endedInfo(card)
              }
            ]}
          />
        </>
      )}
      {editing !== undefined && (
        <CardForm
          card={editing}
          spaces={writable}
          space={space}
          pending={save.isPending}
          error={save.error}
          onClose={() => setEditing(undefined)}
          onSave={(input) => save.mutate(input)}
        />
      )}
    </ConsolePage>
  )
}
