import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import katex from 'katex'
import { Marked, type Token, type Tokens, type TokensList } from 'marked'

const escape = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const math = (text: string, displayMode: boolean): string =>
  katex.renderToString(text, { displayMode, throwOnError: false, output: 'html', trust: false })

/** How many sources the message being rendered has; [n] beyond that is ordinary text. */
let sourceCount = 0

const marked = new Marked({
  gfm: true,
  breaks: true,
  extensions: [
    {
      name: 'blockMath',
      level: 'block',
      start: (src) => src.search(/\$\$|\\\[/),
      tokenizer(src) {
        const match = /^ {0,3}(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])[ \t]*(?:\n|$)/.exec(src)
        return match ? { type: 'blockMath', raw: match[0], text: (match[1] ?? match[2])!.trim() } : undefined
      },
      renderer: (token) => `<div class="math">${math(token.text, true)}</div>`
    },
    {
      name: 'inlineMath',
      level: 'inline',
      start: (src) => src.search(/\$|\\\(|\\\[/),
      tokenizer(src) {
        // "$5 and $6" is money: the closing $ must hug the formula and not run into a digit.
        const match = /^\$\$([^\n]+?)\$\$|^\$(?![\s$])((?:\\.|[^\\\n$])*?[^\s\\$])\$(?!\d)|^\\\(([\s\S]+?)\\\)|^\\\[([\s\S]+?)\\\]/.exec(src)
        const text = match && (match[1] ?? match[2] ?? match[3] ?? match[4])
        return text ? { type: 'inlineMath', raw: match[0], text } : undefined
      },
      renderer: (token) => math(token.text, false)
    },
    {
      name: 'citation',
      level: 'inline',
      start: (src) => src.indexOf('['),
      tokenizer(src) {
        const match = /^\[(\d{1,3})(?:#\d+)?\](?![(\[:]\D)/.exec(src)
        const number = Number(match?.[1])
        return match && number >= 1 && number <= sourceCount ? { type: 'citation', raw: match[0], number } : undefined
      },
      renderer: (token) => `<button type="button" class="cite" data-cite="${token.number}" title="Show source ${token.number}">${token.number}</button>`
    }
  ],
  renderer: {
    code({ text, lang }: Tokens.Code) {
      const language = lang?.trim().split(/\s+/)[0] ?? ''
      // Colouring a huge block on every new token would stall the window.
      const body = language && hljs.getLanguage(language) && text.length < 60_000
        ? hljs.highlight(text, { language, ignoreIllegals: true }).value
        : escape(text)
      return `<div class="code"><div class="code-bar"><span>${escape(language || 'text')}</span>` +
        `<button type="button" data-copy>Copy</button></div><pre><code>${body}</code></pre></div>`
    },
    // Models write tags as text far more often than as markup, so only harmless formatting gets through.
    html({ text }: Tokens.HTML | Tokens.Tag) {
      return /^<\/?(br|sub|sup|kbd|b|i|u|em|strong|mark|small)\s*\/?>$/i.test(text.trim()) ? text : escape(text)
    },
    // A picture address written by a model can carry conversation text out to a stranger's server.
    image({ href, text }: Tokens.Image) {
      return href.startsWith('data:image/')
        ? `<img src="${escape(href)}" alt="${escape(text)}">`
        : `<a href="${escape(href)}">${escape(text || 'Image')}</a>`
    },
    table(token: Tokens.Table) {
      const row = (cells: Tokens.TableCell[], tag: string): string => `<tr>${cells.map((cell) =>
        `<${tag}${cell.align ? ` align="${cell.align}"` : ''}>${this.parser.parseInline(cell.tokens)}</${tag}>`).join('')}</tr>`
      return `<div class="table"><table><thead>${row(token.header, 'th')}</thead><tbody>${token.rows.map((r) => row(r, 'td')).join('')}</tbody></table></div>`
    }
  }
})

/** Splits text into top-level blocks, so only the one still growing is rendered again. */
export function lex(text: string, sources: number): Token[] {
  sourceCount = sources
  const tokens: TokensList = marked.lexer(text)
  return tokens.filter((token) => token.type !== 'space' && token.type !== 'def')
}

/** The numbers of the sources that a text cites, going by what would be shown as a citation. */
export function citedIn(text: string, sources: number): number[] {
  const numbers: number[] = []
  marked.walkTokens(lex(text, sources), (token) => { if (token.type === 'citation') numbers.push((token as Tokens.Generic).number) })
  return numbers
}

export function renderToken(token: Token): string {
  return DOMPurify.sanitize(marked.parser([token]), {
    FORBID_TAGS: ['style', 'form', 'textarea', 'select', 'iframe', 'video', 'audio'],
    // Checked for every attribute, not just links, so plain values (like the paths in a √ sign) have to pass too.
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|data:image\/|[^a-z]|[a-z+.-]+(?:[^a-z+.:-]|$))/i
  })
}
