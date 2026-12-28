/**
 * SQLite 版记忆存储（P1，行为对齐 MemoryStore）
 *
 * - 表结构见 src/sqlite-schema.mjs
 * - 单实例锁与 JSONL 版共用 service.lock
 * - 写入幂等：同一个 id 的 INSERT OR IGNORE
 */
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { normalizeMemory, AUTHORITY, SPEAKER, KIND } from './store.mjs'
import { SCHEMA, SCHEMA_VERSION } from './sqlite-schema.mjs'

const DEFAULT_LOCK_TTL_MS = 10 * 60 * 1000
const EDITABLE = new Set(['text', 'saidAt', 'at', 'speaker', 'authority', 'weight', 'alwaysRecall', 'kind', 'data', 'conversation'])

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

function rowToMemory(row) {
  if (!row) return null
  const saidAt = Number(row.said_at)
  const createdAt = Number(row.created_at) || saidAt
  const updatedAt = Number(row.updated_at) || createdAt
  const at = Number(row.at) || saidAt
  return {
    id: row.id,
    text: row.text,
    saidAt: new Date(saidAt).toISOString(),
    at: new Date(at).toISOString(),
    speaker: row.speaker ?? SPEAKER.THIRD,
    authority: row.authority ?? AUTHORITY.MODEL,
    weight: Number(row.base_weight) || 0,
    alwaysRecall: Number(row.always_recall) === 1,
    kind: row.kind ?? KIND.MEMORY,
    data: row.data ? JSON.parse(row.data) : null,
    conversation: row.conversation ?? '',
    createdAt: new Date(createdAt).toISOString(),
    updatedAt: new Date(updatedAt).toISOString(),
    lastAccessAt: row.last_access_at ? new Date(Number(row.last_access_at)).toISOString() : '',
    accessCount: Number(row.access_count) || 0,
  }
}

export class SQLiteStore {
  constructor({ dir, lockTtlMs = DEFAULT_LOCK_TTL_MS } = {}) {
    if (!dir) throw new Error('dir 必填')
    this.dir = path.resolve(dir)
    this.file = path.join(this.dir, 'memory.sqlite')
    this.lockFile = path.join(this.dir, 'service.lock')
    this.lockTtlMs = lockTtlMs
    this.db = null
    this.lockHeld = false
    this.errors = []
    this.chain = Promise.resolve()
  }

  async open() {
    fs.mkdirSync(this.dir, { recursive: true })
    this.#acquireLock()
    this.db = new DatabaseSync(this.file)
    this.db.exec('PRAGMA journal_mode=WAL')
    this.db.exec('PRAGMA busy_timeout=5000')
    this.db.exec('PRAGMA foreign_keys=ON')
    this.db.exec(SCHEMA)
    this.db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('schema_version', String(SCHEMA_VERSION))
    return this
  }

  close() {
    try { this.db?.close() } catch {}
    this.db = null
    this.#releaseLock()
  }

  get size() {
    if (!this.db) return 0
    return Number(this.db.prepare('SELECT COUNT(*) AS c FROM memories').get().c)
  }

  get(id) {
    if (!this.db) return null
    return rowToMemory(this.db.prepare('SELECT * FROM memories WHERE id = ?').get(String(id)))
  }

  list({ limit = 100, since = null, kind = null, offset = 0 } = {}) {
    if (!this.db) return []
    const where = []
    const params = []
    if (kind) {
      where.push('kind = ?')
      params.push(String(kind))
    }
    if (since) {
      const t = parseTime(since)
      if (t !== null) {
        where.push('said_at >= ?')
        params.push(t)
      }
    }
    const sql = `SELECT * FROM memories ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY said_at DESC, id DESC LIMIT ? OFFSET ?`
    params.push(Math.max(0, Number(limit) || 0), Math.max(0, Number(offset) || 0))
    return this.db.prepare(sql).all(...params).map(rowToMemory)
  }

