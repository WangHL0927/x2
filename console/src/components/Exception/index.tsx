import { history, useIntl } from '@umijs/max'
import { Button, Result } from 'antd'
import { Component } from 'react'

type Status = '403' | '404' | '500'

type Props = { status: Status; retry?: () => void }

const Exception: React.FC<Props> = ({ status, retry }) => {
  const { formatMessage } = useIntl()
  const text = {
    '403': {
      title: formatMessage({ id: 'exception.403.title' }),
      description: formatMessage({ id: 'exception.403.description' })
    },
    '404': {
      title: formatMessage({ id: 'exception.404.title' }),
      description: formatMessage({ id: 'exception.404.description' })
    },
    '500': {
      title: formatMessage({ id: 'exception.500.title' }),
      description: formatMessage({ id: 'exception.500.description' })
    }
  }[status]
  return (
    <Result
      status={status}
      title={text.title}
      subTitle={text.description}
      extra={[
        status === '500' && retry && (
          <Button key="retry" onClick={retry}>
            {formatMessage({ id: 'common.retry' })}
          </Button>
        ),
        <Button key="home" type="primary" onClick={() => history.push('/')}>
          {formatMessage({ id: 'exception.home' })}
        </Button>
      ]}
    />
  )
}

/** Keeps a rendering error inside the content area and clears it once the user navigates away. */
export class ErrorBoundary extends Component<React.PropsWithChildren, { failed: boolean }> {
  state = { failed: false }
  private unlisten?: () => void
  private pathname = history.location.pathname

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidMount() {
    this.unlisten = history.listen(({ location }) => {
      if (location.pathname === this.pathname) return
      this.pathname = location.pathname
      if (this.state.failed) this.setState({ failed: false })
    })
  }

  componentWillUnmount() {
    this.unlisten?.()
  }

  render() {
    if (!this.state.failed) return this.props.children
    return <Exception status="500" retry={() => window.location.reload()} />
  }
}

export default Exception
