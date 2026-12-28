/** Incremental server-sent events parser: feed it text, get back the complete data payloads. */
export class SseParser {
  private buffer = ''
  private data: string[] = []

  push(text: string): string[] {
    this.buffer += text
    const out: string[] = []
    for (;;) {
      const match = /\r\n|\n|\r/.exec(this.buffer)
      if (!match) break
      // A lone CR at the very end may be half of a CRLF.
      if (match[0] === '\r' && match.index === this.buffer.length - 1) break
      this.line(this.buffer.slice(0, match.index), out)
      this.buffer = this.buffer.slice(match.index + match[0].length)
    }
    return out
  }

  /** Whatever is left when the connection closes without a final blank line. */
  end(): string[] {
    const out: string[] = []
    if (this.buffer) this.line(this.buffer.replace(/\r$/, ''), out)
    this.line('', out)
    this.buffer = ''
    return out
  }

  private line(line: string, out: string[]): void {
    if (line === '') {
      if (this.data.length) out.push(this.data.join('\n'))
      this.data = []
    } else if (line.startsWith('data:')) {
      this.data.push(line.slice(line[5] === ' ' ? 6 : 5))
    }
  }
}
