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

export function loadEmbeddings(dir) {
  const file = embeddingsFile(dir)
  const map = new Map()
  if (!fs.existsSync(file)) return map
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const raw = line.trim()
    if (!raw) continue
    try {
      const item = JSON.parse(raw)
      if (item && item.memoryId && Array.isArray(item.vector)) map.set(item.memoryId, item)
    } catch {}
  }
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
