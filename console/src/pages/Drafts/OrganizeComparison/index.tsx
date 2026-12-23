import { Link, useIntl } from '@umijs/max'
import { Collapse, Flex, Typography } from 'antd'
import type { Draft } from '@/api/types'
import DiffView from '@/components/DiffView'
import Markdown from '@/components/Markdown'
import { organizeModeLabels } from '@/labels'

type Props = {
  organize: NonNullable<Draft['organize']>
  title: string
  targetId: Draft['target_page_id']
}

const OrganizeComparison: React.FC<Props> = ({ organize, title, targetId }) => {
  const { formatMessage } = useIntl()
  const { mode, intro, entries } = organize
  const modes = organizeModeLabels(formatMessage)

  return (
    <Flex vertical gap="middle" className="wrap-anywhere">
      <Typography.Text type="secondary">{modes[mode]}</Typography.Text>
      <Typography.Title level={3} className="app-section-title">
        {targetId && mode !== 'split' ? <Link to={`/memory/${targetId}`}>{title}</Link> : title}
      </Typography.Title>
      {intro && <Markdown body={intro} title={title} linkMemory />}
      {entries.map(({ page_id, title: entryTitle, entry, before, body }, index) => {
        const key = page_id ?? `${index}:${entryTitle}`
        const label = entryTitle || page_id
        if (mode === 'split' && body !== undefined) {
          return (
            <Collapse
              key={key}
              size="small"
              items={[
                {
                  key,
                  label: (
                    <>
                      <Typography.Text strong>{entryTitle}</Typography.Text> · {entry}
                    </>
                  ),
                  children: <Markdown body={body} title={entryTitle ?? ''} linkMemory />
                }
              ]}
            />
          )
        }
        return (
          <Flex key={key} vertical gap="small" align="start">
            {page_id ? (
              <Link to={`/memory/${page_id}`}>{label}</Link>
            ) : (
              <Typography.Text strong>{label}</Typography.Text>
            )}
            {mode === 'refresh' && before !== entry ? (
              <div className="w-full">
                <DiffView before={before ?? ''} after={entry} />
              </div>
            ) : (
              <Typography.Text>{entry}</Typography.Text>
            )}
            {mode === 'split' && (
              <Typography.Text type="secondary">
                {formatMessage({ id: 'draft.stale' })}
              </Typography.Text>
            )}
          </Flex>
        )
      })}
    </Flex>
  )
}

export default OrganizeComparison
