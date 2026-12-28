/** Finds a readable message in the several error shapes Open WebUI and model providers return. */
export function errorMessage(body: unknown, fallback: string): string {
  if (typeof body === 'string') {
    const text = body.trim()
    return text && !text.startsWith('<') ? text.slice(0, 600) : fallback
  }
  if (Array.isArray(body)) return body.length ? errorMessage(body[0], fallback) : fallback
  if (body && typeof body === 'object') {
    const o = body as Record<string, unknown>
    for (const key of ['detail', 'error', 'message', 'msg', 'content']) {
      if (o[key]) return errorMessage(o[key], fallback)
    }
  }
  return fallback
}
