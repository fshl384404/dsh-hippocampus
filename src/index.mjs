/**
 * 索引：夜间整理产出，供语义/关键词检索。
 *
 * 索引不是记忆：它只存 date、memoryIds、keywords、summary、embedding。
 * 删除后从 memories.jsonl 重建。
 */
import fs from 'node:fs'
import path from 'node:path'

const STOP = new Set([
  '一个', '这个', '那个', '就是', '什么', '怎么', '可以', '不是', '没有', '还是', '已经',
  '我们', '你们', '他们', '自己', '现在', '今天', '明天', '昨天', '然后', '因为', '所以',
  '但是', '可是', '不过', '其实', '觉得', '知道', '时候', '一下', '真的', '有点', '感觉',
])

export function extractKeywords(texts, max = 12) {
  const freq = new Map()
  for (const text of texts) {
    const content = String(text ?? '')
    for (const segment of content.split(/[^\u4e00-\u9fa5A-Za-z0-9]+/)) {
      if (!segment) continue
      if (/^[\u4e00-\u9fa5]+$/.test(segment)) {
        for (let i = 0; i + 2 <= segment.length; i += 1) {
          const word = segment.slice(i, i + 2)
          if (STOP.has(word)) continue
          freq.set(word, (freq.get(word) ?? 0) + 1)
        }
      } else if (segment.length >= 3) {
        const word = segment.toLowerCase()
        if (STOP.has(word)) continue
        freq.set(word, (freq.get(word) ?? 0) + 1)
      }
    }
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, Math.max(1, max))
    .map(([word]) => word)
}

export function indexFile(dir) {
  return path.join(dir, 'index.jsonl')
}

export function loadIndex(dir) {
  const file = indexFile(dir)
  if (!fs.existsSync(file)) return { entries: [] }
  const entries = []
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const raw = line.trim()
    if (!raw) continue
    try {
      const entry = JSON.parse(raw)
      if (entry && entry.date && Array.isArray(entry.memoryIds)) entries.push(entry)
    } catch {}
  }
  return { entries }
}

export function saveIndex(dir, index) {
  fs.mkdirSync(dir, { recursive: true })
  const file = indexFile(dir)
  const tmp = `${file}.${process.pid}.tmp`
  const body = index.entries.map((entry) => JSON.stringify(entry)).join('\n') + (index.entries.length ? '\n' : '')
  fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 })
  try {
    fs.renameSync(tmp, file)
  } catch {
    fs.copyFileSync(tmp, file)
    fs.unlinkSync(tmp)
  }
}

export function searchIndex(index, query, { limit = 10 } = {}) {
  const terms = extractKeywords([query], 8)
  if (!terms.length) return []
  const scored = []
  for (const entry of index.entries) {
    const keywords = Array.isArray(entry.keywords) ? entry.keywords : []
    const summary = String(entry.summary ?? '')
    let score = 0
    for (const term of terms) {
      if (keywords.includes(term)) score += 2
      if (summary.includes(term)) score += 1
    }
    if (score > 0) scored.push({ entry, score })
  }
  scored.sort((a, b) => b.score - a.score || String(b.entry.date).localeCompare(String(a.entry.date)))
  return scored.slice(0, Math.max(1, limit))
}
