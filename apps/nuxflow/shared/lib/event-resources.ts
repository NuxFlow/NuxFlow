/**
 * Teachers and rooms a class can have (`event_resources`). Shapes the server sends and the
 * admin reads. Import-free.
 */

export type EventResourceKind = 'teacher' | 'room'

export interface EventResource {
  id: string
  kind: EventResourceKind
  name: string
  description: string | null
  imageUrl: string | null
  /** A room's places: a class held there never offers more. Null: no limit. */
  capacity: number | null
  sortOrder: number
  /** Hidden ones stay on the classes that have them but can't be picked for another. */
  isActive: boolean
  /** Events that have it. */
  usedBy: number
}

/** A teacher or room as a visitor sees it on an event. */
export interface PublicEventResource {
  id: string
  name: string
  description: string | null
  imageUrl: string | null
}

export const EVENT_RESOURCE_LIMITS = { name: 120, description: 2000, perSite: 500 } as const
