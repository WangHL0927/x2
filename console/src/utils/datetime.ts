import dayjs from 'dayjs'
import 'dayjs/locale/zh-cn'
import relativeTime from 'dayjs/plugin/relativeTime'

dayjs.extend(relativeTime)

export const formatDateTime = (value: string | Date) => dayjs(value).format('YYYY-MM-DD HH:mm:ss')
export const formatDay = (value: string | Date) => dayjs(value).format('YYYY-MM-DD')
export const formatRelativeTime = (value: string, locale: string) =>
  dayjs(value)
    .locale(locale === 'en-US' ? 'en' : 'zh-cn')
    .fromNow()
