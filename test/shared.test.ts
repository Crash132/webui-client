import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as chat from '../src/shared/chat.ts'
import { errorMessage } from '../src/shared/errors.ts'
import { SseParser } from '../src/shared/sse.ts'
import { serverCandidates } from '../src/shared/url.ts'

const msg = (id: string, parentId: string | null, role: string, content = id, extra = {}): chat.Message =>
  ({ id, parentId, childrenIds: [], role, content, timestamp: 0, ...extra })

test('server addresses', () => {
  assert.deepEqual(serverCandidates('192.168.1.20:3000'), ['http://192.168.1.20:3000', 'https://192.168.1.20:3000'])
  assert.deepEqual(serverCandidates('localhost:8080'), ['http://localhost:8080', 'https://localhost:8080'])
  assert.deepEqual(serverCandidates('nas'), ['http://nas', 'https://nas'])
  assert.deepEqual(serverCandidates('chat.example.com'), ['https://chat.example.com'], 'public hosts never fall back to http')
  assert.deepEqual(serverCandidates('http://chat.example.com/'), ['http://chat.example.com'])
  assert.deepEqual(serverCandidates('https://chat.example.com/c/123-abc?x=1'), ['https://chat.example.com'])
  assert.deepEqual(serverCandidates('https://example.com/webui/auth'), ['https://example.com/webui'])
  for (const bad of ['', '   ', 'ftp://x', 'javascript:alert(1)//', 'http://']) assert.deepEqual(serverCandidates(bad), [], bad)
})

test('SSE survives any chunk boundary', () => {
  const stream = 'data: {"a":1}\r\n\r\n: keep-alive\n\ndata:two\ndata: lines\n\nevent: x\ndata: [DONE]\n\n'
  const expected = ['{"a":1}', 'two\nlines', '[DONE]']
  for (let size = 1; size <= stream.length; size++) {
    const parser = new SseParser()
    const got: string[] = []
    for (let i = 0; i < stream.length; i += size) got.push(...parser.push(stream.slice(i, i + size)))
    assert.deepEqual([...got, ...parser.end()], expected, `chunk size ${size}`)
  }
  const cut = new SseParser()
  assert.deepEqual([...cut.push('data: last'), ...cut.end()], ['last'])
})

test('errors in every shape', () => {
  assert.equal(errorMessage({ detail: 'no' }, 'x'), 'no')
  assert.equal(errorMessage({ error: { message: 'boom' } }, 'x'), 'boom')
  assert.equal(errorMessage({ detail: [{ loc: ['body'], msg: 'field required' }] }, 'x'), 'field required')
  assert.equal(errorMessage('<html>502</html>', 'fallback'), 'fallback')
  assert.equal(errorMessage(null, 'fallback'), 'fallback')
})

test('branches', () => {
  let h = chat.emptyHistory()
  h = chat.append(h, msg('u1', null, 'user'))
  h = chat.append(h, msg('a1', 'u1', 'assistant'))
  h = chat.append(h, msg('u2', 'a1', 'user'))
  h = chat.append(h, msg('a2', 'u1', 'assistant'))
  assert.deepEqual(chat.thread(h).map((m) => m.id), ['u1', 'a2'])
  assert.deepEqual(chat.siblings(h, h.messages.a2!), ['a1', 'a2'])
  assert.equal(chat.newestLeaf(h, 'a1'), 'u2')
  const loop = { currentId: 'x', messages: { x: msg('x', 'y', 'user'), y: msg('y', 'x', 'user') } }
  assert.equal(chat.thread(loop).length, 2, 'a damaged tree must not hang')
})

test('merging keeps messages written elsewhere', () => {
  let base = chat.append(chat.emptyHistory(), msg('u1', null, 'user'))
  base = chat.append(base, msg('a1', 'u1', 'assistant'))
  const server = chat.append(base, msg('phone', 'a1', 'user'))
  const local = chat.append(base, msg('desktop', 'a1', 'user'))
  const merged = chat.mergeHistories(server, local)
  assert.deepEqual(merged.messages.a1!.childrenIds, ['phone', 'desktop'])
  assert.equal(merged.currentId, 'desktop')
  assert.ok(merged.messages.phone)
})

test('reasoning round-trips through the saved format', () => {
  const thought = 'First <b>&amp; second\n\n> a quote? 1 < 2'
  const saved = chat.withReasoning(thought, 4, 'The answer.')
  assert.deepEqual(chat.blocksFromText(saved), [
    { kind: 'reasoning', text: 'First <b>&amp; second\n\n> a quote? 1 < 2', seconds: 4, done: true },
    { kind: 'text', text: 'The answer.' }
  ])
  assert.equal(chat.plainText(msg('a', null, 'assistant', saved)), 'The answer.')
})

