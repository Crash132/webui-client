import { runsReplies } from './native.ts'
import type { ServerConfig, User } from './types.ts'

/** Open WebUI's folders, which this app calls sections. The server keeps them, so the web page has the same ones. */
export interface Folder {
  id: string
  name: string
  user_id: string
  parent_id: string | null
  is_expanded: boolean
  /** Whether the user may rename it and put chats in it. Always so for their own. */
  write_access: boolean
  /** The machine that its chats run on, and where on it, if that was set. */
  machine?: string | null
  directory?: string | null
}

/** A folder with the ones inside it, which only the web page can make. */
export interface Section extends Folder { sections: Section[] }

/**
 * Whether to ask the server for folders. It has the last word: it refuses them if they're off or not allowed.
 * Older servers are left out because some of them delete a folder's chats along with it, even when told not to.
 */
export function hasFolders(config: Pick<ServerConfig, 'version' | 'features'> | undefined, user: Pick<User, 'role' | 'permissions'> | null | undefined): boolean {
  return !!config && !!user && runsReplies(config.version) && !!config.features.enable_folders &&
    (user.role === 'admin' || user.permissions?.features?.folders !== false)
}

/** Sorted by name, like the web page. A folder whose parent isn't there, as when only it was shared, goes to the top. */
export function sectionsOf(folders: Folder[]): Section[] {
  const all = new Map(folders.map((folder) => [folder.id, { ...folder, sections: [] as Section[] }]))
  const loops = (folder: Folder): boolean => {
    const seen = new Set<string>()
    for (let at: Folder | undefined = folder; at; at = all.get(at.parent_id ?? '')) {
      if (seen.has(at.id)) return true
      seen.add(at.id)
    }
    return false
  }
  const top: Section[] = []
  for (const section of all.values()) (loops(section) ? top : all.get(section.parent_id ?? '')?.sections ?? top).push(section)
  const sort = (sections: Section[]): Section[] => {
    for (const section of sections) sort(section.sections)
    return sections.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
  }
  return sort(top)
}

/** Every section with how deep it is, top to bottom. `into` decides whether to go on to the ones inside. */
export function flatten(sections: Section[], into: (section: Section) => boolean = () => true, depth = 0): { section: Section; depth: number }[] {
  return sections.flatMap((section) => [{ section, depth }, ...(into(section) ? flatten(section.sections, into, depth + 1) : [])])
}

export const mayDelete = (folder: Folder, user: Pick<User, 'id' | 'role'> | null | undefined): boolean =>
  user?.role === 'admin' || folder.user_id === user?.id

export const folderPath = (id: string, rest = ''): string => `/api/v1/folders/${encodeURIComponent(id)}${rest}`

/** Without `delete_contents=false` the server deletes the chats in the folder too, for good. */
export const deleteFolderPath = (id: string): string => folderPath(id, '?delete_contents=false')
