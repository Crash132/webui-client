import { hasFolders, type Folder } from './folders.ts'
import { runsReplies } from './native.ts'
import type { ServerConfig, User } from './types.ts'

/**
 * Code: chats with a coding agent, such as OpenCode, that runs on one of the server's machines. They are kept in a
 * folder on the server, which is how every computer has the same ones.
 */

export const CODE_FOLDER = 'Code'
/** Where a new chat works, unless the folder has another place. */
export const WORKSPACE = '/home/user/workspace'
/** What a new chat uses: the name of the agent, then that of its model. */
export const CODE_MODEL = 'opencode/omlx/NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp'

/** An entry of GET /api/v1/machines/. */
export interface Machine { id: string; name: string }

/** Where a chat's agent works. The machine is empty as long as it isn't settled. */
export interface Place { machine: string; directory: string }

export const NOWHERE: Place = { machine: '', directory: WORKSPACE }

export const FOLDERS_OFF = 'Code keeps its chats in a folder, and folders are off on this server or for your account.'

/** Why there is no Code here, if so. */
export function whyNoCode(config: ServerConfig | undefined, user: User | null | undefined): string | null {
  if (!runsReplies(config?.version)) return 'Code needs Open WebUI 0.14.3 or newer.'
  return hasFolders(config, user) ? null : FOLDERS_OFF
}

/** The server doesn't let two folders side by side differ only in case. */
export const isCodeName = (name: string): boolean => name.trim().toLowerCase() === CODE_FOLDER.toLowerCase()

/**
 * Takes the folder for Code, and any inside it, out of the others. One that someone else shared doesn't count.
 * `inside` has the IDs of all of these, the folder's own first.
 */
export function splitFolders(all: Folder[], user: Pick<User, 'id'> | null | undefined): { code: Folder | null; inside: string[]; others: Folder[] } {
  // Nobody tells an API key whose it is.
  const mine = (folder: Folder): boolean => (user?.id ? folder.user_id === user.id : folder.write_access)
  const code = all.find((folder) => !folder.parent_id && isCodeName(folder.name) && mine(folder)) ?? null
  const inside = new Set(code ? [code.id] : [])
  for (const id of inside) for (const folder of all) if (folder.parent_id === id) inside.add(folder.id)
  return { code, inside: [...inside], others: all.filter((folder) => !inside.has(folder.id)) }
}

/** Where a new chat goes, or null if that takes a choice, or there is no machine at all. */
export function placeFor(machines: Machine[], folder: Folder | null): Place | null {
  // Chosen here before, on any computer, or on the web page. The server holds new chats to it.
  if (folder?.machine) {
    return machines.some(({ id }) => id === folder.machine) ? { machine: folder.machine, directory: folder.directory || WORKSPACE } : null
  }
  return machines.length === 1 ? { ...NOWHERE, machine: machines[0]!.id } : null
}

/** The server's own models come in the same list, and are never for Code. */
export const isAgent = (model: any): boolean => model?.owned_by === 'machine' && String(model.id).startsWith('agent:')

export const agentsPath = ({ machine, directory }: Place): string =>
  `/api/models?machine_id=${encodeURIComponent(machine)}&cwd=${encodeURIComponent(directory)}`

/** Takes a saved chat's agent to a folder. For a new chat the server does that itself. */
export const directoryPath = (machine: string, chatId: string): string =>
  `/api/v1/machines/${encodeURIComponent(machine)}/chats/${encodeURIComponent(chatId)}/files/cwd`