test('inline think tags', () => {
  assert.deepEqual(chat.blocksFromText('<think>hmm'), [{ kind: 'reasoning', text: 'hmm', done: false }])
  assert.deepEqual(chat.blocksFromText('<think>hmm</think>\n\nyes'), [
    { kind: 'reasoning', text: 'hmm', done: true }, { kind: 'text', text: 'yes' }
  ])
  const code = 'Use:\n```\n<think>x</think>\n```\ndone'
  assert.deepEqual(chat.blocksFromText(code), [{ kind: 'text', text: code }])
  assert.equal(chat.blocksFromText('the `<think>` tag').length, 1)
})

test('newer servers store structured output', () => {
  const m = msg('a', null, 'assistant', 'Hi', { output: [
    { type: 'reasoning', content: [{ type: 'output_text', text: 'why' }] },
    { type: 'function_call', name: 'search_web' },
    { type: 'function_call_output', output: [] },
    { type: 'message', content: [{ type: 'output_text', text: 'Hi' }] }
  ] })
  assert.deepEqual(chat.blocksOf(m).map((b) => b.kind), ['reasoning', 'tool', 'text'])
  assert.equal(chat.plainText(m), 'Hi')
})

test('stream events build a draft', () => {
  let d = chat.emptyDraft()
  d = chat.applyEvents(d, [{ sources: [{ source: { name: 'doc' } }] }, { choices: [{ delta: { reasoning_content: 'hm' } }] }], 1000)
  d = chat.applyEvents(d, [{ choices: [{ delta: { content: 'He' } }] }, { choices: [{ delta: { content: 'llo' } }] }, { choices: [], usage: { total_tokens: 3 } }], 4000)
  assert.equal(d.text, 'Hello')
  assert.equal(d.sources.length, 1)
  assert.match(chat.draftContent(d, 9000), /duration="3"/)
  assert.equal(chat.applyEvents(d, [{ error: { message: 'bad' } }], 0).error, 'bad')
  assert.equal(chat.applyEvents(chat.emptyDraft(), [{ choices: [{ message: { content: 'whole' } }] }], 0).text, 'whole')
})

test('requests carry images and leave out reasoning', async () => {
  const messages = [
    msg('u', null, 'user', 'look', { files: [{ type: 'image', url: 'abc' }, { type: 'file', id: 'doc1', name: 'a.pdf' }] }),
    msg('a', 'u', 'assistant', chat.withReasoning('secret', 1, 'ok')),
    msg('e', 'a', 'assistant', '')
  ]
  const built = await chat.buildMessages(messages, ' be brief ', async (f) => `data:${chat.imageLocation(f)}`)
  assert.deepEqual(built, [
    { role: 'system', content: 'be brief' },
    { role: 'user', content: [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:/api/v1/files/abc/content' } }] },
    { role: 'assistant', content: 'ok' }
  ])
  assert.deepEqual(chat.documents(messages).map((f) => f.id), ['doc1'])
})

test('removing an unanswered reply', () => {
  let h = chat.append(chat.emptyHistory(), msg('u1', null, 'user'))
  const before = h
  h = chat.removeLeaf(chat.append(h, msg('a1', 'u1', 'assistant')), 'a1')
  assert.deepEqual(h, before)
})

test('citations group excerpts by source', () => {
  const list = chat.citations([
    { source: { name: 'search' }, document: ['a', 'b', 'c'], metadata: [
      { source: 'https://x.org/1', title: 'X' }, { source: 'https://y.org/1' }, { source: 'https://x.org/1' }] },
    { source: { id: 'f', name: 'doc.txt' }, document: ['d'], metadata: [{ source: 'doc.txt', name: 'doc.txt' }], citation_ids: [3] }
  ])
  assert.deepEqual(list.map((c) => [c.number, c.name, c.excerpts.length, c.url]), [
    [1, 'X', 2, 'https://x.org/1'], [2, 'y.org', 1, 'https://y.org/1'], [3, 'doc.txt', 1, undefined]])
  assert.deepEqual(chat.citations(undefined), [])
})

test('titles', () => {
  const reply = (content: string) => ({ choices: [{ message: { content } }] })
  assert.equal(chat.titleFromReply(reply('```json\n{ "title": "Fib" }\n```')), 'Fib')
  assert.equal(chat.titleFromReply(reply('Fib')), null)
  assert.equal(chat.titleFromReply({ detail: 'disabled' }), null)
  assert.ok(chat.titleFromText('word '.repeat(40)).length <= 61)
})
