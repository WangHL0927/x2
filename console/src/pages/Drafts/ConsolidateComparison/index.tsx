import { LeftOutlined, RightOutlined } from '@ant-design/icons'
import { Link, useIntl } from '@umijs/max'
import { Alert, Button, Empty, Flex, Select, Tag, Typography } from 'antd'
import { useState } from 'react'
import type { Draft } from '@/api/types'
import Markdown from '@/components/Markdown'

const ConsolidateComparison: React.FC<{ draft: Draft }> = ({ draft }) => {
  const { formatMessage: t } = useIntl()
  const [selected, setSelected] = useState<string>()
  const pages = draft.consolidate_pages ?? []
  const index = Math.max(
    0,
    pages.findIndex((page) => page.id === selected)
  )
  const source = pages[index]
  const role = (id: string) =>
    id === draft.target_page_id ? t({ id: 'draft.targetRole' }) : t({ id: 'draft.archiveRole' })
  const sourceLabel = t({ id: 'draft.source' })
  const proposalLabel = t({ id: 'task.consolidatedDraft' })
  return (
    <div className="app-consolidate-comparison">
      <div className="draft-document">
        <Flex align="center" wrap gap="small" className="draft-document-header">
          <Typography.Text strong>{proposalLabel}</Typography.Text>
          {draft.proposed.tags?.map((tag) => (
            <Tag key={tag}>{tag}</Tag>
          ))}
        </Flex>
        <section
          className="draft-scroll"
          aria-label={proposalLabel}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: The two documents scroll independently.
          tabIndex={0}
        >
          <Markdown body={draft.proposed.body ?? ''} title={draft.proposed.title ?? ''} />
        </section>
      </div>
      {source ? (
        <div className="draft-document">
          <Flex gap="small" align="center" className="draft-document-header">
            <Select
              style={{ flex: 1, minWidth: 0 }}
              aria-label={sourceLabel}
              value={source.id}
              labelRender={() =>
                source.title || t({ id: 'draft.sourceIndex' }, { index: index + 1 })
              }
              onChange={setSelected}
              options={pages.map((page, i) => ({
                value: page.id,
                label: `${i + 1}. ${page.title || t({ id: 'draft.sourceIndex' }, { index: i + 1 })} · ${page.body === undefined ? t({ id: 'draft.stale' }) : role(page.id)}`
              }))}
            />
            <Button
              aria-label={t({ id: 'draft.sourcePrev' })}
              icon={<LeftOutlined />}
              disabled={index === 0}
              onClick={() => setSelected(pages[index - 1].id)}
            />
            <Typography.Text type="secondary" style={{ whiteSpace: 'nowrap' }}>
              {index + 1} / {pages.length}
            </Typography.Text>
            <Button
              aria-label={t({ id: 'draft.sourceNext' })}
              icon={<RightOutlined />}
              disabled={index === pages.length - 1}
              onClick={() => setSelected(pages[index + 1].id)}
            />
          </Flex>
          <section
            key={source.id}
            className="draft-scroll"
            aria-label={sourceLabel}
            // biome-ignore lint/a11y/noNoninteractiveTabindex: Allow keyboard scrolling through this original.
            tabIndex={0}
          >
            {source.body === undefined ? (
              <Alert type="warning" showIcon title={t({ id: 'task.originalChanged' })} />
            ) : (
              <Flex vertical gap="middle">
                <Flex align="center" gap="small" wrap>
                  <Tag color={source.id === draft.target_page_id ? 'processing' : 'warning'}>
                    {role(source.id)}
                  </Tag>
                  {source.base_rev != null && (
                    <Typography.Text type="secondary">
                      {t({ id: 'draft.sourceVersion' }, { rev: source.base_rev })}
                    </Typography.Text>
                  )}
                  <Link to={`/memory/${source.id}`}>{t({ id: 'draft.openOriginal' })}</Link>
                </Flex>
                <Markdown body={source.body} title={source.title ?? ''} />
              </Flex>
            )}
          </section>
        </div>
      ) : (
        <Empty description={t({ id: 'task.originalChanged' })} />
      )}
    </div>
  )
}

export default ConsolidateComparison
