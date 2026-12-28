const clock: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', hour12: true }
const written = (date: Date, options: Intl.DateTimeFormatOptions): string =>
  // Some versions put a narrow space before AM and PM.
  date.toLocaleString('en-US', options).replace(/\u202f/g, ' ')

/** When a message was sent, in local time. Null if that was never saved. Some imported chats count in milliseconds. */
export function sentAt(timestamp: unknown): Date | null {
  if (typeof timestamp !== 'number' || !(timestamp > 0)) return null
  const date = new Date(timestamp > 1e11 ? timestamp : timestamp * 1000)
  return Number.isNaN(date.getTime()) ? null : date
}

/** "3:42 PM", "Yesterday 3:42 PM", "Dec 24, 3:42 PM" or, from another year, "Dec 24, 2025, 3:42 PM". */
export function shortTime(date: Date, now = new Date()): string {
  const time = written(date, clock)
  if (date.toDateString() === now.toDateString()) return time
  // Counted in calendar days, as days aren't always 24 hours long.
  if (date.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) return `Yesterday ${time}`
  return written(date, { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }), ...clock })
}

/** "Thursday, December 24, 2026 at 3:42 PM" */
export const fullTime = (date: Date): string => written(date, { dateStyle: 'full', timeStyle: 'short', hour12: true })
