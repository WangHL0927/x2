import { useIntl } from '@umijs/max'
import { Flex, Modal, Select, Tag, Typography } from 'antd'
import { useState } from 'react'
import type { Hit } from '@/api/types'
import PagePreview from '@/components/PagePreview'
import { TaskError } from '@/components/TaskNotice'
import { formatSpace } from '@/labels'

type Props = {
  hits: Hit[]
  pending: boolean
  error: Error | null
  remove: (id: string) => void
  close: () => void
  submit: () => void
}

export default function ConsolidationReview({
  hits,
  pending,
  error,
  remove,
  close,
  submit
}: Props) {
  const { formatMessage: t } = useIntl()
  const [pair, setPair] = useState([hits[0].id, hits[1].id])
  const left = hits.find((hit) => hit.id === pair[0]) ?? hits.find((hit) => hit.id !== pair[1])
  const right = hits.find((hit) => hit.id === pair[1]) ?? hits.find((hit) => hit.id !== left?.id)
  if (!left || !right) return null
  const count = hits.length
  return (
    <Modal
      open
      centered
      width={1120}
      className="memory-compare"
      title={t({ id: 'memory.reviewTitle' }, { count })}
      okText={t({ id: 'memory.queue' })}
      cancelText={t({ id: 'memory.return' })}
      confirmLoading={pending}
      cancelButtonProps={{ disabled: pending }}
      closable={!pending}
      onCancel={() => {
        if (!pending) close()
      }}
      onOk={() => {
        if (!pending) submit()
      }}
    >
      <Flex vertical gap="middle">
        <Flex gap="small" align="center" wrap>
          <Typography.Text strong>{formatSpace(left.space, t)}</Typography.Text>
          <Typography.Text type="secondary">{t({ id: 'memory.effect' })}</Typography.Text>
        </Flex>
        {error && <TaskError error={error} />}
        <Flex align="center" wrap gap="small" className="memory-review-set">
          <Typography.Text>{t({ id: 'memory.allSelected' }, { count })}</Typography.Text>
          {hits.map((hit) => (
            <Tag
              key={hit.id}
              title={hit.title}
              closable={
                !pending && { 'aria-label': t({ id: 'memory.removePage' }, { title: hit.title }) }
              }
              onClose={(event) => {
                event.preventDefault()
                remove(hit.id)
              }}
            >
              <span>{hit.title}</span>
            </Tag>
          ))}
        </Flex>
        <div className="memory-pair">
          {[left, right].map((hit, index) => {
            const other = index === 0 ? right : left
            return (
              <div className="memory-column" key={index === 0 ? 'left' : 'right'}>
                {count > 2 && (
                  <Select
                    aria-label={
                      index === 0 ? t({ id: 'memory.firstPage' }) : t({ id: 'memory.secondPage' })
                    }
                    value={hit.id}
                    options={hits.map((item) => ({
                      label: item.title,
                      value: item.id,
                      disabled: item.id === other.id
                    }))}
                    onChange={(id) => setPair(index === 0 ? [id, other.id] : [other.id, id])}
                  />
                )}
                <section
                  className="memory-reader-body"
                  key={hit.id}
                  aria-label={hit.title}
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: allow keyboard scrolling of either independent preview.
                  tabIndex={0}
                >
                  <PagePreview hit={hit} />
                </section>
              </div>
            )
          })}
        </div>
      </Flex>
    </Modal>
  )
}
