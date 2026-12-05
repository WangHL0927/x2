import { theme } from 'antd'
import { BarChart, type BarSeriesOption, LineChart, type LineSeriesOption } from 'echarts/charts'
import {
  GridComponent,
  type GridComponentOption,
  LegendComponent,
  type LegendComponentOption,
  TooltipComponent,
  type TooltipComponentOption
} from 'echarts/components'
import { type ComposeOption, type ECharts, graphic, init, use } from 'echarts/core'
import { CanvasRenderer } from 'echarts/renderers'
import { useEffect, useRef, useState } from 'react'
import { timelineLegend } from '@/components/ChartTimeLine/chart-config'
import { useTheme } from '@/theme'
import { chartTheme } from './theme'
import './style.css'

use([BarChart, LineChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer])

export type ChartOption = ComposeOption<
  | BarSeriesOption
  | LineSeriesOption
  | GridComponentOption
  | LegendComponentOption
  | TooltipComponentOption
>

const EChart: React.FC<{ option: ChartOption }> = ({ option }) => {
  const element = useRef<HTMLDivElement>(null)
  const chart = useRef<ECharts>(null)
  const [width, setWidth] = useState(0)
  const { token } = theme.useToken()
  const { mode } = useTheme()
  const initialTheme = useRef(chartTheme(mode))
  const activeTheme = useRef(initialTheme.current)

  useEffect(() => {
    if (!element.current) return
    const instance = init(element.current, initialTheme.current, { locale: 'ZH' })
    chart.current = instance
    activeTheme.current = initialTheme.current
    const observer = new ResizeObserver(() => {
      instance.resize()
      setWidth(instance.getWidth())
    })
    observer.observe(element.current)
    return () => {
      observer.disconnect()
      instance.dispose()
      chart.current = null
    }
  }, [])

  useEffect(() => {
    const instance = chart.current
    if (!instance) return
    const { grid, series } = option
    if (option.legend && grid && !Array.isArray(grid) && Array.isArray(series)) {
      const { top, padding, itemWidth, itemHeight, itemGap } = timelineLegend
      const available = (width || instance.getWidth()) - 2 * padding
      const font = `${token.fontSize}px ${token.fontFamily}`
      let used = 0
      let height = 0
      let rowHeight = 0
      const names = new Set(series.map(({ name }) => String(name)))
      for (const name of names) {
        const label = new graphic.Text({ style: { text: name, font } }).getBoundingRect()
        // ECharts' plain legend places its text 5 px after the marker.
        const item = itemWidth + 5 + label.width
        if (used && used + itemGap + item > available) {
          height += rowHeight + itemGap
          used = 0
          rowHeight = 0
        }
        used += (used ? itemGap : 0) + item
        rowHeight = Math.max(rowHeight, itemHeight, label.height)
      }
      const legendBottom = top + 2 * padding + height + rowHeight
      instance.setOption(
        { ...option, grid: { ...grid, top: Math.max(Number(grid.top), legendBottom + itemGap) } },
        { replaceMerge: ['series'] }
      )
    } else {
      instance.setOption(option, { replaceMerge: ['series'] })
    }
  }, [option, token.fontFamily, token.fontSize, width])

  useEffect(() => {
    const next = chartTheme(mode)
    if (next === activeTheme.current) return
    chart.current?.setTheme(next)
    activeTheme.current = next
  }, [mode])

  return <div ref={element} className="app-echart" />
}

export default EChart
