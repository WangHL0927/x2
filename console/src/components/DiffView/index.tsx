import { useIntl } from '@umijs/max'
import { Typography } from 'antd'
import { diffLines } from 'diff'
import { useMemo } from 'react'

type Props = { before: string; after: string }

const DiffView: React.FC<Props> = ({ before, after }) => {
  const { formatMessage } = useIntl()
  const changes = useMemo(
    () => diffLines(before, after, { ignoreNewlineAtEof: true, stripTrailingCr: true }),
    [before, after]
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
        return <span key={key}>{part.value}</span>
      })}
    </pre>
  )
}

export default DiffView
