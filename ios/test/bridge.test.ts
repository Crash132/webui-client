import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8')
const found = (text: string, pattern: RegExp): string[] => [...new Set([...text.matchAll(pattern)].map((match) => match[1]!))].sort()

// TypeScript makes sure that the page's side of the bridge is complete, but nothing else compares it with Swift.
test('Swift answers exactly the calls that the page makes', () => {
  const made = found(['bridge.ts', 'native.ts', 'artifacts.ts'].map((name) => read(`../web/${name}`)).join(), /\bnative\('(\w+)'/g)
  assert.ok(made.length > 5)
  assert.deepEqual(found(read('../Yavlo/Bridge.swift'), /\bcase "(\w+)"/g), made)
})
