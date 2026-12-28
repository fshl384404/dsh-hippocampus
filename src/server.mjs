/**
 * 记忆服务 HTTP 接口（本地）
 *
 * 唯一写者：同一个进程持有 MemoryStore 和单实例锁。
 * 所有外部读写都走这里，不再有第二个进程写记忆文件。
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { KIND } from './store.mjs'
import { openStore, resolveBackend } from './store-factory.mjs'
import { buildView } from './view.mjs'
import { applyMoodTurn, DEFAULT_DIMS } from './mood.mjs'
import { loadTokens, searchTokens, saveTokens, addMemoryToTokens } from './tokens.mjs'
import { consolidateAll } from './consolidate.mjs'
import { loadEmbeddings, searchEmbeddings, embeddingsForModel, saveEmbeddings, appendEmbeddings } from './embeddings.mjs'
import { embedOne, embedTexts, MODEL_ID } from './embed.mjs'
import { loadSettings } from './settings.mjs'

const VERSION = '0.1.0'
const BODY_LIMIT = 1024 * 1024

export function defaultMemoryDir() {
  return process.env.DSH_MEMORY_DIR || path.join(os.homedir(), '.dsh', 'surfcore', 'memory-v2')
}

function loadToken(dir, explicit) {
  if (explicit) return String(explicit)
  const file = path.join(dir, 'service.token')
  try {
    const saved = fs.readFileSync(file, 'utf8').trim()
    if (saved) return saved
  } catch {}
  const token = crypto.randomBytes(24).toString('hex')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, `${token}\n`, { encoding: 'utf8', mode: 0o600 })
  return token
}

function send(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > BODY_LIMIT) {
        reject(Object.assign(new Error('请求体过大'), { code: 'bad_request' }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(Object.assign(new Error('请求体不是合法 JSON'), { code: 'bad_request' }))
      }
    })
    req.on('error', reject)
  })
}

export async function startMemoryServer({ dir = defaultMemoryDir(), port = 0, host = '127.0.0.1', token, backend: backendOption } = {}) {
  fs.mkdirSync(dir, { recursive: true })
  const authToken = loadToken(dir, token)
  const backend = String(backendOption || resolveBackend(dir)).toLowerCase()
  const store = await openStore({ dir, backend })
  const settings = loadSettings(dir)
  const metrics = { startedAt: new Date().toISOString(), backend, requests: 0, errors: 0, viewErrors: 0, searchErrors: 0, embedErrors: 0, lastError: null, lastErrorAt: null }

  // 新记忆当天写入后，tokens.json 以前要等夜间整理才补；已整理过的日期会被 skip，
  // 导致「当天晚些时候的记忆」永久缺关键词索引。这里改成写入时立即补倒排。
  function addToTokenIndex(memories) {
    const list = (Array.isArray(memories) ? memories : [memories]).filter(Boolean)
    if (!list.length) return
    try {
      const tokens = loadTokens(dir)
      for (const memory of list) addMemoryToTokens(tokens, memory)
      saveTokens(dir, tokens)
    } catch {}
  }

  function removeFromDerivedIndexes(id) {
    try {
      const tokens = loadTokens(dir)
      let touched = false
      for (const [token, ids] of Object.entries(tokens)) {
        if (!Array.isArray(ids) || !ids.includes(id)) continue
        const next = ids.filter((item) => item !== id)
        if (next.length) tokens[token] = next
        else delete tokens[token]
        touched = true
      }
      if (touched) saveTokens(dir, tokens)
    } catch {}
    try {
      const embeddings = loadEmbeddings(dir)
      if (embeddings.delete(id)) saveEmbeddings(dir, embeddings)
    } catch {}
  }

  // 新记忆写入后异步补向量，避免「当天晚些时候的记忆」要等第二天夜间整理才有语义索引。
  const embedQueue = []
  let embedTimer = null
  let embedRunning = null
  let consolidating = false
  const EMBED_DEBOUNCE_MS = Math.max(1000, Number(process.env.DSH_MEMORY_EMBED_DEBOUNCE_MS) || 20000)

  function scheduleEmbeddingFlush(delay = EMBED_DEBOUNCE_MS) {
    if (embedTimer || embedRunning || consolidating) return
    embedTimer = setTimeout(() => {
      embedTimer = null
      if (consolidating) { scheduleEmbeddingFlush(5000); return }
      void flushEmbeddingQueue()
    }, delay)
    embedTimer.unref?.()
  }

  function queueEmbedding(memories) {
    let added = false
    for (const memory of (Array.isArray(memories) ? memories : [memories])) {
      if (!memory || memory.kind !== KIND.MEMORY || !String(memory.text ?? '').trim()) continue
      const index = embedQueue.findIndex((item) => item.id === memory.id)
      if (index >= 0) embedQueue[index] = memory
      else embedQueue.push(memory)
      added = true
    }
    if (added) scheduleEmbeddingFlush()
  }

  function dequeueEmbedding(id) {
    const index = embedQueue.findIndex((item) => item.id === id)
    if (index >= 0) embedQueue.splice(index, 1)
  }

  async function flushEmbeddingQueue() {
    if (embedRunning || consolidating) return
    const batch = embedQueue.splice(0, 32)
    if (!batch.length) return
    embedRunning = (async () => {
      try {
        const embeddings = loadEmbeddings(dir)
        // 队列等待期间可能被 PATCH / DELETE；以库里当前状态为准，避免给已删记忆补向量或补旧文本。
        const current = batch.map((memory) => store.get(memory.id)).filter(Boolean)
        const missing = current.filter((memory) => {
          const row = embeddings.get(memory.id)
          return !row || row.model !== MODEL_ID
        })
        if (!missing.length) return
        const vectors = await embedTexts(missing.map((memory) => memory.text))
        const at = new Date().toISOString()
        const entries = []
        missing.forEach((memory, index) => {
          if (vectors[index]?.length) entries.push({ memoryId: memory.id, model: MODEL_ID, vector: vectors[index], at })
        })
        appendEmbeddings(dir, entries)
      } catch (error) {
        metrics.embedErrors += 1
        metrics.lastError = 'embed: ' + String(error?.message ?? error)
        metrics.lastErrorAt = new Date().toISOString()
      }
    })()
    try { await embedRunning } finally {
      embedRunning = null
      if (embedQueue.length) scheduleEmbeddingFlush(2000)
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`)
    const pathname = url.pathname.replace(/\/+$/, '') || '/'
    metrics.requests += 1

    try {
      if (pathname === '/health') {
        const embeddingAll = loadEmbeddings(dir)
        let embeddingMismatch = 0
        for (const item of embeddingAll.values()) {
          if (item?.model !== MODEL_ID) embeddingMismatch += 1
        }
        send(res, 200, {
          ok: true,
          version: VERSION,
          size: store.size,
          errors: store.errors.length,
          metrics,
          forgetting: settings.forgetting,
          embedding: { model: MODEL_ID, count: embeddingAll.size, mismatch: embeddingMismatch },
        })
        return
      }

      const header = String(req.headers.authorization ?? '')
      if (header !== `Bearer ${authToken}`) {
        send(res, 401, { ok: false, code: 'unauthorized', error: '缺少或错误的令牌' })
        return
      }

      if (pathname === '/memories' && req.method === 'GET') {
        const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 100))
        const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0)
        const kind = url.searchParams.get('kind') || null
        const since = url.searchParams.get('since') || null
        send(res, 200, { ok: true, memories: store.list({ limit, kind, since, offset }), offset, total: store.size })
        return
      }

      if (pathname === '/memories' && req.method === 'POST') {
        const body = await readJson(req)
        const memory = await store.append(body)
        addToTokenIndex(memory)
        queueEmbedding(memory)
        send(res, 201, { ok: true, memory })
        return
      }

      if (pathname === '/memories/batch' && req.method === 'POST') {
        const body = await readJson(req)
        const list = Array.isArray(body) ? body : body.memories
        if (!Array.isArray(list)) throw Object.assign(new Error('需要 memories 数组'), { code: 'bad_request' })
        const memories = await store.appendMany(list)
        addToTokenIndex(memories)
        queueEmbedding(memories)
        send(res, 201, { ok: true, count: memories.length, memories })
        return
      }

      const one = pathname.match(/^\/memories\/([^/]+)$/)
      if (one) {
        const id = decodeURIComponent(one[1])
        if (req.method === 'GET') {
          const memory = store.get(id)
          if (!memory) return send(res, 404, { ok: false, code: 'not_found', error: '没有这条记忆' })
          if (settings.forgetting.enabled && url.searchParams.get('track') !== '0') {
            try { await store.touch([id]) } catch (error) {
              metrics.errors += 1
              metrics.lastError = 'touch: ' + String(error?.message ?? error)
              metrics.lastErrorAt = new Date().toISOString()
            }
          }
          send(res, 200, { ok: true, memory: store.get(id) })
          return
        }
        if (req.method === 'PATCH') {
          const patch = await readJson(req)
          const old = store.get(id)
          const memory = await store.update(id, patch)
          if (!memory) return send(res, 404, { ok: false, code: 'not_found', error: '没有这条记忆' })
          if (old && old.text !== memory.text) {
            removeFromDerivedIndexes(id)
            addToTokenIndex(memory)
            queueEmbedding(memory)
          }
          send(res, 200, { ok: true, memory })
          return
        }
        if (req.method === 'DELETE') {
          const removed = await store.remove(id)
          if (!removed) return send(res, 404, { ok: false, code: 'not_found', error: '没有这条记忆' })
          dequeueEmbedding(id)
          removeFromDerivedIndexes(id)
          send(res, 200, { ok: true })
          return
        }
      }

      if (pathname === '/consolidate' && req.method === 'POST') {
        consolidating = true
        let result
        try {
          result = await consolidateAll(store, { embed: true })
        } finally {
          consolidating = false
          if (embedQueue.length) scheduleEmbeddingFlush(2000)
        }
        send(res, 200, { ok: true, days: result.days, embedded: result.embedded ?? null, results: result.results.map((row) => ({ day: row.day, skipped: row.skipped ?? null, memories: row.entry?.memoryIds?.length ?? 0 })) })
        return
      }

      if (pathname === '/search' && req.method === 'GET') {
        const query = String(url.searchParams.get('q') || url.searchParams.get('query') || '').trim()
        const limit = Math.min(50, Math.max(1, Number(url.searchParams.get('limit')) || 10))
        const requestedMode = String(url.searchParams.get('mode') || 'hybrid').toLowerCase()
        const track = url.searchParams.get('track') !== '0'
        const mode = ['hybrid', 'keyword', 'vector'].includes(requestedMode) ? requestedMode : 'hybrid'
        const tokens = loadTokens(dir)
        const tokenHits = searchTokens(tokens, query, { limit: limit * 3 })
        const embeddingMap = embeddingsForModel(loadEmbeddings(dir), MODEL_ID)
        let vectorHits = []
        let embedError = null
        if (mode !== 'keyword' && embeddingMap.size && query) {
          try {
            const queryVector = await embedOne(query)
            vectorHits = searchEmbeddings(embeddingMap, queryVector, { limit: limit * 3 })
          } catch (error) {
            metrics.searchErrors += 1
            metrics.lastError = 'search: ' + String(error?.message ?? error)
            metrics.lastErrorAt = new Date().toISOString()
            embedError = String(error?.message ?? error)
          }
        }
        const tokenMax = Math.max(1, ...tokenHits.map((hit) => hit.score))
        let hits
        if (mode === 'keyword') {
          hits = tokenHits
            .map((hit) => ({ id: hit.id, score: hit.score / tokenMax, token: hit.score / tokenMax, vector: 0 }))
            .sort((a, b) => b.score - a.score)
            .slice(0, limit)
        } else if (mode === 'vector') {
          hits = vectorHits
            .map((hit) => ({ id: hit.id, score: hit.score, token: 0, vector: hit.score }))
            .sort((a, b) => b.score - a.score)
            .slice(0, limit)
        } else {
          const merged = new Map()
          for (const hit of tokenHits) {
            const cur = merged.get(hit.id) ?? { token: 0, vector: 0 }
            cur.token = hit.score / tokenMax
            merged.set(hit.id, cur)
          }
          for (const hit of vectorHits) {
            const cur = merged.get(hit.id) ?? { token: 0, vector: 0 }
            cur.vector = Math.max(0, hit.score)
            merged.set(hit.id, cur)
          }
          hits = [...merged.entries()]
            .map(([id, score]) => ({ id, score: score.token * 0.25 + score.vector * 0.75, ...score }))
            .sort((a, b) => b.score - a.score)
            .slice(0, limit)
        }
        const memories = hits.map((hit) => store.get(hit.id)).filter(Boolean)
        let tracked = 0
        if (settings.forgetting.enabled && track) {
          try { tracked = await store.touch(hits.map((hit) => hit.id)) } catch (error) {
            metrics.errors += 1
            metrics.lastError = 'touch: ' + String(error?.message ?? error)
            metrics.lastErrorAt = new Date().toISOString()
          }
        }
        send(res, 200, {
          ok: true,
          query,
          mode,
          tracked,
          tokenCount: Object.keys(tokens).length,
          embeddingCount: embeddingMap.size,
          embedError,
          hits,
          memories,
        })
        return
      }

      if (pathname === '/view' && req.method === 'GET') {
        const conversation = url.searchParams.get('conversation') || ''
        const query = String(url.searchParams.get('query') || '').trim()
        const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 20))
        let recall = []
        if (query) {
          const tokens = loadTokens(dir)
          const tokenHits = searchTokens(tokens, query, { limit: limit * 3 })
          const embeddingMap = embeddingsForModel(loadEmbeddings(dir), MODEL_ID)
          let vectorHits = []
          if (embeddingMap.size) {
            try {
              const queryVector = await embedOne(query)
              vectorHits = searchEmbeddings(embeddingMap, queryVector, { limit: limit * 3 })
            } catch (error) {
              metrics.viewErrors += 1
              metrics.lastError = 'view: ' + String(error?.message ?? error)
              metrics.lastErrorAt = new Date().toISOString()
            }
          }
          const tokenMax = Math.max(1, ...tokenHits.map((hit) => hit.score))
          const merged = new Map()
          for (const hit of tokenHits) {
            const cur = merged.get(hit.id) ?? { token: 0, vector: 0 }
            cur.token = hit.score / tokenMax
            merged.set(hit.id, cur)
          }
          for (const hit of vectorHits) {
            const cur = merged.get(hit.id) ?? { token: 0, vector: 0 }
            cur.vector = Math.max(0, hit.score)
            merged.set(hit.id, cur)
          }
          const ranked = [...merged.entries()]
            .map(([id, score]) => ({ id, ...score, score: score.token * 0.25 + score.vector * 0.75 }))
            .sort((a, b) => b.score - a.score)
          // 词面命中优先；只靠向量相似度时，梯度要够高（0.65）才认 ——
          // BGE-small 对无关中文的余弦底噪常到 0.4~0.6，0.28 的混合阈值会把旧事硬带进来。
          const focused = ranked.filter((hit) => (hit.token > 0 ? hit.score >= 0.28 : hit.vector >= 0.65))
          // 没有过阈值的命中就不硬塞旧事：空 recall 让 buildView 只保留 core / 真实关键词命中。
          const hits = focused.slice(0, Math.min(limit, 15))
          recall = hits.map((hit) => store.get(hit.id)).filter((m) => m && (!conversation || !m.conversation || m.conversation === conversation))
        }
        const view = buildView(store, { conversation, query: recall.length ? '' : query, limit: recall.length ? recall.length : limit, recall, forgetting: settings.forgetting })
        send(res, 200, { ok: true, ...view })
        return
      }

      if (pathname === '/mood' && req.method === 'GET') {
        const memory = store.list({ kind: KIND.MOOD, limit: 1 })[0] ?? null
        send(res, 200, { ok: true, memory, dims: memory?.data?.dims ?? DEFAULT_DIMS })
        return
      }

      if (pathname === '/mood/turn' && req.method === 'POST') {
        const body = await readJson(req)
        const text = String(body.text ?? '').trim()
        if (!text) throw Object.assign(new Error('text 不能为空'), { code: 'bad_request' })
        const result = await applyMoodTurn(store, text)
        send(res, 200, { ok: true, memory: result.memory, dims: result.dims, delta: result.delta, hits: result.hits })
        return
      }

      send(res, 404, { ok: false, code: 'not_found', error: `未知接口：${pathname}` })
    } catch (error) {
      metrics.errors += 1
      metrics.lastError = String(error?.message ?? error)
      metrics.lastErrorAt = new Date().toISOString()
      const code = error?.code === 'bad_request' ? 400 : 500
      send(res, code, { ok: false, code: error?.code || 'internal', error: String(error?.message ?? error) })
    }
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolve)
  })

  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port
  const serviceUrlFile = path.join(dir, 'service.url')
  fs.writeFileSync(serviceUrlFile, `${JSON.stringify({ url: `http://${host}:${actualPort}`, port: actualPort, pid: process.pid, at: new Date().toISOString() }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  return {
    server,
    store,
    dir,
    token: authToken,
    host,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    urlFile: serviceUrlFile,
    async close() {
      if (embedTimer) { clearTimeout(embedTimer); embedTimer = null }
      await new Promise((resolve) => server.close(resolve))
      if (embedRunning) { try { await embedRunning } catch {} }
      store.close()
      try {
        const saved = JSON.parse(fs.readFileSync(serviceUrlFile, 'utf8'))
        if (Number(saved.pid) === process.pid) fs.unlinkSync(serviceUrlFile)
      } catch {}
    },
  }
}
