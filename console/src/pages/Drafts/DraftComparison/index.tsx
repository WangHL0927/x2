import { useQuery } from '@tanstack/react-query'
import { useIntl } from '@umijs/max'
import { Alert, Card, Collapse, Flex, Spin } from 'antd'
import { contentFields } from '@/api/content'
import { getPage } from '@/api/pages'
import type { Draft } from '@/api/types'
import DiffView from '@/components/DiffView'
import QueryError from '@/components/QueryError'

type Props = { draft: Draft; id: string }

const DraftComparison: React.FC<Props> = ({ draft, id }) => {
  const { formatMessage } = useIntl()
  const current = useQuery({
    queryKey: ['page', id],
    queryFn: ({ signal }) => getPage(id, signal)
  })
  if (current.error) {
    return <QueryError error={current.error} retry={() => void current.refetch()} />
  }
  if (!current.data) return <Spin />

  const page = current.data
  const proposed = { ...page, ...draft.proposed }
  const deleted = draft.op === 'delete'
  const beforeFields = JSON.stringify(contentFields(page), null, 2)
  const afterFields = deleted ? '' : JSON.stringify(contentFields(proposed), null, 2)

  return (
    <Card
      size="small"
      title={<h3 className="app-section-title">{formatMessage({ id: 'page.compare' })}</h3>}
    >
      <Flex vertical gap="middle">
        {draft.base_rev !== null && draft.base_rev < page.rev && (
          <Alert
            type="warning"
            showIcon
            title={formatMessage({ id: 'draft.stale' })}
            description={formatMessage(
              { id: 'draft.staleDescription' },
              { base: draft.base_rev, current: page.rev }
            )}
          />
        )}
        <DiffView before={page.body} after={deleted ? '' : proposed.body} />
        {beforeFields !== afterFields && (
          <Collapse
            size="small"
            items={[
              {
                key: 'fields',
                label: formatMessage({ id: 'draft.metadataChanges' }),
                children: <DiffView before={beforeFields} after={afterFields} />
              }
            ]}
          />
        )}
      </Flex>
    </Card>
  )
}

export default DraftComparison
