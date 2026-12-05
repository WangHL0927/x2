import { useIntl } from '@umijs/max'
import { Badge, Flex, Typography, theme } from 'antd'
import type { StatusSections } from '@/api/types'
import { chartColorTokens } from '@/semantics'
import Section from '../../Section'
import './style.css'

const Storage: React.FC<{ storage: NonNullable<StatusSections['storage']> }> = ({ storage }) => {
  const { formatMessage, formatNumber } = useIntl()
  const { token } = theme.useToken()
  const labels = {
    memory: formatMessage({ id: 'menu.memory.library' }),
    drafts: formatMessage({ id: 'menu.memory.drafts' }),
    conversations: formatMessage({ id: 'menu.chat' }),
    logs: formatMessage({ id: 'menu.observe.logs' }),
    metrics: formatMessage({ id: 'status.storageMetrics' }),
    other: formatMessage({ id: 'status.storageOther' })
  }
  const groups = storage.groups.map((group) => ({
    ...group,
    label: labels[group.key],
    color: token[chartColorTokens[`storage.${group.key}`]]
  }))
  const formatStorage = (bytes: number) => {
    const [unit, divisor] =
      bytes >= 1_000_000_000
        ? (['GB', 1_000_000_000] as const)
        : bytes >= 1_000_000
          ? (['MB', 1_000_000] as const)
          : (['KB', 1_000] as const)
    return `${formatNumber(bytes / divisor)} ${unit}`
  }
  const amounts = (bytes: number, rows?: number) => (
    <Flex gap="small" wrap="wrap">
      <Typography.Text>{formatStorage(bytes)}</Typography.Text>
      {rows !== undefined && (
        <Typography.Text type="secondary">
          {formatMessage({ id: 'status.storageRows' }, { rows: formatNumber(rows) })}
        </Typography.Text>
      )}
    </Flex>
  )

  return (
    <Section
      title={formatMessage({ id: 'status.storage' })}
      extra={
        <Typography.Text type="secondary">
          {formatMessage(
            { id: 'status.storageUsed' },
            { bytes: formatStorage(storage.database_bytes) }
          )}
        </Typography.Text>
      }
    >
      <div className="app-storage-bar">
        {groups
          .filter(({ bytes }) => bytes > 0)
          .map(({ key, bytes, color }) => (
            <span key={key} style={{ flexGrow: bytes, backgroundColor: color }} />
          ))}
      </div>
      <Flex gap="middle" wrap="wrap">
        {groups.map(({ key, label, color }) => (
          <Badge key={key} color={color} text={label} />
        ))}
      </Flex>
      <Flex component="ul" className="app-storage-list" vertical gap="small">
        {groups
          .toSorted(
            (a, b) => Number(a.key === 'other') - Number(b.key === 'other') || b.bytes - a.bytes
          )
          .map(({ key, bytes, rows, tables, label, color }) => (
            <li key={key}>
              <Flex justify="space-between" gap="small" wrap="wrap">
                <Badge color={color} text={label} />
                {amounts(bytes, rows)}
              </Flex>
              {(key === 'logs' || key === 'metrics') && (
                <Flex component="ul" className="app-storage-tables" vertical gap="small">
                  {tables.map((table) => (
                    <Flex
                      component="li"
                      key={table.name}
                      justify="space-between"
                      gap="small"
                      wrap="wrap"
                    >
                      <Typography.Text>{table.name}</Typography.Text>
                      {amounts(table.bytes, table.rows)}
                    </Flex>
                  ))}
                </Flex>
              )}
            </li>
          ))}
      </Flex>
    </Section>
  )
}

export default Storage
