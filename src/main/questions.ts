/**
 * The server waits for one answer to some live events, but there can be two windows that hear them. Only the one with
 * the reply knows what to do. This keeps track of who has yet to say something, so that the server hears from the
 * app only once that window has answered, or none of them wants to.
 */
export class Questions<Window> {
  private open = new Map<number, Set<Window>>()
  private nobody: (ack: number) => void

  /** `nobody` is called for a question that isn't for any window. */
  constructor(nobody: (ack: number) => void) { this.nobody = nobody }

  ask(ack: number, windows: Window[]): void {
    this.open.set(ack, new Set(windows))
    this.check(ack)
  }

  /** Returns whether the question was still open. */
  answer(ack: number): boolean {
    return this.open.delete(ack)
  }

  decline(ack: number, window: Window): void {
    this.open.get(ack)?.delete(window)
    this.check(ack)
  }

  /** A window that is gone won't answer any more. */
  gone(window: Window): void {
    for (const ack of [...this.open.keys()]) this.decline(ack, window)
  }

  private check(ack: number): void {
    if (this.open.get(ack)?.size === 0) {
      this.open.delete(ack)
      this.nobody(ack)
    }
  }
}
