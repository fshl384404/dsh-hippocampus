import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore } from '../src/store.mjs'
import { addMemoryToTokens, saveTokens } from '../src/tokens.mjs'
import { buildView } from '../src/view.mjs'
import { startMemoryServer } from '../src/server.mjs'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-03T12:00:00+08:00')

test('遗忘开关：冷记忆不进视图，仍可搜到；显式检索才记访问', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-forgetting-'))
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({
    forgetting: { enabled: true, halfLifeDays: 30, coldThreshold: 10 },
  }), 'utf8')
  const seed = await new MemoryStore({ dir }).open()
  const tokens = {}
  try {
    const old = await seed.append({
      id: 'old',
      text: '旧记忆：很久以前的事',
      saidAt: new Date(NOW - 100 * DAY).toISOString(),
      weight: 20,
      conversation: 'test',
    })
    const core = await seed.append({
      id: 'core',
      text: '旧核心名字：汐珂',
      saidAt: new Date(NOW - 200 * DAY).toISOString(),
      alwaysRecall: true,
    })
    addMemoryToTokens(tokens, old)
    addMemoryToTokens(tokens, core)
    saveTokens(dir, tokens)
  } finally {
    seed.close()
  }

  const service = await startMemoryServer({ dir, port: 0, backend: 'jsonl' })
  const headers = { authorization: `Bearer ${service.token}` }
  try {
    const health = await (await fetch(`${service.url}/health`)).json()
    assert.equal(health.forgetting.enabled, true)

    const before = await (await fetch(`${service.url}/view?conversation=test&query=${encodeURIComponent('旧记忆')}&limit=10`, { headers })).json()
    assert.doesNotMatch(before.text, /旧记忆：很久以前的事/)
    assert.match(before.text, /旧核心名字/)
    assert.equal(before.stats.coldExcluded, 1)

    const quiet = await (await fetch(`${service.url}/search?q=${encodeURIComponent('旧记忆')}&mode=keyword&track=0`, { headers })).json()
    assert.equal(quiet.tracked, 0)
    assert.equal((await (await fetch(`${service.url}/memories/old?track=0`, { headers })).json()).memory.accessCount, 0)

    const tracked = await (await fetch(`${service.url}/search?q=${encodeURIComponent('旧记忆')}&mode=keyword`, { headers })).json()
    assert.equal(tracked.tracked, 1)
    const afterMemory = (await (await fetch(`${service.url}/memories/old?track=0`, { headers })).json()).memory
    assert.equal(afterMemory.accessCount, 1)
    assert.ok(Date.parse(afterMemory.lastAccessAt) > NOW)

    const after = await (await fetch(`${service.url}/view?conversation=test&query=${encodeURIComponent('旧记忆')}&limit=10`, { headers })).json()
    assert.match(after.text, /旧记忆：很久以前的事/)
    assert.equal(after.stats.coldExcluded, 0)
  } finally {
    await service.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('遗忘开关关：视图与访问记录都不动', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-forgetting-off-'))
  const seed = await new MemoryStore({ dir }).open()
  try {
    await seed.append({
      id: 'old',
      text: '旧记忆：开关关时仍显示',
      saidAt: new Date(NOW - 100 * DAY).toISOString(),
      weight: 20,
    })
  } finally {
    seed.close()
  }
  const store = await new MemoryStore({ dir }).open()
  try {
    const view = buildView(store, { query: '旧记忆', forgetting: { enabled: false } })
    assert.match(view.text, /开关关时仍显示/)
    assert.equal(view.stats.coldExcluded, 0)
  } finally {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
