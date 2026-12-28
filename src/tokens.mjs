/**
 * 关键词倒排索引（派生文件 tokens.json）
 *
 * 为什么不用每日 top-N 关键词：像「考试」「两盒面」这种词在某天不算高频，
 * 会被 top-N 挤掉。倒排索引按每条记忆建，不丢词。
 */
import fs from 'node:fs'
import path from 'node:path'

const STOP = new Set([
  '一个', '这个', '那个', '就是', '什么', '怎么', '可以', '不是', '没有', '还是', '已经',
  '我们', '你们', '他们', '自己', '现在', '今天', '明天', '昨天', '然后', '因为', '所以',
  '但是', '可是', '不过', '其实', '觉得', '知道', '时候', '一下', '真的', '有点', '感觉',
  '那我', '我这', '我也', '你的', '我一', '出来', '给我', '那就', '我看', '这么', '给你', '是你',
])

export function tokensFile(dir) {
  return path.join(dir, 'tokens.json')
}

export function tokenize(text) {
  const out = new Set()
  const content = String(text ?? '')
  for (const segment of content.split(/[^\u4e00-\u9fa5A-Za-z0-9]+/)) {
    if (!segment) continue
    if (/^[\u4e00-\u9fa5]+$/.test(segment)) {
      if (segment.length <= 2) {
        if (!STOP.has(segment)) out.add(segment)
        continue
      }
      for (let i = 0; i + 2 <= segment.length; i += 1) {
        const word = segment.slice(i, i + 2)
        if (!STOP.has(word)) out.add(word)
      }
    } else if (segment.length >= 3) {
      const word = segment.toLowerCase()
      if (!STOP.has(word)) out.add(word)
    }
  }
  return [...out]
}

const tokenCache = new Map()

export function loadTokens(dir) {
  const file = tokensFile(dir)
  let stat = null
  try { stat = fs.statSync(file) } catch { return {} }
  const hit = tokenCache.get(file)
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.tokens
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    const tokens = data && typeof data.tokens === 'object' ? data.tokens : {}
    tokenCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, tokens })
    return tokens
  } catch {
    return {}
  }
}

export function saveTokens(dir, tokens) {
  const file = tokensFile(dir)
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, tokens })}\n`, { encoding: 'utf8', mode: 0o600 })
  try {
    fs.renameSync(tmp, file)
  } catch {
    fs.copyFileSync(tmp, file)
    fs.unlinkSync(tmp)
  }
  try {
    const stat = fs.statSync(file)
    tokenCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, tokens })
  } catch { tokenCache.delete(file) }
}

export function addMemoryToTokens(tokens, memory) {
  for (const token of tokenize(memory.text)) {
    const list = tokens[token] ?? (tokens[token] = [])
    if (!list.includes(memory.id)) list.push(memory.id)
  }
}

export function searchTokens(tokens, query, { limit = 50 } = {}) {
  const terms = tokenize(query)
  if (!terms.length) return []
  const scores = new Map()
  for (const term of terms) {
    const ids = tokens[term]
    if (!Array.isArray(ids)) continue
    for (const id of ids) scores.set(id, (scores.get(id) ?? 0) + 1)
  }
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, Math.max(1, limit))
    .map(([id, score]) => ({ id, score }))
}
