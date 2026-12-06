import { TranslationOutlined } from '@ant-design/icons'
import { SelectLang, useIntl } from '@umijs/max'
import { Button, type DropdownProps } from 'antd'

// SelectLang forwards the trigger prop to its antd Dropdown.
const dropdown = { trigger: ['click'] } satisfies Pick<DropdownProps, 'trigger'>

export default function LanguageSwitch() {
  const { formatMessage } = useIntl()
  const label = formatMessage({ id: 'app.language' })
  return (
    <SelectLang
      {...dropdown}
      reload={false}
      style={{ padding: 0 }}
      icon={
        <Button
          type="text"
          title={label}
          aria-label={label}
          aria-haspopup="menu"
          icon={<TranslationOutlined aria-hidden="true" />}
        />
      }
    />
  )
}
