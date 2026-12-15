import { useIntl } from '@umijs/max'
import { Button, DatePicker, Drawer, Form, Input, InputNumber, Select } from 'antd'
import type { Dayjs } from 'dayjs'
import dayjs from 'dayjs'
import { useEffect } from 'react'
import { ApiError } from '@/api/client'
import { getSession } from '@/api/session'
import type { BoardCard, BoardSet, Space } from '@/api/types'
import QueryError from '@/components/QueryError'
import { formatSpace } from '@/labels'
import { dialogWidth } from '@/theme'

type Fields = {
  space: string
  key: string
  name?: string
  type: BoardCard['type']
  text: string
  value?: number
  unit?: string
  description?: string
  expiry: number | 'custom'
  expiresAt?: Dayjs
}

type Props = {
  card: BoardCard | null
  spaces: Space[]
  space?: string
  pending: boolean
  error: Error | null
  onClose: () => void
  onSave: (input: BoardSet) => void
}

const count = (max: number) => ({
  max,
  strategy: (value: string) => [...value].length,
  exceedFormatter: (value: string) => [...value].slice(0, max).join('')
})

export default function CardForm({ card, spaces, space, pending, error, onClose, onSave }: Props) {
  const { formatMessage: t } = useIntl()
  const [form] = Form.useForm<Fields>()
  const type = Form.useWatch('type', form) ?? card?.type ?? 'text'
  const expiry = Form.useWatch('expiry', form) ?? (card ? 'custom' : 24)
  const duplicate =
    !card && error instanceof ApiError && error.details?.reason === 'board_card_exists'
  useEffect(() => {
    if (duplicate) {
      form.setFields([{ name: 'key', errors: [t({ id: 'board.exists' })] }])
      form.scrollToField('key', { focus: true })
    }
  }, [duplicate, form, t])
  const required = [{ required: true, message: t({ id: 'board.required' }) }]
  const preferred =
    spaces.find((item) => item.space === space) ??
    spaces.find((item) => item.space === `user:${getSession()?.username}`)
  const initialValues: Partial<Fields> = {
    space: card?.space ?? preferred?.space ?? (spaces.length === 1 ? spaces[0]?.space : undefined),
    key: card?.key,
    name: card?.name ?? undefined,
    type: card?.type ?? 'text',
    text: card?.text,
    value: card?.data?.value,
    unit: card?.data?.unit,
    description: card?.description ?? undefined,
    expiry: card ? 'custom' : 24,
    expiresAt: card ? dayjs(card.expires_at) : undefined
  }

  function save(values: Fields) {
    const { expiry, expiresAt, value, unit, ...fields } = values
    if (expiry === 'custom' && !expiresAt) return
    if (fields.type === 'number' && value === undefined) return
    const ends =
      expiresAt && expiry === 'custom'
        ? { expires_at: expiresAt.toISOString() }
        : { ttl_hours: Number(expiry) }
    onSave({
      ...fields,
      create_only: card ? undefined : true,
      name: fields.name || undefined,
      description: fields.description || undefined,
      data:
        fields.type === 'number' && value !== undefined
          ? { value, unit: unit || undefined }
          : undefined,
      ...ends
    })
  }

  return (
    <Drawer
      open
      title={card ? t({ id: 'board.edit' }) : t({ id: 'board.create' })}
      size={dialogWidth.form}
      onClose={onClose}
      extra={
        <Button type="primary" loading={pending} onClick={() => form.submit()}>
          {t({ id: 'common.save' })}
        </Button>
      }
    >
      {error && !duplicate && <QueryError error={error} />}
      <Form
        form={form}
        layout="vertical"
        initialValues={initialValues}
        onFinish={save}
        onValuesChange={(fields) => {
          if ('space' in fields) form.setFields([{ name: 'key', errors: [] }])
        }}
        disabled={pending}
      >
        <Form.Item label={t({ id: 'board.space' })} name="space" rules={required}>
          {card ? (
            <Input readOnly />
          ) : (
            <Select
              options={spaces.map(({ space }) => ({ value: space, label: formatSpace(space, t) }))}
            />
          )}
        </Form.Item>
        <Form.Item
          label={t({ id: 'board.key' })}
          name="key"
          rules={[
            ...required,
            { pattern: /^[a-z0-9][a-z0-9._-]{0,63}$/, message: t({ id: 'board.invalidKey' }) }
          ]}
        >
          <Input readOnly={!!card} maxLength={64} />
        </Form.Item>
        <Form.Item label={t({ id: 'board.name' })} name="name">
          <Input count={count(64)} />
        </Form.Item>
        <Form.Item label={t({ id: 'board.type' })} name="type" rules={required}>
          <Select
            options={[
              { value: 'text', label: t({ id: 'board.typeText' }) },
              { value: 'number', label: t({ id: 'board.typeNumber' }) }
            ]}
          />
        </Form.Item>
        <Form.Item label={t({ id: 'board.text' })} name="text" rules={required}>
          <Input count={count(200)} />
        </Form.Item>
        {type === 'number' && (
          <>
            <Form.Item label={t({ id: 'board.value' })} name="value" rules={required}>
              <InputNumber />
            </Form.Item>
            <Form.Item label={t({ id: 'board.unit' })} name="unit">
              <Input count={count(16)} />
            </Form.Item>
          </>
        )}
        <Form.Item label={t({ id: 'board.description' })} name="description">
          <Input.TextArea count={count(500)} />
        </Form.Item>
        <Form.Item label={t({ id: 'board.expiry' })} name="expiry" rules={required}>
          <Select
            options={[
              { value: 1, label: t({ id: 'board.oneHour' }) },
              { value: 24, label: t({ id: 'board.oneDay' }) },
              { value: 168, label: t({ id: 'board.sevenDays' }) },
              { value: 720, label: t({ id: 'board.thirtyDays' }) },
              { value: 'custom', label: t({ id: 'board.customExpiry' }) }
            ]}
          />
        </Form.Item>
        {expiry === 'custom' && (
          <Form.Item
            label={t({ id: 'board.expiresAt' })}
            name="expiresAt"
            rules={[
              ...required,
              {
                validator: (_, value: Dayjs | undefined) => {
                  const now = Date.now()
                  return !value ||
                    (value.valueOf() > now && value.valueOf() <= now + 30 * 86_400_000)
                    ? Promise.resolve()
                    : Promise.reject(new Error(t({ id: 'board.invalidExpiry' })))
                }
              }
            ]}
          >
            <DatePicker showTime />
          </Form.Item>
        )}
      </Form>
    </Drawer>
  )
}
