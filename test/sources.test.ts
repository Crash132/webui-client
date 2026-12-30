import assert from 'node:assert/strict'
import { test } from 'node:test'
import { citations, type Source } from '../src/shared/chat.ts'
import { labelOf, pagesOf, sectionsOf } from '../src/shared/sources.ts'

const read = (url: string, title?: string, id?: number): Source =>
  ({ source: { name: 'a search' }, document: ['words'], metadata: [{ source: url, title }], ...(id === undefined ? {} : { citation_ids: [id] }) })
const pages = (...sources: Source[]) => pagesOf(citations(sources))
const labels = (...urls: (string | Source)[]): string[] => pages(...urls.map((u) => (typeof u === 'string' ? read(u) : u))).map(labelOf)

test('sources are named after what tells them apart', () => {
  assert.deepEqual(labels(read('https://a.org/x', 'All about X'), 'https://github.com/me/app/client.ts', 'https://www.b.org/', 'https://c.org/two%20words.pdf'),
    ['All about X', 'client.ts · github.com', 'b.org', 'two words.pdf · c.org'])
  assert.deepEqual(labels(read('https://a.org/dir/x.ts', 'https://a.org/dir/x.ts'), read('https://a.org/y', 'a.org/y'), read('https://a.org/z', 'a.org')),
    ['x.ts · a.org', 'y · a.org', 'z · a.org'], 'an address is not a title')
  assert.deepEqual(labels('https://a.org/%E0%A4%A'), ['%E0%A4%A · a.org'], 'a damaged address')
})

test('sources that would look the same get their folder', () => {
  assert.deepEqual(labels('https://a.org/src/index.ts', 'https://a.org/test/index.ts', 'https://b.org/lib/index.ts'), ['src/index.ts · a.org', 'test/index.ts · a.org', 'index.ts · b.org'])
  assert.deepEqual(labels('https://a.org/v1/src/i.ts', 'https://a.org/v2/src/i.ts'), ['v1/src/i.ts · a.org', 'v2/src/i.ts · a.org'])
  assert.deepEqual(labels('https://a.org/i.ts', 'https://a.org/src/i.ts'), ['i.ts · a.org', 'src/i.ts · a.org'])
  assert.deepEqual(labels('https://a.org/find?q=one', 'https://a.org/find?q=two', 'https://a.org/other?q=1'), ['find?q=one · a.org', 'find?q=two · a.org', 'other · a.org'])
  assert.deepEqual(labels(read('https://a.org/one', 'Home'), read('https://a.org/two', 'Home'), read('https://b.org/', 'Home'), read('https://c.org/', 'Home')),
    ['Home · one', 'Home · two', 'Home · b.org', 'Home · c.org'])
})

test('a reader is not the page', () => {
  for (const url of ['https://r.jina.ai/https://a.org/src/x.ts?v=1', 'https://r.jina.ai/https:/a.org/src/x.ts?v=1', 'https://r.jina.ai/https%3A%2F%2Fa.org%2Fsrc%2Fx.ts%3Fv%3D1']) {
    const [page] = pages(read(url))
    assert.deepEqual([labelOf(page!), page!.address], ['x.ts · a.org', 'https://a.org/src/x.ts?v=1'], url)
  }
  assert.equal(pages(read('https://r.jina.ai/https://'))[0]!.site, 'r.jina.ai', 'nothing behind it')
})

test('a page is listed once, with every number it was given', () => {
  const url = 'https://a.org/x.ts'
  const list = (...sources: Source[]) => pages(...sources).map((p) => [labelOf(p), p.numbers])
  assert.deepEqual(list(read(url, undefined, 1), read('https://a.org/y.ts', undefined, 2), read(url, undefined, 7), read(`https://r.jina.ai/${url}`, 'The X file', 9)),
    [['The X file', [1, 7, 9]], ['y.ts · a.org', [2]]])
  assert.deepEqual(list(read(url), read(url), read('http://a.org/x.ts#L5'), read('https://a.org/x.ts/')), [['x.ts · a.org', [1, 2, 3]]], 'servers that send no numbers count each address once')
  assert.deepEqual(list(read('https://a.org/#/one'), read('https://a.org/#/two')).map(([, numbers]) => numbers), [[1], [2]])
  assert.deepEqual(citations([read(url, undefined, 1), read(url, undefined, 7)]).map((c) => c.number), [1, 7], 'both can be cited')
})

test('files without an address', () => {
  const file = (id: string, name: string): Source => ({ source: { id, name }, document: ['words'] })
  assert.deepEqual(pages(file('1', 'notes.txt'), file('2', 'notes.txt'), file('1', 'notes.txt')).map((p) => [labelOf(p), p.numbers, p.address]),
    [['notes.txt', [1], undefined], ['notes.txt', [2], undefined]])
})

test('cited sources come first, and long lists are grouped by site', () => {
  const shape = (list: ReturnType<typeof pages>, ...cited: number[]) =>
    sectionsOf(list, new Set(cited)).map((s) => [s.heading, ...s.groups.map((g) => [g.heading, g.pages.length])])
  const many = pages(...Array.from({ length: 12 }, (_, i) => read(`https://${i % 2 ? 'a' : 'b'}.org/${i}`)), read('https://c.org/1'), read('https://d.org/1'))
  assert.deepEqual(shape(many), [[undefined, ['b.org', 6], ['a.org', 6], ['Other', 2]]])
  assert.deepEqual(shape(many, 14, 3, 99), [['Cited', [undefined, 2]], ['Also read', ['b.org', 5], ['a.org', 6], ['Other', 1]]])
  assert.deepEqual(shape(many.slice(0, 10), 1), [['Cited', [undefined, 1]], ['Also read', [undefined, 9]]])
  assert.deepEqual(shape(many.slice(0, 2), 1, 2), [['Cited', [undefined, 2]]])
  assert.deepEqual(shape(pages(...Array.from({ length: 12 }, (_, i) => read(`https://${i}.org/`)))), [[undefined, [undefined, 12]]], 'one heading per page would be of no use')
  assert.deepEqual(shape([]), [])
})
