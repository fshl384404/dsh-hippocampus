import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore, normalizeMemory, AUTHORITY, SPEAKER, KIND } from '../src/store.mjs'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-'))
}

test('默认值：来源、说话人、时间回退、权重', () => {
  const now = Date.parse('2026-12-03T12:00:00+08:00')
  const m = normalizeMemory({ text: '  明天考试  ', saidAt: '2026-12-03T12:00:00+08:00' }, now)
  assert.equal(m.text, '明天考试')
  assert.equal(m.saidAt, '2026-12-03T04:00:00.000Z')
  assert.equal(m.at, m.saidAt)
  assert.equal(m.authority, AUTHORITY.MODEL)
  assert.equal(m.speaker, SPEAKER.THIRD)
  assert.equal(m.kind, KIND.MEMORY)
  assert.equal(m.alwaysRecall, false)
  assert.equal(m.weight, 20)
})

test('主人明确更正权重 100，核心记忆默认 100', () => {
  const a = normalizeMemory({ text: '名字是汐珂', authority: AUTHORITY.OWNER_EXPLICIT })
  assert.equal(a.weight, 100)
  const b = normalizeMemory({ text: '她叫汐珂', alwaysRecall: true })
  assert.equal(b.weight, 100)
})

test('追加、读取、重新打开后仍在', async () => {
  const dir = tempDir()
  const store = await new MemoryStore({ dir }).open()
  const m = await store.append({ text: '今天吃了两盒面', speaker: SPEAKER.OWNER, authority: AUTHORITY.OWNER })
  assert.equal(store.size, 1)
  assert.equal(store.get(m.id).text, '今天吃了两盒面')
  store.close()

  const again = await new MemoryStore({ dir }).open()
  assert.equal(again.size, 1)
  assert.equal(again.get(m.id).text, '今天吃了两盒面')
  again.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('原地更新：改文本、改权重、不改 id', async () => {
  const dir = tempDir()
  const store = await new MemoryStore({ dir }).open()
  const m = await store.append({ text: '明天考试', authority: AUTHORITY.OWNER })
  const updated = await store.update(m.id, { text: '考试取消了', weight: 55 })
  assert.equal(updated.id, m.id)
  assert.equal(updated.text, '考试取消了')
  assert.equal(updated.weight, 55)
  assert.equal(store.size, 1)
  store.close()

  const again = await new MemoryStore({ dir }).open()
  assert.equal(again.get(m.id).text, '考试取消了')
  again.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('更新忽略不可编辑字段', async () => {
  const dir = tempDir()
  const store = await new MemoryStore({ dir }).open()
  const m = await store.append({ text: '原文' })
  const updated = await store.update(m.id, { id: 'fake', createdAt: '2000-01-01T00:00:00Z', text: '新文' })
  assert.equal(updated.id, m.id)
  assert.equal(updated.text, '新文')
  assert.notEqual(updated.createdAt, '2000-01-01T00:00:00.000Z')
  store.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('列表按 saidAt 倒序，支持 kind 过滤', async () => {
  const dir = tempDir()
  const store = await new MemoryStore({ dir }).open()
  await store.append({ text: '早', saidAt: '2026-12-03T08:00:00+08:00' })
  await store.append({ text: '晚', saidAt: '2026-12-03T20:00:00+08:00' })
  await store.append({ text: '心情', kind: KIND.MOOD_HISTORY, saidAt: '2026-12-03T21:00:00+08:00' })
  assert.deepEqual(store.list().map((m) => m.text), ['心情', '晚', '早'])
  assert.deepEqual(store.list({ kind: KIND.MOOD_HISTORY }).map((m) => m.text), ['心情'])
  store.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('单实例锁：第二个 store 打不开', async () => {
  const dir = tempDir()
  const first = await new MemoryStore({ dir }).open()
  await assert.rejects(() => new MemoryStore({ dir }).open(), /已被另一个进程占用/)
  first.close()
  const second = await new MemoryStore({ dir }).open()
  second.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('坏行不阻塞加载，记录到 errors', async () => {
  const dir = tempDir()
  const store = await new MemoryStore({ dir }).open()
  await store.append({ text: '好行' })
  store.close()
  fs.appendFileSync(path.join(dir, 'memories.jsonl'), '{broken json}\n', 'utf8')
  const again = await new MemoryStore({ dir }).open()
  assert.equal(again.size, 1)
  assert.equal(again.errors.length, 1)
  again.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('同一 id 重复写入是幂等的', async () => {
  const dir = tempDir()
  const store = await new MemoryStore({ dir }).open()
  try {
    const first = await store.append({ id: 'same-id', text: '只应存在一次' })
    const second = await store.append({ id: 'same-id', text: '只应存在一次' })
    assert.equal(first.id, second.id)
    assert.equal(store.size, 1)
    const lines = fs.readFileSync(path.join(dir, 'memories.jsonl'), 'utf8').trim().split(/\r?\n/)
    assert.equal(lines.length, 1)
    const many = await store.appendMany([{ id: 'same-id', text: '只应存在一次' }, { text: '另一条' }])
    assert.equal(store.size, 2)
    assert.equal(many.length, 2)
  } finally {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('空文本拒绝写入', async () => {
  const dir = tempDir()
  const store = await new MemoryStore({ dir }).open()
  await assert.rejects(() => store.append({ text: '   ' }), /不能为空/)
  store.close()
  fs.rmSync(dir, { recursive: true, force: true })
})
