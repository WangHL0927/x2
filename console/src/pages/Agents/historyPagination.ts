const defaultPageSize = 20
export const pageSizeOptions = [10, defaultPageSize, 50, 100]

export function readHistoryPagination(params: URLSearchParams) {
  const page = params.get('page') ?? ''
  const rows = pageSizeOptions.find((size) => String(size) === params.get('rows'))
  return {
    page: /^[1-9]\d*$/.test(page) && Number(page) <= 1_000_000 ? Number(page) : 1,
    rows: rows ?? defaultPageSize
  }
}

export function historyPaginationParams(page: number, rows: number) {
  const params = new URLSearchParams()
  if (page !== 1) params.set('page', String(page))
  if (rows !== defaultPageSize) params.set('rows', String(rows))
  if (!params.size) params.set('tab', 'history')
  return params
}
