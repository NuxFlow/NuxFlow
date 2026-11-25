import type { MediaFolder } from '#shared/lib/media-types'

export interface FolderRow {
  folder: MediaFolder
  /** 0 at the top, 1 inside a top folder, … */
  depth: number
  /** "Clients / Smith wedding": the folder's place, for dropdowns. */
  path: string
}

/**
 * The library's folders in tree order (each folder followed by the ones inside it, by
 * name). A folder whose parent is missing is shown at the top, and a loop (which the
 * server refuses) can't make this run forever.
 */
export function folderTree(folders: MediaFolder[]): FolderRow[] {
  const ids = new Set(folders.map(f => f.id))
  const children = new Map<string | null, MediaFolder[]>()
  for (const f of folders) {
    const parent = f.parentId && ids.has(f.parentId) ? f.parentId : null
    children.set(parent, [...(children.get(parent) ?? []), f])
  }
  for (const list of children.values()) list.sort((a, b) => a.name.localeCompare(b.name))
  const out: FolderRow[] = []
  const seen = new Set<string>()
  const walk = (parent: string | null, depth: number, prefix: string) => {
    for (const f of children.get(parent) ?? []) {
      if (seen.has(f.id)) continue
      seen.add(f.id)
      const path = prefix ? `${prefix} / ${f.name}` : f.name
      out.push({ folder: f, depth, path })
      walk(f.id, depth + 1, path)
    }
  }
  walk(null, 0, '')
  return out
}

/** The ids of a folder and every folder inside it (it can't be moved into any of them). */
export function folderAndInside(folders: MediaFolder[], id: string): Set<string> {
  const out = new Set([id])
  let grew = true
  while (grew) {
    grew = false
    for (const f of folders) {
      if (f.parentId && out.has(f.parentId) && !out.has(f.id)) {
        out.add(f.id)
        grew = true
      }
    }
  }
  return out
}
