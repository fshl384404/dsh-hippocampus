/**
 * 记忆存储（唯一写者）
 *
 * - 唯一文件：memories.jsonl，一行一条记忆
 * - 追加：直接 append
 * - 原地更新：重写整个文件（原子替换）
 * - 单实例锁：service.lock，进程退出/过期自动接管
 *
 * 这里只有存储，不做索引、不做视图、不做心情判断。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const AUTHORITY = Object.freeze({
  OWNER_EXPLICIT: 'owner-explicit',
  OWNER: 'owner',
  THIRD_PARTY: 'third-party',
  MODEL: 'model',
})

export const SPEAKER = Object.freeze({
  OWNER: 'owner',
  SELF: 'self',
  THIRD: 'third',
})

export const KIND = Object.freeze({
  MEMORY: 'memory',
  MOOD: 'mood',
  MOOD_HISTORY: 'mood-history',
})

const AUTHORITY_WEIGHT = {
  [AUTHORITY.OWNER_EXPLICIT]: 100,
  [AUTHORITY.OWNER]: 70,
  [AUTHORITY.THIRD_PARTY]: 40,
  [AUTHORITY.MODEL]: 20,
}

const SPEAKERS = new Set(Object.values(SPEAKER))
const AUTHORITIES = new Set(Object.values(AUTHORITY))
const KINDS = new Set(Object.values(KIND))
const EDITABLE = new Set(['text', 'saidAt', 'at', 'speaker', 'authority', 'weight', 'alwaysRecall', 'kind', 'data', 'conversation'])
const DEFAULT_LOCK_TTL_MS = 10 * 60 * 1000

function parseTime(value) {
  if (value instanceof Date) {
    const ms = value.getTime()
    return Number.isNaN(ms) ? null : ms
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value)
    return Number.isNaN(ms) ? null : ms
  }
  return null
}

const iso = (ms) => new Date(ms).toISOString()

function clampWeight(value, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(0, Math.min(100, Math.round(n)))
}

export function normalizeMemory(input = {}, now = Date.now()) {
  const text = String(input.text ?? '').replace(/\r\n/g, '\n').trim()
  if (!text) throw new Error('memory.text 不能为空')

  const saidAtMs = parseTime(input.saidAt) ?? now
  const atMs = parseTime(input.at) ?? saidAtMs
  const authority = AUTHORITIES.has(input.authority) ? input.authority : AUTHORITY.MODEL
  const speaker = SPEAKERS.has(input.speaker) ? input.speaker : SPEAKER.THIRD
  const kind = KINDS.has(input.kind) ? input.kind : KIND.MEMORY
  const alwaysRecall = input.alwaysRecall === true
  const data = input.data && typeof input.data === 'object' && !Array.isArray(input.data) ? input.data : null
  const conversation = typeof input.conversation === 'string' ? input.conversation.trim() : ''
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : crypto.randomUUID()
  const createdAt = parseTime(input.createdAt) ?? now
  const updatedAt = parseTime(input.updatedAt) ?? createdAt
  const weight = clampWeight(input.weight, alwaysRecall ? 100 : AUTHORITY_WEIGHT[authority])
  const lastAccessMs = parseTime(input.lastAccessAt) ?? saidAtMs
  const accessCount = Math.max(0, Math.round(Number(input.accessCount) || 0))

  return {
    id,
    text,
    saidAt: iso(saidAtMs),
    at: iso(atMs),
    speaker,
    authority,
    weight,
    alwaysRecall,
    kind,
    data,
    conversation,
    createdAt: iso(createdAt),
    updatedAt: iso(updatedAt),
    lastAccessAt: iso(lastAccessMs),
    accessCount,
  }
}

export class MemoryStore {
  constructor({ dir, lockTtlMs = DEFAULT_LOCK_TTL_MS } = {}) {
    if (!dir) throw new Error('dir 必填')
    this.dir = path.resolve(dir)
    this.file = path.join(this.dir, 'memories.jsonl')
    this.lockFile = path.join(this.dir, 'service.lock')
    this.lockTtlMs = lockTtlMs
    this.memories = new Map()
    this.errors = []
    this.chain = Promise.resolve()
    this.lockHeld = false
  }

  async open() {
    fs.mkdirSync(this.dir, { recursive: true })
    this.#acquireLock()
    this.#load()
    return this
  }

  close() {
    this.#releaseLock()
  }

  get size() {
    return this.memories.size
  }

  get(id) {
    return this.memories.get(String(id)) ?? null
  }

  list({ limit = 100, since = null, kind = null, offset = 0 } = {}) {
    let out = [...this.memories.values()]
    if (kind) out = out.filter((m) => m.kind === kind)
    if (since) {
      const t = parseTime(since)
      if (t) out = out.filter((m) => parseTime(m.saidAt) >= t)
    }
    out.sort((a, b) => parseTime(b.saidAt) - parseTime(a.saidAt) || String(b.id).localeCompare(String(a.id)))
    const start = Math.max(0, Number(offset) || 0)
    return out.slice(start, start + Math.max(0, limit))
  }

  async append(input) {
    return this.#run(() => {
      const memory = normalizeMemory(input)
      // 幂等：同一个 id 重复写入（outbox 重试、网络超时重发）直接返回已有记录。
      const existing = this.memories.get(memory.id)
      if (existing) return existing
      this.#appendLine(memory)
      this.memories.set(memory.id, memory)
      return memory
    })
  }

  async appendMany(inputs = []) {
    return this.#run(() => {
      const out = []
      for (const input of inputs) {
        const memory = normalizeMemory(input)
        const existing = this.memories.get(memory.id)
        if (existing) {
          out.push(existing)
          continue
        }
        this.#appendLine(memory)
        this.memories.set(memory.id, memory)
        out.push(memory)
      }
      return out
    })
  }

  async update(id, patch = {}) {
    return this.#run(() => {
      const key = String(id)
      const current = this.memories.get(key)
      if (!current) return null
      const next = { ...current }
      for (const [field, value] of Object.entries(patch)) {
        if (!EDITABLE.has(field)) continue
        next[field] = value
      }
      const normalized = normalizeMemory({ ...next, id: key, createdAt: current.createdAt }, Date.now())
      normalized.updatedAt = iso(Date.now())
      this.memories.set(key, normalized)
      this.#rewrite()
      return normalized
    })
  }

  async remove(id) {
    return this.#run(() => {
      const key = String(id)
      if (!this.memories.has(key)) return false
      this.memories.delete(key)
      this.#rewrite()
      return true
    })
  }

  /** 显式检索命中后记录访问；核心记忆不参与衰减，跳过。 */
  async touch(ids = [], at = Date.now()) {
    return this.#run(() => {
      const when = iso(parseTime(at) ?? Date.now())
      let changed = 0
      for (const id of ids) {
        const memory = this.memories.get(String(id))
        if (!memory || memory.alwaysRecall) continue
        memory.lastAccessAt = when
        memory.accessCount = Math.max(0, Number(memory.accessCount) || 0) + 1
        changed += 1
      }
      if (changed) this.#rewrite()
      return changed
    })
  }

  #run(task) {
    const next = this.chain.then(task, task)
    this.chain = next.catch(() => {})
    return next
  }

  #load() {
    this.memories.clear()
    this.errors = []
    if (!fs.existsSync(this.file)) return
    const lines = fs.readFileSync(this.file, 'utf8').split(/\r?\n/)
    for (const line of lines) {
      const raw = line.trim()
      if (!raw) continue
      try {
        const memory = normalizeMemory(JSON.parse(raw))
        this.memories.set(memory.id, memory)
      } catch (error) {
        this.errors.push({ line: raw.slice(0, 120), error: String(error?.message ?? error) })
      }
    }
  }

  #appendLine(memory) {
    fs.appendFileSync(this.file, `${JSON.stringify(memory)}\n`, { encoding: 'utf8', mode: 0o600 })
  }

  #rewrite() {
    const tmp = `${this.file}.${process.pid}.tmp`
    const list = [...this.memories.values()]
    const body = list.map((m) => JSON.stringify(m)).join('\n') + (list.length ? '\n' : '')
    fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 })
    try {
      fs.renameSync(tmp, this.file)
    } catch {
      fs.copyFileSync(tmp, this.file)
      fs.unlinkSync(tmp)
    }
  }

  #acquireLock() {
    const payload = { pid: process.pid, startedAt: new Date().toISOString() }
    const attempt = () => fs.writeFileSync(this.lockFile, JSON.stringify(payload), { flag: 'wx', encoding: 'utf8', mode: 0o600 })
    try {
      attempt()
      this.lockHeld = true
      return
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
    }

    let info = null
    try {
      info = JSON.parse(fs.readFileSync(this.lockFile, 'utf8'))
    } catch {}

    if (!this.#isStale(info)) {
      throw new Error(`记忆目录已被另一个进程占用（pid=${info?.pid ?? '?'}）`)
    }

    try {
      fs.unlinkSync(this.lockFile)
    } catch {}
    attempt()
    this.lockHeld = true
  }

  #isStale(info) {
    if (!info || !Number.isFinite(Number(info.pid))) return true
    const startedAt = Date.parse(String(info.startedAt ?? ''))
    if (Number.isFinite(startedAt) && Date.now() - startedAt > this.lockTtlMs) return true
    try {
      process.kill(Number(info.pid), 0)
      return false
    } catch (error) {
      return error?.code === 'ESRCH'
    }
  }

  #releaseLock() {
    if (!this.lockHeld) return
    this.lockHeld = false
    try {
      const info = JSON.parse(fs.readFileSync(this.lockFile, 'utf8'))
      if (Number(info.pid) === process.pid) fs.unlinkSync(this.lockFile)
    } catch {}
  }
}
