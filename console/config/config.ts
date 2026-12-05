import { defineConfig } from '@umijs/max'
import defaultSettings from './defaultSettings'
import proxy from './proxy'
import routes from './routes'

export default defineConfig({
  hash: true,
  routes,
  proxy,
  metas: [{ name: 'viewport', content: 'width=device-width, initial-scale=1' }],
  favicons: ['/favicon.png'],
  links: [{ rel: 'apple-touch-icon', href: '/apple-touch-icon.png' }],
  fastRefresh: true,
  layout: {
    ...defaultSettings,
    locale: true
  },
  locale: {
    default: 'zh-CN',
    baseNavigator: false,
    antd: true
  },
  antd: {},
  utoopack: {}
})
