/**
 * 向量索引（派生文件 embeddings.jsonl）
 *
 * 每条记忆一行：{ memoryId, model, vector, at }
 * 只由 memory service 写；删除后可重建。
 */
import fs from 'node:fs'
import path from 'node:path'

export function embeddingsFile(dir) {
  return path.join(dir, 'embeddings.jsonl')
}

const embeddingCache = new Map()

export function loadEmbeddings(dir) {
  const file = embeddingsFile(dir)
  let stat = null
  try { stat = fs.statSync(file) } catch { return new Map() }
  const hit = embeddingCache.get(file)
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.map
  const map = new Map()
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const raw = line.trim()
    if (!raw) continue
    try {
      const item = JSON.parse(raw)
      if (item && item.memoryId && Array.isArray(item.vector)) map.set(item.memoryId, item)
    } catch {}
  }
  embeddingCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, map })
  return map
}

export function saveEmbeddings(dir, map) {
  fs.mkdirSync(dir, { recursive: true })
  const file = embeddingsFile(dir)
  const tmp = `${file}.${process.pid}.tmp`
  const body = [...map.values()].map((item) => JSON.stringify(item)).join('\n') + (map.size ? '\n' : '')
  fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 })
  try {
    fs.renameSync(tmp, file)
  } catch {
    fs.copyFileSync(tmp, file)
    fs.unlinkSync(tmp)
  }
  try {
    const stat = fs.statSync(file)
    embeddingCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, map })
  } catch { embeddingCache.delete(file) }
}

/** 后台补向量时追加行，避免每来一条新记忆就重写 32MB embeddings.jsonl。 */
export function appendEmbeddings(dir, entries) {
  const list = (Array.isArray(entries) ? entries : []).filter((entry) => entry?.memoryId && Array.isArray(entry.vector) && entry.vector.length)
  if (!list.length) return 0
  fs.mkdirSync(dir, { recursive: true })
  const file = embeddingsFile(dir)
  fs.appendFileSync(file, `${list.map((entry) => JSON.stringify(entry)).join('\n')}\n`, { encoding: 'utf8', mode: 0o600 })
  const hit = embeddingCache.get(file)
  if (hit) {
    for (const entry of list) hit.map.set(entry.memoryId, entry)
    try {
      const stat = fs.statSync(file)
      hit.mtimeMs = stat.mtimeMs
      hit.size = stat.size
    } catch {}
  }
  return list.length
}

export function embeddingsForModel(map, model) {
  if (!model) return map
  const out = new Map()
  for (const [id, item] of map) {
    if (item?.model === model) out.set(id, item)
  }
  return out
}

export function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  if (!na || !nb) return 0
  return dot / Math.sqrt(na * nb)
}

export function searchEmbeddings(map, queryVector, { limit = 20 } = {}) {
  if (!Array.isArray(queryVector) || !queryVector.length) return []
  const scored = []
  for (const item of map.values()) {
    const score = cosine(queryVector, item.vector)
    if (score > 0) scored.push({ id: item.memoryId, score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, Math.max(1, limit))
}
