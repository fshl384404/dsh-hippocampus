/**
 * 夜间整理：只产出索引和当天心情历史，不产出记忆副本。
 */
import { KIND } from './store.mjs'
import { extractKeywords, loadIndex, saveIndex } from './index.mjs'
import { loadTokens, saveTokens, addMemoryToTokens } from './tokens.mjs'

const dayFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function dayOf(isoText) {
  const ms = Date.parse(String(isoText ?? ''))
  if (!Number.isFinite(ms)) return ''
  return dayFmt.format(new Date(ms))
}

export function listDays(store) {
  const days = new Set()
  for (const memory of store.list({ limit: 1000000 })) {
    const day = dayOf(memory.saidAt)
    if (day) days.add(day)
  }
  return [...days].sort()
}

export async function consolidateDay(store, day, { now = Date.now() } = {}) {
  const dir = store.dir
  const index = loadIndex(dir)
  const existing = index.entries.find((entry) => entry.date === day)
  if (existing) return { ok: true, skipped: 'already-indexed', entry: existing }

  const memories = store
    .list({ limit: 1000000 })
    .filter((memory) => memory.kind === KIND.MEMORY && dayOf(memory.saidAt) === day)
  if (!memories.length) return { ok: true, skipped: 'no-memory' }

  const keywords = extractKeywords(memories.map((memory) => memory.text))
  const entry = {
    date: day,
    memoryIds: memories.map((memory) => memory.id),
    keywords,
    summary: `${memories.length} 条记忆：${keywords.slice(0, 8).join('、')}`,
    embedding: null,
    embeddingModel: null,
    createdAt: new Date(now).toISOString(),
  }
  index.entries.push(entry)
  index.entries.sort((a, b) => String(a.date).localeCompare(String(b.date)))
  saveIndex(dir, index)

  const tokens = loadTokens(dir)
  for (const memory of memories) addMemoryToTokens(tokens, memory)
  saveTokens(dir, tokens)

  let moodHistory = null
  const today = dayOf(new Date(now).toISOString())
  const mood = store.list({ kind: KIND.MOOD, limit: 1 })[0] ?? null
  const hasHistory = store
    .list({ kind: KIND.MOOD_HISTORY, limit: 100000 })
    .some((memory) => dayOf(memory.saidAt) === day)
  if (day === today && mood && !hasHistory) {
    moodHistory = await store.append({
      text: `${day} 心情：${String(mood.text).replace(/^当前心情：/, '')}`,
      saidAt: new Date(now).toISOString(),
      at: new Date(now).toISOString(),
      speaker: 'self',
      authority: 'model',
      kind: KIND.MOOD_HISTORY,
      weight: 30,
      data: { dims: mood.data?.dims ?? null },
    })
  }

  return { ok: true, entry, moodHistory }
}

export async function consolidateAll(store, { now = Date.now() } = {}) {
  const days = listDays(store)
  // 索引缺失时按全部记忆重建关键词倒排，避免只补当天
  const tokens = loadTokens(store.dir)
  if (!Object.keys(tokens).length) {
    for (const memory of store.list({ limit: 1000000 })) {
      if (memory.kind === KIND.MOOD_HISTORY) continue
      addMemoryToTokens(tokens, memory)
    }
    saveTokens(store.dir, tokens)
  }
  const results = []
  for (const day of days) {
    results.push({ day, ...(await consolidateDay(store, day, { now })) })
  }
  return { days: days.length, results }
}
