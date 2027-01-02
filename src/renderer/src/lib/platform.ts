/** The app for the iPhone, in ios/, has this same interface. Its browser says "like Mac OS X", so a Mac goes by another word. */
export const isPhone = navigator.userAgent.includes('iPhone')
export const isMac = navigator.userAgent.includes('Macintosh')
const isApple = isMac || isPhone

/** What the system calls itself, for texts such as "Match Windows". */
export const systemName = isPhone ? 'iOS' : isMac ? 'macOS' : 'Windows'

/** For texts such as "It is on this computer." */
export const thisDevice = isPhone ? 'this iPhone' : 'this computer'

/** A keyboard shortcut the way this system writes it: "Ctrl+N" or "⌘N". */
export const shortcut = (key: string): string => isApple ? `⌘${key}` : `Ctrl+${key}`

/** Whether the key that shortcuts use here is down. On a Mac, Ctrl with a letter moves the cursor. */
export const hasShortcutKey = (e: KeyboardEvent): boolean => isApple ? e.metaKey : e.ctrlKey || e.metaKey

/** Puts the cursor in a text box, unless nobody asked for that: on a phone the keyboard would cover half of everything. */
export const offerCursor = (box: HTMLElement | null | undefined): void => { if (!isPhone) box?.focus() }
