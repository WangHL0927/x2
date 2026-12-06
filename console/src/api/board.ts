import { post } from './client'
import type { BoardCard, BoardSet, EndedBoardCard, List } from './types'

export async function activeCards(space?: string, signal?: AbortSignal) {
  const items: BoardCard[] = []
  const rows = 1000
  for (let page = 1; ; page++) {
    const { result } = await post<List<BoardCard>>('/board/list', { space, page, rows }, signal)
    items.push(...result.items)
    if (items.length >= result.total || !result.items.length) return items
  }
}

export function endedCards(
  space: string | undefined,
  page: number,
  rows: number,
  signal?: AbortSignal
) {
  return post<List<EndedBoardCard>>(
    '/board/list',
    { space, page, rows, status: 'ended' },
    signal
  ).then(({ result }) => result)
}

export const saveCard = (body: BoardSet) => post<BoardCard>('/board/set', body)
export const removeCard = ({ space, key }: Pick<BoardCard, 'space' | 'key'>) =>
  post<BoardCard>('/board/delete', { space, key })
