import dayjs from 'dayjs'

export const formatDateTime = (value: string | Date) => dayjs(value).format('YYYY-MM-DD HH:mm:ss')
export const formatDay = (value: string | Date) => dayjs(value).format('YYYY-MM-DD')
