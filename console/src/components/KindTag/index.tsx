import { useIntl } from '@umijs/max'
import { Tag, Tooltip } from 'antd'
import { type Kind, semanticLabels } from '@/semantics'

const KindTag: React.FC<{ kind: Kind; count?: string }> = ({ kind, count }) => {
  const { formatMessage } = useIntl()
  const { color, label } = semanticLabels(formatMessage).kind[kind]
  const tag = <Tag color={color}>{count === undefined ? label : `${label} ${count}`}</Tag>

  return kind === 'fragment' ? (
    <Tooltip title={formatMessage({ id: 'status.fragmentRatioHint' })}>{tag}</Tooltip>
  ) : (
    tag
  )
}

export default KindTag
