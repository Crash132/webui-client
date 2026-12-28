export const isMac = navigator.userAgent.includes('Mac OS')

/** What the system calls itself, for texts such as "Match Windows". */
export const systemName = isMac ? 'macOS' : 'Windows'

/** A keyboard shortcut the way this system writes it: "Ctrl+N" or "⌘N". */
export const shortcut = (key: string): string => isMac ? `⌘${key}` : `Ctrl+${key}`

/** Whether the key that shortcuts use here is down. On a Mac, Ctrl with a letter moves the cursor. */
export const hasShortcutKey = (e: KeyboardEvent): boolean => isMac ? e.metaKey : e.ctrlKey || e.metaKey
