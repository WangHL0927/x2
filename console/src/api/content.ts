import type { Content } from './types'

export function contentFields({ kind, title }: Partial<Content>) {
  return { kind, title }
}
