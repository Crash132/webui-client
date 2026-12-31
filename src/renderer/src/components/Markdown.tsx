import type { Token } from 'marked'
import { memo, useMemo } from 'react'
import { lex, renderToken } from '../lib/markdown'

const Block = memo(({ token, sources }: { token: Token; sources: number }) => {
  const html = useMemo(() => renderToken(token), [token.raw, token.type, sources])
  return <div className="block" dangerouslySetInnerHTML={{ __html: html }} />
}, (a, b) => a.token.raw === b.token.raw && a.token.type === b.token.type && a.sources === b.sources)

export function Markdown({ text, sources = 0, onCite }: { text: string; sources?: number; onCite?: (number: number) => void }) {
  const tokens = useMemo(() => lex(text, sources), [text, sources])
  return (
    <div className="markdown" onClick={(e) => {
      const target = e.target as HTMLElement
      const link = target.closest('a')
      if (link) { e.preventDefault(); window.app.openExternal(link.href) }
      const cite = target.closest<HTMLElement>('[data-cite]')
      if (cite) onCite?.(Number(cite.dataset.cite))
      const copy = target.closest<HTMLElement>('[data-copy]')
      if (copy) {
        void navigator.clipboard.writeText(copy.closest('.code')!.querySelector('code')!.textContent ?? '')
        copy.textContent = 'Copied'
        setTimeout(() => { copy.textContent = 'Copy' }, 1500)
      }
    }}>
      {tokens.map((token, i) => <Block key={i} token={token} sources={sources} />)}
    </div>
  )
}
