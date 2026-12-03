import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore } from '../src/store.mjs'
import { SQLiteStore } from '../src/sqlite-store.mjs'
import { migrate } from '../scripts/migrate-sqlite.mjs'

async function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-sqlite-'))
  const jsonl = await new MemoryStore({ dir }).open()
  await jsonl.append({ id: 'a', text: '明天考试', saidAt: '2026-12-03T08:00:00+08:00', speaker: 'owner', authority: 'owner', weight: 70 })
  await jsonl.append({ id: 'b', text: '她叫汐珂', saidAt: '2026-12-02T08:00:00+08:00', speaker: 'owner', authority: 'owner-explicit', weight: 100, alwaysRecall: true })
  await jsonl.append({ id: 'c', text: '今天吃了面', saidAt: '2026-12-01T08:00:00+08:00', speaker: 'self' })
  jsonl.close()
  migrate({ dir })
  return dir
}

test('SQLiteStore 与 MemoryStore 读取一致', async () => {
  const dir = await fixture()
  const store = await new SQLiteStore({ dir }).open()
  try {
    assert.equal(store.size, 3)
    assert.equal(store.get('b').alwaysRecall, true)
    assert.equal(store.get('b').weight, 100)
    assert.deepEqual(store.list({ limit: 10 }).map((m) => m.id), ['a', 'b', 'c'])
    assert.deepEqual(store.list({ kind: 'memory', limit: 2 }).map((m) => m.id), ['a', 'b'])
  } finally {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('SQLiteStore 写入、幂等、更新、删除', async () => {
  const dir = await fixture()
  const store = await new SQLiteStore({ dir }).open()
  try {
    const first = await store.append({ id: 'd', text: '新的记忆', saidAt: '2026-12-03T09:00:00+08:00' })
    const second = await store.append({ id: 'd', text: '新的记忆' })
    assert.equal(first.id, second.id)
    assert.equal(store.size, 4)
    assert.equal(store.get('d').text, '新的记忆')

    const updated = await store.update('d', { text: '改过的记忆', weight: 55 })
    assert.equal(updated.text, '改过的记忆')
    assert.equal(updated.weight, 55)
    assert.equal(store.size, 4)

    assert.equal(await store.remove('d'), true)
    assert.equal(await store.remove('d'), false)
    assert.equal(store.size, 3)
  } finally {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('SQLite touch：记录访问、核心跳过、重开仍在', async () => {
  const dir = await fixture()
  let store = await new SQLiteStore({ dir }).open()
  try {
    assert.equal(store.get('a').accessCount, 0)
    assert.equal(await store.touch(['a', 'b']), 1)
    const touched = store.get('a')
    assert.equal(touched.accessCount, 1)
    assert.ok(Date.parse(touched.lastAccessAt) > 0)
    assert.equal(store.get('b').accessCount, 0)
  } finally {
    store.close()
  }
  store = await new SQLiteStore({ dir }).open()
  try {
    assert.equal(store.get('a').accessCount, 1)
  } finally {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('SQLiteStore 单实例锁', async () => {
  const dir = await fixture()
  const first = await new SQLiteStore({ dir }).open()
  try {
    await assert.rejects(() => new SQLiteStore({ dir }).open(), /已被另一个进程占用/)
  } finally {
    first.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
