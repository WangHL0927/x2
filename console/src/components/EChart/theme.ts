import { type GlobalToken, theme } from 'antd'
import { registerTheme } from 'echarts/core'
import type { ThemeMode } from '@/theme'
import defaultSettings from '../../../config/defaultSettings'

const names = { light: 'x2-light', dark: 'x2-dark' }

function designTokens(mode: ThemeMode) {
  return theme.getDesignToken({
    token: { colorPrimary: defaultSettings.colorPrimary },
    algorithm: mode === 'dark' ? theme.darkAlgorithm : theme.defaultAlgorithm
  })
}

export const chartTokens = { light: designTokens('light'), dark: designTokens('dark') }

export function chartPalette(token: GlobalToken) {
  return [
    token.colorPrimary,
    token.cyan6,
    token.purple6,
    token.gold6,
    token.green6,
    token.magenta6,
    token.volcano6,
    token.geekblue6,
    token.lime6
  ]
}

function registerChartTheme(mode: ThemeMode) {
  const token = chartTokens[mode]
  const axis = {
    axisLabel: { color: token.colorTextSecondary },
    axisLine: { lineStyle: { color: token.colorBorder } },
    axisTick: { lineStyle: { color: token.colorBorder } },
    splitLine: { lineStyle: { color: token.colorSplit } }
  }
  registerTheme(names[mode], {
    darkMode: mode === 'dark',
    color: chartPalette(token),
    textStyle: { color: token.colorText, fontFamily: token.fontFamily, fontSize: token.fontSize },
    legend: {
      textStyle: { color: token.colorTextSecondary },
      inactiveColor: token.colorTextDisabled
    },
    tooltip: {
      backgroundColor: token.colorBgElevated,
      borderColor: token.colorBorderSecondary,
      textStyle: { color: token.colorText, fontSize: token.fontSize }
    },
    timeAxis: axis,
    valueAxis: axis
  })
}

registerChartTheme('light')
registerChartTheme('dark')

export const chartTheme = (mode: ThemeMode) => names[mode]
