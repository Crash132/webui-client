/** What goes before and after a file to send it the way a form on a web page does, and the content type of all that. */
export function formAround(name: string, type: string): { type: string; before: string; after: string } {
  const boundary = `----webui-client-${crypto.randomUUID()}`
  const safeName = name.replace(/[\r\n]/g, ' ').replace(/"/g, '%22')
  return {
    type: `multipart/form-data; boundary=${boundary}`,
    before: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\n` +
      `Content-Type: ${/^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : 'application/octet-stream'}\r\n\r\n`,
    after: `\r\n--${boundary}--\r\n`
  }
}
