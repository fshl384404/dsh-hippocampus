import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore } from '../src/store.mjs'
import { judgeMood, applyMoodTurn, DEFAULT_DIMS, moodText } from '../src/mood.mjs'

test('开心提高愉悦，难过降低愉悦，考试提高压力', () => {
  const happy = judgeMood('今天好开心，笑死', DEFAULT_DIMS)
  assert.ok(happy.dims.pleasure > DEFAULT_DIMS.pleasure)
  const sad = judgeMood('有点难过，想哭', DEFAULT_DIMS)
  assert.ok(sad.dims.pleasure < DEFAULT_DIMS.pleasure)
  const stress = judgeMood('明天考试，来不及了', DEFAULT_DIMS)
  assert.ok(stress.dims.tension > DEFAULT_DIMS.tension)
})

test('单轮变化有上限', () => {
  const many = judgeMood('开心 高兴 笑 好玩 好吃 太好了 舒服 安心', DEFAULT_DIMS)
  assert.ok(many.dims.pleasure - DEFAULT_DIMS.pleasure <= 0.12 + 1e-9)
})

test('心情文本包含四个维度和状态词', () => {
  const text = moodText({ pleasure: 0.7, energy: 0.65, tension: 0.2, closeness: 0.6 })
  assert.match(text, /愉悦 0\.70/)
  assert.match(text, /能量 0\.65/)
  assert.match(text, /开心/)
})

test('applyMoodTurn 创建后原地更新，不新增', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-mood-'))
  const store = await new MemoryStore({ dir }).open()
  try {
    const first = await applyMoodTurn(store, '今天很开心')
    assert.equal(store.size, 1)
    const second = await applyMoodTurn(store, '考试压力大')
    assert.equal(store.size, 1)
    assert.equal(second.memory.id, first.memory.id)
    assert.ok(second.dims.tension >= first.dims.tension)
    assert.equal(store.get(first.memory.id).kind, 'mood')
    assert.equal(store.get(first.memory.id).alwaysRecall, true)
  } finally {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
