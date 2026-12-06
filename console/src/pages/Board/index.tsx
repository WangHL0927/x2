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
    enabled: status === 'active'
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
            className="app-filter-select app-select-wide"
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
      </Card>
      {status === 'active' ? (
        <>
          {current.error && (
            <QueryError error={current.error} retry={() => void current.refetch()} />
          )}
          {current.isPending && <Spin />}
          {current.data?.length === 0 && (
            <Card variant="borderless">
              <Empty />
            </Card>
          )}
          <Row gutter={[16, 16]}>
            {current.data?.map((card) => (
              <Col key={JSON.stringify([card.space, card.key])} xs={24} md={12} xl={8}>
                <Card
                  variant="borderless"
                  title={card.name || card.key}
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
                          aria-label={t({ id: 'common.actions' })}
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
                    <Typography.Text>{card.text}</Typography.Text>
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
            scroll={{ x: 'max-content' }}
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
                dataIndex: 'space',
                title: t({ id: 'board.space' }),
                render: (_, row) => formatSpace(row.space, t)
              },
              { dataIndex: 'key', title: t({ id: 'board.key' }) },
              { dataIndex: 'name', title: t({ id: 'board.name' }) },
              { dataIndex: 'text', title: t({ id: 'board.text' }) },
              {
                dataIndex: 'reason',
                title: t({ id: 'board.endReason' }),
                render: (_, card) => (
                  <Tag color={card.reason === 'deleted' ? 'error' : 'default'}>
                    {card.reason === 'deleted'
                      ? t({ id: 'board.deleted' })
                      : t({ id: 'board.expired' })}
                  </Tag>
                )
              },
              {
                dataIndex: 'ended_at',
                title: t({ id: 'board.endedAt' }),
                render: (_, card) => formatDateTime(card.ended_at)
              },
              {
                dataIndex: 'updated_by',
                title: t({ id: 'board.author' }),
                render: (_, card) => author(card)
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
