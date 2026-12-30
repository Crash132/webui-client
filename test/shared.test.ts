import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as chat from '../src/shared/chat.ts'
import { errorMessage } from '../src/shared/errors.ts'
import * as native from '../src/shared/native.ts'
import { SseParser } from '../src/shared/sse.ts'
import { fullTime, sentAt, shortTime } from '../src/shared/time.ts'
import { isUnencrypted, serverCandidates } from '../src/shared/url.ts'

const msg = (id: string, parentId: string | null, role: string, content = id, extra = {}): chat.Message =>
  ({ id, parentId, childrenIds: [], role, content, timestamp: 0, ...extra })

test('server addresses', () => {
  assert.deepEqual(serverCandidates('192.168.1.20:3000'), ['https://192.168.1.20:3000', 'http://192.168.1.20:3000'])
  assert.deepEqual(serverCandidates('http://192.168.1.20:3000'), ['http://192.168.1.20:3000'], 'as servers are saved')
  assert.deepEqual(serverCandidates('localhost:8080'), ['https://localhost:8080', 'http://localhost:8080'])
  assert.deepEqual(serverCandidates('nas'), ['https://nas', 'http://nas'])
  assert.deepEqual(serverCandidates('chat.example.com'), ['https://chat.example.com'], 'public hosts never fall back to http')
  assert.deepEqual(serverCandidates('http://chat.example.com/'), ['http://chat.example.com'])
  assert.deepEqual(serverCandidates('https://chat.example.com/c/123-abc?x=1'), ['https://chat.example.com'])
  assert.deepEqual(serverCandidates('https://example.com/webui/auth'), ['https://example.com/webui'])
  for (const bad of ['', '   ', 'ftp://x', 'javascript:alert(1)//', 'http://']) assert.deepEqual(serverCandidates(bad), [], bad)
})

