import { useIntl } from '@umijs/max'
import { Typography } from 'antd'
import { diffLines } from 'diff'
import { useMemo } from 'react'

type Props = { before: string; after: string; editing?: boolean }

const DiffView: React.FC<Props> = ({ before, after, editing }) => {
  const { formatMessage } = useIntl()
  const changes = useMemo(
    () =>
      editing
        ? diffLines(before, after, { maxEditLength: 1000, timeout: 100 })
        : diffLines(before, after, { ignoreNewlineAtEof: true, stripTrailingCr: true }),
    [before, after, editing]
  )

  if (!changes)
    return (
      <>
        <Typography.Paragraph>{formatMessage({ id: 'edit.large' })}</Typography.Paragraph>
        <Typography.Text strong>{formatMessage({ id: 'edit.old' })}</Typography.Text>
        <pre className="app-pre">{before}</pre>
        <Typography.Text strong>{formatMessage({ id: 'edit.mine' })}</Typography.Text>
        <pre className="app-pre">{after}</pre>
      </>
    )
  if (!changes.some((part) => part.added || part.removed)) {
    return <Typography.Text type="secondary">{formatMessage({ id: 'diff.same' })}</Typography.Text>
  }
  return (
    <pre className="app-diff">
      {changes.map((part, index) => {
        // The offset distinguishes repeated lines in this read-only sequence.
        const key = `${index}:${part.count}`
        if (part.added) {
          return (
            <ins key={key}>
              {'+ '}
              {part.value}
            </ins>
          )
        }
        if (part.removed) {
          return (
            <del key={key}>
              {'− '}
              {part.value}
            </del>
          )
        }
        if (editing && part.count > 7) {
          const lines = part.value.split('\n')
          const start = index === 0 ? '' : `${lines.slice(0, 3).join('\n')}\n`
          const end = index === changes.length - 1 ? '' : `\n${lines.slice(-4).join('\n')}`
          return (
            <span key={key}>
              {start}…{end}
            </span>
          )
        }
        return <span key={key}>{part.value}</span>
      })}
    </pre>
  )
}

export default DiffView
