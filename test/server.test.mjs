import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startMemoryServer } from '../src/server.mjs'
import { saveTokens, tokensFile } from '../src/tokens.mjs'
import { saveEmbeddings, embeddingsFile } from '../src/embeddings.mjs'

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-srv-'))
}

async function withServer(fn) {
  const dir = tempDir()
  const service = await startMemoryServer({ dir, port: 0 })
  try {
    await fn(service, dir)
  } finally {
    await service.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

async function json(url, options = {}) {
  const res = await fetch(url, options)
  const body = await res.json()
  return { status: res.status, body }
}

test('health 不需要令牌，其它接口需要', async () => {
  await withServer(async (service) => {
    const health = await json(`${service.url}/health`)
    assert.equal(health.status, 200)
    assert.equal(health.body.ok, true)

    const denied = await json(`${service.url}/memories`)
    assert.equal(denied.status, 401)
    assert.equal(denied.body.code, 'unauthorized')
  })
})

test('写入、读取、更新、删除一条记忆', async () => {
  await withServer(async (service, dir) => {
    const auth = { authorization: `Bearer ${service.token}`, 'content-type': 'application/json' }
    const created = await json(`${service.url}/memories`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ text: '今天吃了两盒面', speaker: 'owner', authority: 'owner', conversation: 'private:1' }),
    })
    assert.equal(created.status, 201)
    const id = created.body.memory.id
    assert.equal(created.body.memory.text, '今天吃了两盒面')
    const tokenIndex = JSON.parse(fs.readFileSync(tokensFile(dir), 'utf8')).tokens
    assert.ok(Object.values(tokenIndex).some((ids) => Array.isArray(ids) && ids.includes(id)), '新记忆应立即进关键词倒排')

    const got = await json(`${service.url}/memories/${id}`, { headers: auth })
    assert.equal(got.body.memory.id, id)

    const patched = await json(`${service.url}/memories/${id}`, {
      method: 'PATCH',
      headers: auth,
      body: JSON.stringify({ text: '面吃完了' }),
    })
    assert.equal(patched.body.memory.text, '面吃完了')

    const view = await json(`${service.url}/view?conversation=private:1`, { headers: auth })
    assert.match(view.body.text, /面吃完了/)
    assert.match(view.body.text, /时间是先后顺序/)

    saveTokens(dir, { demo: [id] })
    saveEmbeddings(dir, new Map([[id, { memoryId: id, model: 'test', vector: [1] }]]))
    const removed = await json(`${service.url}/memories/${id}`, { method: 'DELETE', headers: auth })
    assert.equal(removed.status, 200)
    assert.doesNotMatch(fs.readFileSync(tokensFile(dir), 'utf8'), new RegExp(id))
    assert.doesNotMatch(fs.readFileSync(embeddingsFile(dir), 'utf8'), new RegExp(id))
    const missing = await json(`${service.url}/memories/${id}`, { headers: auth })
    assert.equal(missing.status, 404)
  })
})

test('心情：首轮创建，第二轮原地更新同一条', async () => {
  await withServer(async (service) => {
    const auth = { authorization: `Bearer ${service.token}`, 'content-type': 'application/json' }
    const first = await json(`${service.url}/mood/turn`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ text: '今天好开心，出去玩' }),
    })
    assert.equal(first.status, 200)
    const id = first.body.memory.id
    assert.ok(first.body.dims.pleasure > 0.55)

    const second = await json(`${service.url}/mood/turn`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ text: '考试好烦，压力大' }),
    })
    assert.equal(second.body.memory.id, id)
    assert.ok(second.body.dims.tension > first.body.dims.tension)

    const mood = await json(`${service.url}/mood`, { headers: auth })
    assert.equal(mood.body.memory.id, id)
    const list = await json(`${service.url}/memories`, { headers: auth })
    assert.equal(list.body.memories.filter((m) => m.kind === 'mood').length, 1)
  })
})