test('which servers get the note about HTTP', () => {
  for (const url of ['http://192.168.1.20:3000', 'http://nas', 'http://chat.example.com', 'http://localhost.example.com', 'http://[fd00::1]:3000']) assert.ok(isUnencrypted(url), url)
  for (const url of ['https://nas', 'https://chat.example.com', 'http://localhost:3000', 'http://127.0.0.1:8080', 'http://127.1.2.3', 'http://[::1]:3000', 'http://chat.localhost']) assert.ok(!isUnencrypted(url), url)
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
  const finished = { ...server, messages: { ...server.messages, a1: { ...server.messages.a1!, content: 'full' } } }
  assert.equal(chat.mergeHistories(finished, local).messages.a1!.content, 'full', "the server's copy wins")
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

test('steps between two pieces of text become one line', () => {
  const thought = (seconds?: number): chat.Step => ({ kind: 'reasoning', text: 'hm', seconds, done: true })
  const tool = (name: string, failed?: boolean): chat.Step => ({ kind: 'tool', name, done: true, failed })
  const text = (text: string): chat.Block => ({ kind: 'text', text })
  const shape = (blocks: chat.Block[]) => chat.partsOf(blocks).map((p) => (p.kind === 'text' ? p.text : p.steps.length))
  assert.deepEqual(shape([text('Hi'), tool('a'), thought(), text('\n\n'), tool('b'), text('Done'), tool('a')]), ['Hi', 3, 'Done', 1])
  assert.deepEqual(shape([tool('a'), tool('ask_user'), tool('a'), tool('b')]), [1, 1, 2], 'a question stays in sight')
  assert.deepEqual(shape([]), [])

  assert.equal(chat.stepsSummary([tool('fetch_url'), thought(3), tool('write_todos'), tool('fetch_url')]), 'Used fetch url ×2, write todos')
  assert.equal(chat.stepsSummary([tool('fetch_url', true), tool('fetch_url')]), 'Used fetch url ×2 (1 failed)')
  assert.equal(chat.stepsSummary([tool('fetch_url', true), thought()]), "Couldn't use fetch url")
  assert.equal(chat.stepsSummary([thought(3), thought(4)]), 'Thought for 7 seconds')
  assert.equal(chat.stepsSummary([thought(3), thought()]), 'Thoughts', 'not every server says how long it took')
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
  const built = await chat.buildMessages(messages, async (f) => `data:${chat.imageLocation(f)}`)
  assert.deepEqual(built, [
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

test('sources that make no sense are shown as plain text or left out', () => {
  const list = (sources: unknown) => chat.citations(sources as chat.Source[]).map((c) => [c.number, c.name, c.url, c.excerpts])
  for (const url of ['https://', 'http://[', 'https://a b']) {
    assert.deepEqual(list([{ source: {}, document: ['x'], metadata: [{ source: url }] }]), [[1, url, undefined, ['x']]])
  }
  assert.deepEqual(list([{ source: { name: 'n', url: 'https://' }, document: ['x'] }]), [[1, 'n', undefined, ['x']]])
  assert.deepEqual(list([{ source: { name: 'n' }, document: 'all of it' }]), [[1, 'n', undefined, ['all of it']]])
  assert.deepEqual(list([null, 3, 'x', {}, { document: 5 }, { document: { a: 1 } }, { source: { name: 'good' }, document: ['x'] }]), [[1, 'good', undefined, ['x']]])
  assert.deepEqual(list([{ source: { name: {}, id: 7 }, document: [null, { a: 1 }, 'x'], metadata: [null, 'm', { title: ['t'], source: {} }], citation_ids: ['2', null, NaN] }]),
    [[1, '7', undefined, ['x']]], 'an excerpt that is not text')
  assert.deepEqual(list([{ source: null, document: ['x'], metadata: 'm', citation_ids: 4 }]), [[1, 'source', undefined, ['x']]])
  for (const all of ['x', 5, {}, null]) assert.deepEqual(list(all), [])
})

test('titles', () => {
  const reply = (content: string) => ({ choices: [{ message: { content } }] })
  assert.equal(chat.titleFromReply(reply('```json\n{ "title": "Fib" }\n```')), 'Fib')
  assert.equal(chat.titleFromReply(reply('Fib')), null)
  assert.equal(chat.titleFromReply({ detail: 'disabled' }), null)
  assert.ok(chat.titleFromText('word '.repeat(40)).length <= 61)
})

test('which servers run replies themselves', () => {
  for (const [version, expected] of [['0.14.0', true], ['0.14.3-dev', true], ['1.0.0', true], ['0.13.5', false], ['0.6.32', false], [undefined, false]] as const) {
    assert.equal(native.runsReplies(version), expected, String(version))
  }
})

test('live events build a reply with several tool calls', () => {
  const step = (sequence: number, data: object) => ({ type: 'response:completion', data: { ...data, sequence } })
  const call = (id: string, name: string) => ({ type: 'function_call', id, call_id: id, name, arguments: '{}', status: 'completed' })
  const events = [
    step(1, { type: 'response.output_text.delta', output_index: 0, item_id: 'm1', delta: 'Let me ' }),
    step(2, { type: 'response.output_text.delta', output_index: 0, item_id: 'm1', delta: 'look.' }),
    step(3, { type: 'response.output_item.added', output_index: 1, item: { ...call('c1', 'first'), arguments: '', status: 'in_progress' } }),
    step(4, { type: 'response.function_call_arguments.delta', output_index: 1, item_id: 'c1', delta: '{"a":' }),
    step(5, { type: 'response.function_call_arguments.delta', output_index: 1, item_id: 'c1', delta: '1}' }),
    step(6, { type: 'response.output_item.done', output_index: 1, item: call('c1', 'first') })
  ]
  let draft = events.reduce(native.applyLive, chat.emptyDraft())
  const shown = (): string[] => chat.blocksOf({ ...msg('a', null, 'assistant', ''), output: draft.output }, false)
    .map((b) => (b.kind === 'tool' ? `${b.name}:${b.done}` : b.text))
  assert.deepEqual(shown(), ['Let me look.', 'first:false'], 'a call without a result is still running')

  // A snapshot after the round, then the next round.
  const output = [...draft.output!, { type: 'function_call_output', call_id: 'c1', output: [] }]
  draft = native.applyLive(draft, { type: 'chat:completion', data: { output, sequence: 7 } })
  draft = native.applyLive(draft, step(7, { type: 'response.output_text.delta', output_index: 3, delta: 'old' }))
  draft = native.applyLive(draft, step(8, { type: 'response.output_item.added', output_index: 3, item: call('c2', 'second') }))
  assert.deepEqual(shown(), ['Let me look.', 'first:true', 'second:false'], 'an event from before the snapshot is ignored')

  // One goes missing: hold the rest until there is a fresh copy, then carry on from it.
  const held = [10, 11].map((n) => step(n, { type: 'response.output_text.delta', output_index: 4, item_id: 'm2', delta: `${n} ` }))
  draft = held.reduce(native.applyLive, draft)
  assert.equal(draft.held?.length, 2)
  draft = native.applySnapshot(draft, [...draft.output!, { type: 'message', id: 'm2', content: [{ type: 'output_text', text: '9 10 ' }] }], 10)
  assert.equal(draft.held, undefined)
  assert.equal(shown().at(-1), '9 10 11 ')

  draft = native.applyLive(draft, { type: 'chat:completion', data: { done: true, output: draft.output, usage: { total_tokens: 1 } } })
  assert.equal(draft.ended, true)
  assert.equal(chat.toolInput('{"q":"x","n":[1]}'), 'q: x\nn: [1]')
  assert.equal(chat.toolInput('{"q":'), '{"q":', 'inputs still arriving')
  assert.equal(native.draftMessage(msg('a', null, 'assistant', ''), draft).content, 'Let me look.\n\n9 10 11 ')
})

test('counting starts over when a reply goes on after a question', () => {
  let draft: chat.Draft = { ...chat.emptyDraft(), output: [], sequence: 40 }
  draft = native.applyLive(draft, { type: 'chat:completion', data: { output: [{ type: 'message', id: 'm', content: [] }] } })
  draft = native.applyLive(draft, { type: 'response:completion', data: { type: 'response.output_text.delta', output_index: 0, delta: 'on', sequence: 1 } })
  assert.equal(chat.plainText({ ...msg('a', null, 'assistant', ''), output: draft.output }), 'on')
})

test('stopped and failed replies', () => {
  const draft = chat.emptyDraft()
  assert.equal(native.applyLive(draft, { type: 'chat:runs:cancel' }).ended, true)
  const failed = native.applyLive(draft, { type: 'chat:message:error', data: { error: { content: 'no memory' }, done: true } })
  assert.equal(errorMessage(failed.error, 'x'), 'no memory')
  assert.equal(failed.ended, true)
  const output = [{ type: 'function_call', call_id: 'c', name: 'slow', status: 'incomplete' }]
  assert.deepEqual(chat.blocksOf(msg('a', null, 'assistant', '', { output })), [{ kind: 'tool', name: 'slow', done: true, failed: true }])
})

test('questions that hold up a reply', () => {
  const call = (extra: object) => [{ type: 'function_call', call_id: 'c1', name: 'delete_file', arguments: '{"path":"a.txt"}', status: 'pending', ...extra }]
  assert.deepEqual(native.pendingQuestion(call({})), { kind: 'allow', id: 'c1', title: 'Allow delete file?', detail: 'path: a.txt' })
  assert.equal(native.pendingQuestion(call({ status: 'queued', approved: true })), null)
  assert.equal(native.pendingQuestion([...call({}), { type: 'function_call_output', call_id: 'c1' }]), null)
  assert.equal(native.pendingQuestion(undefined), null)
  const ask = native.pendingQuestion(call({ name: 'ask_user', arguments: JSON.stringify({ questions: [{ id: 'q', question: 'Which?', options: [{ label: 'A' }] }] }) }))
  assert.deepEqual(ask, { kind: 'choose', id: 'c1', questions: [{ id: 'q', title: '', text: 'Which?', options: [{ label: 'A', description: undefined }], other: true }] })
  assert.equal(native.liveQuestion({ ack: 3, data: { type: 'execute', data: { code: 'x' } } }), null, "code for the web page is never run")
  assert.equal(native.liveQuestion({ data: { type: 'confirmation', data: {} } }), null)
})

test("the web page's choice on whether tools ask first is followed", () => {
  const settings = (mode: unknown): object => ({ ui: { params: { tool_approval_mode: mode } } })
  assert.equal(native.approvalMode(undefined, null), undefined, "not chosen: the server's default")
  assert.equal(native.approvalMode({}, settings('ask')), 'ask')
  assert.equal(native.approvalMode({ tool_approval_mode: 'full' }, settings('ask')), 'full', "the chat's own choice wins")
  assert.equal(native.approvalMode({ tool_approval_mode: 'ask' }, settings('full')), 'ask')
  assert.equal(native.approvalMode({}, settings('something new')), 'ask')
})

test('when a message was sent', () => {
  const at = (...parts: [number, number, number, number?, number?]): Date => new Date(...parts)
  const now = at(2026, 11, 28, 10, 5)
  assert.equal(shortTime(at(2026, 11, 28, 0, 0), now), '12:00 AM')
  assert.equal(shortTime(at(2026, 11, 28, 9, 7), now), '9:07 AM')
  assert.equal(shortTime(at(2026, 11, 27, 23, 59), now), 'Yesterday 11:59 PM')
  assert.equal(shortTime(at(2026, 11, 27, 0, 0), now), 'Yesterday 12:00 AM')
  assert.equal(shortTime(at(2026, 11, 26, 23, 59), now), 'Dec 26, 11:59 PM')
  assert.equal(shortTime(at(2025, 11, 27, 15, 42), now), 'Dec 27, 2025, 3:42 PM')
  assert.equal(shortTime(at(2025, 11, 31, 15, 42), at(2026, 0, 1, 1, 0)), 'Yesterday 3:42 PM', 'across a new year')
  assert.equal(fullTime(at(2026, 11, 24, 15, 42)), 'Thursday, December 24, 2026 at 3:42 PM')
  assert.equal(sentAt(1798000000)!.getTime(), 1798000000000)
  assert.equal(sentAt(1798000000000)!.getTime(), 1798000000000, 'milliseconds')
  for (const missing of [undefined, null, 0, NaN, '', Infinity]) assert.equal(sentAt(missing), null)
})

test('who decides when to search the web', () => {
  const config = (version: string, features = {}): any => ({ version, features: { enable_web_search: true, ...features } })
  const legacy = { params: { function_calling: 'legacy' } }
  assert.equal(native.searchMode(config('0.14.3'), {}), 'auto')
  assert.equal(native.searchMode(config('0.14.0'), { params: { function_calling: 'native' }, meta: { capabilities: { web_search: true } } }), 'auto')
  assert.equal(native.searchMode(config('0.13.9'), {}), 'ask', 'an older server searches for every message')
  assert.equal(native.searchMode(config('0.14.3'), legacy), 'ask', 'and so does a newer one for a model set to legacy')
  assert.equal(native.searchMode(config('0.14.3'), {}, 'legacy'), 'ask', 'or for a person who chose that')
  assert.equal(native.searchMode(config('0.14.3'), legacy, 'native'), 'auto')
  assert.equal(native.searchMode(config('0.14.3', { enable_web_search_confirmation: true }), {}), 'ask', 'nothing is looked up without consent')
  assert.equal(native.searchMode(config('0.14.3'), { meta: { capabilities: { web_search: false } } }), 'off', "the model's own setting")
  assert.equal(native.searchMode(config('0.14.3', { enable_web_search: false }), {}), 'off')
  assert.equal(native.searchMode(undefined, undefined), 'off')
})
