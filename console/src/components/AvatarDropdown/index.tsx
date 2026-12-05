import { LogoutOutlined } from '@ant-design/icons'
import { useIntl } from '@umijs/max'
import { App, Dropdown } from 'antd'
import { useState } from 'react'
import { post } from '@/api/client'
import { getSession, setSession } from '@/api/session'
import { formatRequestError } from '@/labels'

type Props = React.PropsWithChildren<{ username: string }>

const AvatarDropdown: React.FC<Props> = ({ username, children }) => {
  const { formatMessage } = useIntl()
  const { message } = App.useApp()
  const [pending, setPending] = useState(false)

  async function logout() {
    setPending(true)
    try {
      await post<null>('/auth/logout')
      setSession(null)
    } catch (error) {
      if (getSession()) void message.error(formatRequestError(error, formatMessage))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dropdown
      trigger={['click']}
      placement="bottomRight"
      arrow
      menu={{
        selectedKeys: [],
        items: [
          {
            key: 'logout',
            label: formatMessage({ id: 'session.logout' }),
            icon: <LogoutOutlined aria-hidden="true" />,
            disabled: pending,
            onClick: () => void logout()
          }
        ]
      }}
    >
      <button
        type="button"
        disabled={pending}
        aria-haspopup="menu"
        aria-label={formatMessage({ id: 'session.account' }, { username })}
        className="app-account-button"
      >
        {children}
      </button>
    </Dropdown>
  )
}

export default AvatarDropdown
