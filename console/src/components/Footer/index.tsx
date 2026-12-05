import { DefaultFooter } from '@ant-design/pro-components'
import { useIntl } from '@umijs/max'
import { version } from '../../../package.json'

const Footer: React.FC = () => {
  const { formatMessage } = useIntl()
  return (
    <DefaultFooter
      links={false}
      copyright={formatMessage(
        { id: 'app.copyright' },
        { year: new Date().getFullYear(), version }
      )}
    />
  )
}

export default Footer
