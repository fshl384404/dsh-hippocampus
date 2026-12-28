/**
 * 夜间整理：只产出索引和当天心情历史，不产出记忆副本。
 */
import { KIND } from './store.mjs'
import { extractKeywords, loadIndex, saveIndex } from './index.mjs'
import { loadTokens, saveTokens, addMemoryToTokens } from './tokens.mjs'
import { loadEmbeddings, saveEmbeddings } from './embeddings.mjs'
import { MODEL_ID } from './embed.mjs'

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

export async function consolidateDay(store, day, { now = Date.now(), embed = false, embedder = null, embedModel = MODEL_ID } = {}) {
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

  if (embed) {
    const embeddings = loadEmbeddings(dir)
    const missing = memories.filter((memory) => {
      const row = embeddings.get(memory.id)
      return !row || row.model !== embedModel
    })
    if (missing.length) {
      const embedFn = embedder ?? (async (texts) => (await import('./embed.mjs')).embedTexts(texts))
      const vectors = await embedFn(missing.map((memory) => memory.text))
      const at = new Date(now).toISOString()
      missing.forEach((memory, index) => {
        embeddings.set(memory.id, { memoryId: memory.id, model: embedModel, vector: vectors[index], at })
      })
      saveEmbeddings(dir, embeddings)
    }
  }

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

export async function embedMissing(store, { now = Date.now(), embedder = null, embedModel = MODEL_ID, batch = 32 } = {}) {
  const dir = store.dir
  const embeddings = loadEmbeddings(dir)
  const missing = store
    .list({ limit: 1000000 })
    .filter((memory) => {
      if (memory.kind !== KIND.MEMORY) return false
      const row = embeddings.get(memory.id)
      return !row || row.model !== embedModel
    })
  if (!missing.length) return { added: 0, total: embeddings.size }

  const embedFn = embedder ?? (async (texts) => (await import('./embed.mjs')).embedTexts(texts))
  const at = new Date(now).toISOString()
  for (let i = 0; i < missing.length; i += batch) {
    const chunk = missing.slice(i, i + batch)
    const vectors = await embedFn(chunk.map((memory) => memory.text))
    chunk.forEach((memory, index) => {
      embeddings.set(memory.id, { memoryId: memory.id, model: embedModel, vector: vectors[index], at })
    })
  }
  saveEmbeddings(dir, embeddings)
  return { added: missing.length, total: embeddings.size }
}

export async function consolidateAll(store, { now = Date.now(), embed = false, embedder = null, embedModel = MODEL_ID } = {}) {
  const days = listDays(store)
  // 关键词倒排只增不减；每天整理时补齐所有还没进倒排的记忆（含当天晚些时候新增、
  // 当天索引已存在而被 skip 的记忆），避免永远缺关键词索引。
  const tokens = loadTokens(store.dir)
  const indexedIds = new Set()
  for (const ids of Object.values(tokens)) {
    if (Array.isArray(ids)) for (const id of ids) indexedIds.add(id)
  }
  let tokensTouched = false
  for (const memory of store.list({ limit: 1000000 })) {
    if (memory.kind === KIND.MOOD_HISTORY) continue
    if (indexedIds.has(memory.id)) continue
    addMemoryToTokens(tokens, memory)
    indexedIds.add(memory.id)
    tokensTouched = true
  }
  if (tokensTouched) saveTokens(store.dir, tokens)
  const results = []
  for (const day of days) {
    results.push({ day, ...(await consolidateDay(store, day, { now })) })
  }
  if (!embed) return { days: days.length, results }
  const embedded = await embedMissing(store, { now, embedder, embedModel })
  return { days: days.length, results, embedded }
}
