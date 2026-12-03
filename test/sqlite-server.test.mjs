import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore } from '../src/store.mjs'
import { migrate } from '../scripts/migrate-sqlite.mjs'
import { startMemoryServer } from '../src/server.mjs'

test('服务以 SQLite 后端启动：健康、写入、视图', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-sqlite-server-'))
  const seed = await new MemoryStore({ dir }).open()
  try {
    await seed.append({ id: 'a', text: '明天考试', saidAt: '2026-12-03T08:00:00+08:00', speaker: 'owner', authority: 'owner' })
    await seed.append({ id: 'b', text: '她叫汐珂', saidAt: '2026-12-02T08:00:00+08:00', alwaysRecall: true })
  } finally {
    seed.close()
  }
  migrate({ dir })

  const service = await startMemoryServer({ dir, port: 0, backend: 'sqlite' })
  const headers = { authorization: `Bearer ${service.token}`, 'content-type': 'application/json' }
  try {
    const health = await (await fetch(`${service.url}/health`)).json()
    assert.equal(health.ok, true)
    assert.equal(health.metrics.backend, 'sqlite')
    assert.equal(health.size, 2)

    const created = await (await fetch(`${service.url}/memories`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: 'c', text: '新记忆', saidAt: '2026-12-03T09:00:00+08:00' }),
    })).json()
    assert.equal(created.ok, true)
    assert.equal(created.memory.id, 'c')

    const view = await (await fetch(`${service.url}/view?conversation=private:1&limit=10`, { headers })).json()
    assert.equal(view.ok, true)
    assert.match(view.text, /明天考试/)
  } finally {
    await service.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
