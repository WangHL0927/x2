import { LockOutlined, UserOutlined } from '@ant-design/icons'
import { LoginForm, ProFormText } from '@ant-design/pro-components'
import { useIntl } from '@umijs/max'
import { Alert, App, Form, theme } from 'antd'
import { useEffect, useState } from 'react'
import { ApiError, post } from '@/api/client'
import { type SessionUser, setSession } from '@/api/session'
import Footer from '@/components/Footer'
import LanguageSwitch from '@/components/LanguageSwitch'
import { requestErrorType } from '@/labels'
import defaultSettings from '../../../config/defaultSettings'

type Credentials = { username: string; password: string }

const Login: React.FC = () => {
  const { formatMessage } = useIntl()
  const { message } = App.useApp()
  const { token } = theme.useToken()
  const [form] = Form.useForm<Credentials>()
  const [failure, setFailure] = useState<{ title: string; type?: string } | null>(null)
  const [retryUntil, setRetryUntil] = useState(0)
  const [remaining, setRemaining] = useState(0)

  useEffect(() => {
    if (!retryUntil) return
    const tick = () => {
      const seconds = Math.max(0, Math.ceil((retryUntil - Date.now()) / 1000))
      setRemaining(seconds)
      if (!seconds) setRetryUntil(0)
    }
    const interval = window.setInterval(tick, 1000)
    return () => window.clearInterval(interval)
  }, [retryUntil])

  async function login({ username, password }: Credentials) {
    setFailure(null)
    try {
      // ponytail: 只有默认租户时不显示租户输入；有第二个租户时再加回来（后端仍接受 tenant 参数）
      const { result } = await post<SessionUser>('/auth/login', {
        username: username.trim(),
        password
      })
      void message.success(formatMessage({ id: 'session.welcome' }, { username: result.username }))
      setSession(result)
    } catch (error) {
      const apiError = error instanceof ApiError ? error : null
      const type = requestErrorType(error, formatMessage)
      const title = apiError?.message || formatMessage({ id: 'common.unknownError' })
      setFailure({ title, type })
      const seconds = apiError?.details?.retry_after_seconds ?? 0
      if (apiError?.status === 429 && seconds > 0) {
        setRemaining(seconds)
        setRetryUntil(Date.now() + seconds * 1000)
      }
      form.resetFields(['password'])
    }
  }

  return (
    <div className="login-screen">
      <div className="login-lang">
        <LanguageSwitch />
      </div>
      <main className="login-main">
        <LoginForm<Credentials>
          form={form}
          logo={<img alt="" src={defaultSettings.logo} />}
          size="large"
          contentStyle={{ minWidth: 0, maxWidth: '100%', paddingBlockStart: token.paddingLG }}
          title={formatMessage({ id: 'app.title' })}
          message={
            failure && (
              <Alert
                className="login-message"
                type="error"
                showIcon
                title={failure.title}
                description={
                  <>
                    {failure.type && <div>{failure.type}</div>}
                    {remaining > 0 && (
                      <div>
                        {formatMessage({ id: 'session.retryAfter' }, { seconds: remaining })}
                      </div>
                    )}
                  </>
                }
              />
            )
          }
          submitter={{
            searchConfig: { submitText: formatMessage({ id: 'session.login' }) },
            submitButtonProps: { disabled: remaining > 0 }
          }}
          onFinish={login}
        >
          <ProFormText
            name="username"
            placeholder={formatMessage({ id: 'session.usernameRequired' })}
            rules={[
              {
                required: true,
                whitespace: true,
                message: formatMessage({ id: 'session.usernameRequired' })
              }
            ]}
            fieldProps={{
              'aria-label': formatMessage({ id: 'session.username' }),
              prefix: <UserOutlined aria-hidden="true" />,
              variant: 'filled',
              autoComplete: 'username',
              maxLength: 128
            }}
          />
          <ProFormText.Password
            name="password"
            placeholder={formatMessage({ id: 'session.passwordRequired' })}
            rules={[{ required: true, message: formatMessage({ id: 'session.passwordRequired' }) }]}
            fieldProps={{
              'aria-label': formatMessage({ id: 'session.password' }),
              prefix: <LockOutlined aria-hidden="true" />,
              variant: 'filled',
              autoComplete: 'current-password',
              maxLength: 1024
            }}
          />
        </LoginForm>
      </main>
      <Footer />
    </div>
  )
}

export default Login
