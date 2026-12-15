import {
  CheckOutlined,
  ClockCircleOutlined,
  DoubleLeftOutlined,
  DoubleRightOutlined,
  DownOutlined,
  ReloadOutlined,
  ZoomOutOutlined
} from '@ant-design/icons'
import { useIntl } from '@umijs/max'
import { Button, DatePicker, Dropdown, Flex, Input, Menu, Space, Tooltip, Typography } from 'antd'
import dayjs from 'dayjs'
import { useId, useRef, useState } from 'react'
import {
  ABSOLUTE_TIME_FORMAT,
  buildDateTimeRangeSelection,
  type DateTimeRangeSelection,
  formatTimeRange,
  isQuickRange,
  MAX_RANGE_SPAN,
  parseAbsoluteTime,
  QUICK_RANGES,
  type QuickRange,
  rangeSpan,
  type TimeRange
} from '@/utils/datetime-range'
import { browserTimezone } from '@/utils/timezone'
import './style.css'

type Props = {
  value: DateTimeRangeSelection
  onChange: (value: DateTimeRangeSelection) => void
  /** Hide the refresh button where the page has its own search button. */
  showRefresh?: boolean
}

const DatetimeRangeSelector: React.FC<Props> = ({ value, onChange, showRefresh = true }) => {
  const { formatMessage } = useIntl()
  const id = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<Partial<Record<keyof TimeRange, string>>>({})
  const presets = Object.fromEntries(
    QUICK_RANGES.map((key) => [key, formatMessage({ id: `datetime.quick.${key}` })])
  ) as Record<QuickRange, string>
  const displayed = {
    from: formatTimeRange(value.range.from),
    to: formatTimeRange(value.range.to)
  }
  const displayText = value.preset ? presets[value.preset] : `${displayed.from} – ${displayed.to}`
  const parseDraft = (field: keyof TimeRange) =>
    draft[field] === undefined ? value.range[field] : parseAbsoluteTime(draft[field])
  const dates = { from: parseDraft('from'), to: parseDraft('to') }
  const span = dates.from && dates.to ? dates.to.getTime() - dates.from.getTime() : null
  const rangeError =
    span === null
      ? undefined
      : span <= 0
        ? formatMessage({ id: 'datetime.invalidOrder' })
        : span > MAX_RANGE_SPAN
          ? formatMessage({ id: 'datetime.tooLong' })
          : undefined
  const apply = () => {
    if (!dates.from || !dates.to || rangeError) return
    onChange({ range: { from: dates.from, to: dates.to }, preset: null })
    setOpen(false)
  }

  const start = value.range.from.getTime()
  const end = value.range.to.getTime()
  const width = rangeSpan(value.range)
  const setAbsoluteRange = (from: number, to: number) =>
    onChange({ range: { from: new Date(from), to: new Date(to) }, preset: null })
  const backward = formatMessage({ id: 'datetime.backward' })
  const forward = formatMessage({ id: 'datetime.forward' })
  const zoomOut = formatMessage({ id: 'datetime.zoomOut' })
  const refresh = formatMessage({ id: 'datetime.refresh' })

  const panel = (
    <div className="app-range-panel" ref={panelRef}>
      <div className="app-range-panel-body">
        <Flex vertical gap="small">
          {(
            [
              ['from', formatMessage({ id: 'datetime.from' })],
              ['to', formatMessage({ id: 'datetime.to' })]
            ] as const
          ).map(([field, label]) => {
            const fieldId = `${id}-${field}`
            const date = dates[field]
            const error = !date
              ? formatMessage({ id: 'datetime.invalidTime' })
              : field === 'to'
                ? rangeError
                : undefined
            return (
              <Flex key={field} vertical gap="small">
                <label htmlFor={fieldId}>{label}</label>
                <Space.Compact block>
                  <Input
                    id={fieldId}
                    value={draft[field] ?? displayed[field]}
                    status={error ? 'error' : undefined}
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? `${fieldId}-error` : undefined}
                    onChange={(event) =>
                      setDraft((prev) => ({ ...prev, [field]: event.target.value }))
                    }
                    onPressEnter={apply}
                  />
                  <DatePicker
                    className="app-range-calendar"
                    classNames={{ input: 'app-range-calendar-input' }}
                    aria-label={formatMessage({ id: 'datetime.calendar' }, { field: label })}
                    showTime
                    allowClear={false}
                    inputReadOnly
                    format={ABSOLUTE_TIME_FORMAT}
                    value={date ? dayjs(date) : null}
                    onChange={(selected) => {
                      if (selected)
                        setDraft((prev) => ({
                          ...prev,
                          [field]: selected.format(ABSOLUTE_TIME_FORMAT)
                        }))
                    }}
                    getPopupContainer={(node) =>
                      panelRef.current ?? node.parentElement ?? document.body
                    }
                  />
                </Space.Compact>
                {error && (
                  <Typography.Text type="danger" id={`${fieldId}-error`} role="alert">
                    {error}
                  </Typography.Text>
                )}
              </Flex>
            )
          })}
          <Button type="primary" disabled={span === null || Boolean(rangeError)} onClick={apply}>
            {formatMessage({ id: 'datetime.apply' })}
          </Button>
        </Flex>
        <Menu
          classNames={{ root: 'app-range-menu', item: 'app-range-menu-item' }}
          aria-label={formatMessage({ id: 'datetime.presets' })}
          selectedKeys={value.preset ? [value.preset] : []}
          items={Object.entries(presets).map(([key, label]) => ({
            key,
            label,
            extra: key === value.preset ? <CheckOutlined aria-hidden="true" /> : undefined
          }))}
          onClick={({ key }) => {
            if (!isQuickRange(key)) return
            onChange(buildDateTimeRangeSelection(key))
            setOpen(false)
          }}
        />
      </div>
      <Typography.Text type="secondary">
        {formatMessage({ id: 'datetime.timezone' }, { zone: browserTimezone() })}
      </Typography.Text>
    </div>
  )

  return (
    <Flex align="center" gap="small" className="app-range-toolbar">
      <Space.Compact className="app-range-group">
        <Tooltip title={backward}>
          <Button
            icon={<DoubleLeftOutlined />}
            aria-label={backward}
            onClick={() => setAbsoluteRange(start - width, start)}
          />
        </Tooltip>
        <Dropdown
          open={open}
          onOpenChange={(next) => {
            if (next) setDraft({})
            setOpen(next)
          }}
          trigger={['click']}
          placement="bottomRight"
          align={{ overflow: { adjustX: true, adjustY: true, shiftX: true } }}
          popupRender={() => panel}
        >
          <Button
            className="app-range-button"
            icon={<ClockCircleOutlined />}
            classNames={{ icon: 'app-range-clock' }}
            title={displayText}
            aria-label={displayText}
            aria-expanded={open}
          >
            <span className="app-range-label">{displayText}</span>
            <DownOutlined aria-hidden="true" />
          </Button>
        </Dropdown>
        <Tooltip title={forward}>
          <Button
            icon={<DoubleRightOutlined />}
            aria-label={forward}
            onClick={() => {
              const to = Math.min(end + width, Date.now())
              setAbsoluteRange(to - width, to)
            }}
          />
        </Tooltip>
        <Tooltip title={zoomOut}>
          <Button
            icon={<ZoomOutOutlined />}
            aria-label={zoomOut}
            disabled={width >= MAX_RANGE_SPAN}
            onClick={() => {
              const span = Math.min(2 * width, MAX_RANGE_SPAN)
              const to = Math.min(end + Math.ceil((span - width) / 2), Date.now())
              setAbsoluteRange(to - span, to)
            }}
          />
        </Tooltip>
      </Space.Compact>
      {showRefresh && (
        <Tooltip title={refresh}>
          <Button
            icon={<ReloadOutlined />}
            aria-label={refresh}
            onClick={() =>
              onChange(value.preset ? buildDateTimeRangeSelection(value.preset) : value)
            }
          />
        </Tooltip>
      )}
    </Flex>
  )
}

export default DatetimeRangeSelector
