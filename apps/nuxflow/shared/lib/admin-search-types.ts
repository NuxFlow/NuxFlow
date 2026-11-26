// Shared types for Admin global search / command palette (GET /api/v1/admin/search).

export type AdminSearchGroup =
  | 'content'
  | 'media'
  | 'forms'
  | 'taxonomies'
  | 'menus'
  | 'users'
  | 'sites'

export interface AdminSearchItem {
  id: string
  group: AdminSearchGroup
  title: string
  subtitle?: string | null
  badge?: string | null
  to: string
  icon: string
}

export interface AdminSearchResponse {
  query: string
  items: AdminSearchItem[]
}