  async append(input) {
    return this.#run(() => {
      const memory = normalizeMemory(input)
      const existing = this.get(memory.id)
      if (existing) return existing
      this.#insert(memory)
      return this.get(memory.id)
    })
  }

  async appendMany(inputs = []) {
    return this.#run(() => {
      const out = []
      const insert = this.db.prepare(this.#insertSql())
      this.db.exec('BEGIN')
      try {
        for (const input of inputs) {
          const memory = normalizeMemory(input)
          const existing = this.get(memory.id)
          if (existing) {
            out.push(existing)
            continue
          }
          this.#bindInsert(insert, memory)
          out.push(memory)
        }
        this.db.exec('COMMIT')
      } catch (error) {
        try { this.db.exec('ROLLBACK') } catch {}
        throw error
      }
      return out
    })
  }

  async update(id, patch = {}) {
    return this.#run(() => {
      const key = String(id)
      const current = this.get(key)
      if (!current) return null
      const next = { ...current }
      for (const [field, value] of Object.entries(patch)) {
        if (!EDITABLE.has(field)) continue
        next[field] = value
      }
      const normalized = normalizeMemory({ ...next, id: key, createdAt: current.createdAt }, Date.now())
      normalized.updatedAt = new Date().toISOString()
      this.db.prepare(`UPDATE memories SET
        text = ?, said_at = ?, at = ?, speaker = ?, authority = ?, base_weight = ?, always_recall = ?, kind = ?, data = ?, conversation = ?, created_at = ?, updated_at = ?
        WHERE id = ?`).run(
        normalized.text,
        parseTime(normalized.saidAt),
        parseTime(normalized.at),
        normalized.speaker,
        normalized.authority,
        normalized.weight,
        normalized.alwaysRecall ? 1 : 0,
        normalized.kind,
        normalized.data ? JSON.stringify(normalized.data) : null,
        normalized.conversation,
        parseTime(normalized.createdAt),
        parseTime(normalized.updatedAt),
        key,
      )
      return this.get(key)
    })
  }

  async remove(id) {
    return this.#run(() => {
      const result = this.db.prepare('DELETE FROM memories WHERE id = ?').run(String(id))
      return Number(result.changes) > 0
    })
  }

  /** 显式检索命中后记录访问；核心记忆不参与衰减，跳过。 */
  async touch(ids = [], at = Date.now()) {
    return this.#run(() => {
      const ms = parseTime(at) ?? Date.now()
      const stmt = this.db.prepare('UPDATE memories SET last_access_at = ?, access_count = access_count + 1 WHERE id = ? AND always_recall = 0')
      let changed = 0
      this.db.exec('BEGIN')
      try {
        for (const id of ids) changed += Number(stmt.run(ms, String(id)).changes) || 0
        this.db.exec('COMMIT')
      } catch (error) {
        try { this.db.exec('ROLLBACK') } catch {}
        throw error
      }
      return changed
    })
  }

  #run(task) {
    const next = this.chain.then(task, task)
    this.chain = next.catch(() => {})
    return next
  }

  #insertSql() {
    return `INSERT OR IGNORE INTO memories
      (id, text, said_at, at, speaker, authority, base_weight, always_recall, kind, data, conversation, created_at, updated_at, last_access_at, access_count, cold)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  }

  #bindInsert(stmt, memory) {
    stmt.run(
      memory.id,
      memory.text,
      parseTime(memory.saidAt),
      parseTime(memory.at),
      memory.speaker,
      memory.authority,
      memory.weight,
      memory.alwaysRecall ? 1 : 0,
      memory.kind,
      memory.data ? JSON.stringify(memory.data) : null,
      memory.conversation,
      parseTime(memory.createdAt),
      parseTime(memory.updatedAt),
      parseTime(memory.lastAccessAt),
      memory.accessCount ?? 0,
      0,
    )
  }

  #insert(memory) {
    const stmt = this.db.prepare(this.#insertSql())
    this.#bindInsert(stmt, memory)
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
    try { info = JSON.parse(fs.readFileSync(this.lockFile, 'utf8')) } catch {}
    if (!this.#isStale(info)) throw new Error(`记忆目录已被另一个进程占用（pid=${info?.pid ?? '?'}）`)
    try { fs.unlinkSync(this.lockFile) } catch {}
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
