import { Link, useIntl } from '@umijs/max'
import { Alert, Card } from 'antd'
import type { Draft } from '@/api/types'
import Markdown from '@/components/Markdown'

const ConsolidateComparison: React.FC<{ draft: Draft }> = ({ draft }) => {
  const { formatMessage } = useIntl()
  const label = formatMessage({ id: 'page.compare' })
  return (
    <Card size="small" title={<h3 className="app-section-title">{label}</h3>}>
      <div className="app-consolidate-comparison">
        <Card size="small" title={formatMessage({ id: 'task.consolidatedDraft' })}>
          <Markdown body={draft.proposed.body ?? ''} title={draft.proposed.title ?? ''} />
        </Card>
        {draft.consolidate_pages?.map(({ id, title, body }) => (
          <Card
            size="small"
            key={id}
            title={
              title ? (
                <Link to={`/memory/${id}`}>{title}</Link>
              ) : (
                formatMessage({ id: 'task.originalPage' })
              )
            }
          >
            {body === undefined ? (
              <Alert
                type="warning"
                showIcon
                title={formatMessage({ id: 'task.originalChanged' })}
              />
            ) : (
              <Markdown body={body} title={title ?? ''} />
            )}
          </Card>
        ))}
      </div>
    </Card>
  )
}

export default ConsolidateComparison
