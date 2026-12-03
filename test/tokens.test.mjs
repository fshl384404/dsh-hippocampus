import test from 'node:test'
import assert from 'node:assert/strict'
import { tokenize, addMemoryToTokens, searchTokens } from '../src/tokens.mjs'

test('分词：保留主题词，丢掉常见虚词', () => {
  const words = tokenize('明天十点考试，我早点醒还可以复习一会')
  assert.ok(words.includes('考试'))
  assert.ok(words.includes('十点'))
  assert.ok(!words.includes('明天'))
})

test('倒排：按命中的词数排序', () => {
  const tokens = {}
  addMemoryToTokens(tokens, { id: 'a', text: '明天十点考试，考试难' })
  addMemoryToTokens(tokens, { id: 'b', text: '买了两盒方便面' })
  addMemoryToTokens(tokens, { id: 'c', text: '考试和复习' })
  const hits = searchTokens(tokens, '考试', { limit: 10 })
  assert.deepEqual(hits.map((h) => h.id).sort(), ['a', 'c'])
  assert.equal(hits[0].id, 'a')
  assert.deepEqual(searchTokens(tokens, '两盒', { limit: 10 }).map((h) => h.id), ['b'])
})
