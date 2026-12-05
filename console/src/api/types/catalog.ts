export type Space = {
  id: string
  space: string
  access: 'read' | 'write'
  page_count: number
}
export type Project = { id: string; name: string }
