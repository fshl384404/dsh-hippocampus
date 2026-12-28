import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore, KIND } from '../src/store.mjs'
import { extractKeywords, loadIndex, searchIndex } from '../src/index.mjs'
import { loadTokens, searchTokens } from '../src/tokens.mjs'
import { consolidateAll, dayOf } from '../src/consolidate.mjs'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-cons-'))
}

test('关键词提取能抓到主题词', () => {
  const words = extractKeywords(['明天十点考试，我早点醒还可以复习一会', '考试好难'])
  assert.ok(words.includes('考试'))
})

test('夜间整理：生成索引、写当天心情历史、重复跑不重复写', async () => {
  const dir = tempDir()
  const store = await new MemoryStore({ dir }).open()
  try {
    await store.append({ text: '买了两盒方便面', saidAt: '2026-11-28T18:00:00+08:00' })
    await store.append({ text: '明天十点考试', saidAt: '2026-11-29T14:51:00+08:00' })
    await store.append({ text: '今天吃了饭', saidAt: '2026-12-03T12:00:00+08:00' })
    await store.append({
      kind: KIND.MOOD,
      text: '当前心情：愉悦 0.6，能量 0.5，压力 0.2，亲近 0.6（平静）',
      saidAt: '2026-12-03T12:00:00+08:00',
      alwaysRecall: true,
      data: { dims: { pleasure: 0.6, energy: 0.5, tension: 0.2, closeness: 0.6 } },
    })

    const now = Date.parse('2026-12-03T20:00:00+08:00')
    const first = await consolidateAll(store, { now })
    assert.equal(first.days, 3)
    const index = loadIndex(dir)
    assert.equal(index.entries.length, 3)

    const today = dayOf(new Date(now).toISOString())
    const histories = store.list({ kind: KIND.MOOD_HISTORY, limit: 100 })
    assert.equal(histories.length, 1)
    assert.equal(dayOf(histories[0].saidAt), today)
    assert.match(histories[0].text, /2026-12-03 心情/)

    const hits = searchIndex(index, '考试', { limit: 5 })
    assert.ok(hits.length >= 1)
    assert.ok(hits.some((hit) => hit.entry.date === '2026-11-29'))

    const tokens = loadTokens(dir)
    const examIds = searchTokens(tokens, '考试', { limit: 10 }).map((hit) => hit.id)
    assert.ok(examIds.includes(store.list().find((m) => m.text === '明天十点考试').id))
    const noodleIds = searchTokens(tokens, '两盒', { limit: 10 }).map((hit) => hit.id)
    assert.ok(noodleIds.includes(store.list().find((m) => m.text === '买了两盒方便面').id))

    const second = await consolidateAll(store, { now })
    assert.ok(second.results.every((row) => row.skipped === 'already-indexed'))
    assert.equal(store.list({ kind: KIND.MOOD_HISTORY, limit: 100 }).length, 1)
    assert.equal(loadIndex(dir).entries.length, 3)
  } finally {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('当天索引已存在时，晚些新增的记忆仍会补进关键词倒排', async () => {
  const dir = tempDir()
  const store = await new MemoryStore({ dir }).open()
  try {
    await store.append({ text: '中午吃了面', saidAt: '2026-12-03T12:00:00+08:00' })
    const now = Date.parse('2026-12-03T20:00:00+08:00')
    await consolidateAll(store, { now })
    const late = await store.append({ text: '夜宵吃了苹果', saidAt: '2026-12-03T21:30:00+08:00' })
    await consolidateAll(store, { now: now + 3600000 })
    const ids = searchTokens(loadTokens(dir), '苹果', { limit: 10 }).map((hit) => hit.id)
    assert.ok(ids.includes(late.id), '已索引日期的新记忆应该补进倒排')
  } finally {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
