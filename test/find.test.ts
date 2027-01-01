import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { findIn, isBefore } from '../src/renderer/src/lib/find.ts'

const page = (html: string): Element => new JSDOM(`<main>${html}</main>`).window.document.querySelector('main')!
const textOf = ({ startContainer, startOffset, endContainer, endOffset }: StaticRange): string => {
  const range = startContainer.ownerDocument!.createRange()
  range.setStart(startContainer, startOffset)
  range.setEnd(endContainer, endOffset)
  return range.toString()
}
const found = (html: string, query: string): string[] => findIn(page(html), query).map(textOf)

test('text is found in any case, and across bold text, links and colored code', () => {
  assert.deepEqual(found('<p>Otters and otters. An OTTER.</p>', 'otter'), ['Otter', 'otter', 'OTTER'])
  assert.deepEqual(found('<p>They <b>hold</b> <a>hands</a> at night</p>', 'hold hands at'), ['hold hands at'])
  assert.deepEqual(found('<pre><code><span>const</span> x = <span>1</span></code></pre>', 'const x = 1'), ['const x = 1'])
  assert.deepEqual(found('<p>aaaa</p>', 'aa'), ['aa', 'aa'])
  assert.deepEqual(found('<p>ÄRGER und Straße 🦦🦦</p>', 'ärger'), ['ÄRGER'])
  assert.deepEqual(found('<p>ÄRGER und Straße 🦦🦦</p>', '🦦'), ['🦦', '🦦'])
})

test('a match never runs from one paragraph into the next, but it can go over a line break', () => {
  assert.deepEqual(found('<p>the end</p><p>of it</p>', 'end of'), [])
  assert.deepEqual(found('<p>the end</p><p>of it</p>', 'endof'), [])
  assert.deepEqual(found('<ul><li>one</li><li>two</li></ul>', 'onetwo'), [])
  assert.deepEqual(found('<p>the end<br>of it</p>', 'end of'), ['endof'], 'the break itself has no text')
  assert.deepEqual(found('<div class="bubble">the end\n  of it</div>', 'end of'), ['end\n  of'])
  assert.deepEqual(found('<li>before<p>inside</p>after</li>', 'beforeafter'), [])
})

test('signs count as they are, and spaces around the words do not', () => {
  for (const query of ['a.b', '(x)', '[1]', '$5', 'C:\\dir', 'a/b', 'x|y', 'e-mail', 'a+b*c?', '{y}', '^']) {
    assert.deepEqual(found(`<p>say ${query} and axb</p>`, ` ${query} `), [query], query)
  }
  for (const nothing of ['', '   ']) assert.deepEqual(found('<p>some words</p>', nothing), [])
})

test('buttons under a message, names of models and numbers of sources are left out', () => {
  const message = '<article><div class="model-name">Otter 7B</div><p>An otter<button class="cite">1</button>s den</p><div class="tools"><span>otter</span></div></article>'
  assert.deepEqual(found(message, 'otter'), ['otter'])
  assert.deepEqual(found(message, '1'), [])
})

test('matches are in order', () => {
  const all = findIn(page('<p>one <b>one</b> one</p><p>one one</p>'), 'one')
  assert.equal(all.length, 5)
  for (let i = 1; i < all.length; i++) {
    assert.ok(isBefore(all[i - 1]!, all[i]!) && !isBefore(all[i]!, all[i - 1]!), String(i))
  }
  assert.ok(!isBefore(all[0]!, all[0]!))
})
