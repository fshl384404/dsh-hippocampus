import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore } from '../src/store.mjs'
import { startMemoryServer } from '../src/server.mjs'

test('视图按 conversation 隔离：不串到别的会话', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-view-isolation-'))
  const seed = await new MemoryStore({ dir }).open()
  try {
    await seed.append({ id: 'p1', text: '苹果只在私聊一', saidAt: '2026-12-03T08:00:00+08:00', conversation: 'private:1' })
    await seed.append({ id: 'p2', text: '苹果只在私聊二', saidAt: '2026-12-03T08:01:00+08:00', conversation: 'private:2' })
  } finally {
    seed.close()
  }

  const service = await startMemoryServer({ dir, port: 0, backend: 'jsonl' })
  const headers = { authorization: `Bearer ${service.token}` }
  try {
    const one = await (await fetch(`${service.url}/view?conversation=private:1&query=${encodeURIComponent('苹果')}&limit=10`, { headers })).json()
    assert.match(one.text, /苹果只在私聊一/)
    assert.doesNotMatch(one.text, /苹果只在私聊二/)

    const two = await (await fetch(`${service.url}/view?conversation=private:2&query=${encodeURIComponent('苹果')}&limit=10`, { headers })).json()
    assert.match(two.text, /苹果只在私聊二/)
    assert.doesNotMatch(two.text, /苹果只在私聊一/)
  } finally {
    await service.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
