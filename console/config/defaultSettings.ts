import type { ProLayoutProps } from '@ant-design/pro-components'

const settings = {
  navTheme: 'light',
  colorPrimary: '#1677ff',
  layout: 'mix',
  contentWidth: 'Fluid',
  fixedHeader: false,
  fixSiderbar: true,
  colorWeak: false,
  title: 'X2',
  logo: '/logo.png',
  iconfontUrl: '',
  token: { bgLayout: 'var(--app-layout-background)' }
} satisfies Partial<ProLayoutProps>

export default settings
