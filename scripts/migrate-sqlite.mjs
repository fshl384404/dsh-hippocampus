#!/usr/bin/env node
/**
 * P1：JSONL → SQLite 迁移（行为不变）
 *
 * - 只读 memories.jsonl / tokens.json / embeddings.jsonl
 * - 写独立 DB（默认 <dir>/memory.sqlite），不触碰线上服务
 * - 可重复执行（INSERT OR IGNORE）
 * - 迁移后做条数、id 集合、抽样文本、tokens、embeddings、integrity_check 校验
 *
 * 用法：
 *   node scripts/migrate-sqlite.mjs --dir <memory 目录> [--out <db 路径>] [--dry-run]
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

import { SCHEMA, SCHEMA_VERSION } from '../src/sqlite-schema.mjs'


function readJsonl(file) {
  if (!fs.existsSync(file)) return { items: [], errors: [] }
  const items = []
  const errors = []
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const raw = line.trim()
    if (!raw) continue
    try {
      items.push(JSON.parse(raw))
    } catch (error) {
      errors.push({ line: raw.slice(0, 80), error: String(error?.message ?? error) })
    }
  }
  return { items, errors }
}

function toMs(value) {
  const ms = Date.parse(String(value ?? ''))
  return Number.isFinite(ms) ? ms : null
}

function toBuffer(vector) {
  if (!Array.isArray(vector) || !vector.length) return null
  return Buffer.from(new Float32Array(vector).buffer)
}

function openDb(dbPath) {
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode=WAL')
  db.exec('PRAGMA foreign_keys=ON')
  db.exec(SCHEMA)
  db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('schema_version', String(SCHEMA_VERSION))
  return db
}

export function migrate({ dir, out, dryRun = false } = {}) {
  if (!dir) throw new Error('dir 必填')
  const memoryDir = path.resolve(dir)
  const dbPath = path.resolve(out || path.join(memoryDir, 'memory.sqlite'))
  const memoriesFile = path.join(memoryDir, 'memories.jsonl')
  const tokensFile = path.join(memoryDir, 'tokens.json')
  const embeddingsFile = path.join(memoryDir, 'embeddings.jsonl')

  const { items: memories, errors: parseErrors } = readJsonl(memoriesFile)
  const valid = []
  const invalid = []
  for (const memory of memories) {
    if (!memory || typeof memory.id !== 'string' || !memory.id.trim() || typeof memory.text !== 'string' || !memory.text.trim()) {
      invalid.push({ id: memory?.id ?? null, reason: 'id/text 缺失' })
      continue
    }
    if (toMs(memory.saidAt) === null) {
      invalid.push({ id: memory.id, reason: 'saidAt 非法' })
      continue
    }
    valid.push(memory)
  }

  let tokenData = { tokens: {} }
  try {
    tokenData = JSON.parse(fs.readFileSync(tokensFile, 'utf8'))
  } catch {}
  const tokens = tokenData && typeof tokenData.tokens === 'object' ? tokenData.tokens : {}

  const { items: embeddings } = readJsonl(embeddingsFile)

  if (dryRun) {
    return {
      ok: parseErrors.length === 0 && invalid.length === 0,
      dryRun: true,
      dir: memoryDir,
      out: dbPath,
      memories: valid.length,
      tokens: Object.keys(tokens).length,
      embeddings: embeddings.length,
      parseErrors,
      invalid,
    }
  }

  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = openDb(dbPath)
  try {
    const insertMemory = db.prepare(`INSERT OR IGNORE INTO memories
      (id, text, said_at, at, speaker, authority, base_weight, always_recall, kind, data, conversation, created_at, updated_at, last_access_at, access_count, cold)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    const insertToken = db.prepare('INSERT OR IGNORE INTO memory_tokens(token, memory_id) VALUES (?, ?)')
    const insertEmbedding = db.prepare('INSERT OR REPLACE INTO embeddings(memory_id, model, dim, vector, updated_at) VALUES (?, ?, ?, ?, ?)')

    const before = db.prepare('SELECT COUNT(*) AS c FROM memories').get().c
    db.exec('BEGIN')
    try {
      for (const memory of valid) {
        const saidAt = toMs(memory.saidAt)
        const at = toMs(memory.at) ?? saidAt
        const createdAt = toMs(memory.createdAt) ?? saidAt
        const updatedAt = toMs(memory.updatedAt) ?? createdAt
        insertMemory.run(
          memory.id,
          String(memory.text),
          saidAt,
          at,
          memory.speaker ?? null,
          memory.authority ?? null,
          Number.isFinite(Number(memory.weight)) ? Number(memory.weight) : null,
          memory.alwaysRecall === true ? 1 : 0,
          memory.kind || 'memory',
          memory.data ? JSON.stringify(memory.data) : null,
          memory.conversation ?? null,
          createdAt,
          updatedAt,
          null,
          0,
          0,
        )
      }
      for (const [token, ids] of Object.entries(tokens)) {
        if (!Array.isArray(ids)) continue
        for (const id of ids) insertToken.run(token, String(id))
      }
      for (const item of embeddings) {
        if (!item || !item.memoryId || !Array.isArray(item.vector)) continue
        insertEmbedding.run(
          item.memoryId,
          item.model ?? null,
          item.vector.length,
          toBuffer(item.vector),
          toMs(item.at) ?? Date.now(),
        )
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }

    const after = db.prepare('SELECT COUNT(*) AS c FROM memories').get().c
    const tokenCount = db.prepare('SELECT COUNT(*) AS c FROM memory_tokens').get().c
    const embeddingCount = db.prepare('SELECT COUNT(*) AS c FROM embeddings').get().c
    const dbIds = new Set(db.prepare('SELECT id FROM memories').all().map((row) => row.id))
    const missing = valid.filter((memory) => !dbIds.has(memory.id)).map((memory) => memory.id).slice(0, 10)
    const samples = []
    for (const memory of [valid[0], valid[valid.length - 1]].filter(Boolean)) {
      const row = db.prepare('SELECT text FROM memories WHERE id = ?').get(memory.id)
      samples.push({ id: memory.id, ok: row?.text === memory.text })
    }
    const integrity = db.prepare('PRAGMA integrity_check').all()
    db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('migrated_at', new Date().toISOString())
    db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('source_memories', String(valid.length))
    db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('tokens_count', String(tokenCount))
    db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run('embeddings_count', String(embeddingCount))

    const ok =
      parseErrors.length === 0 &&
      invalid.length === 0 &&
      after === valid.length &&
      missing.length === 0 &&
      samples.every((sample) => sample.ok) &&
      integrity.length === 1 &&
      integrity[0].integrity_check === 'ok'

    return {
      ok,
      dryRun: false,
      dir: memoryDir,
      out: dbPath,
      memories: { valid: valid.length, before, after },
      tokens: { tokens: Object.keys(tokens).length, rows: tokenCount },
      embeddings: { parsed: embeddings.length, rows: embeddingCount },
      parseErrors,
      invalid,
      missing,
      samples,
      integrity,
    }
  } finally {
    db.close()
  }
}

function parseArgs(argv = process.argv.slice(2)) {
  const args = {
    dir: process.env.DSH_MEMORY_DIR || path.join(process.env.USERPROFILE || '', '.dsh', 'surfcore', 'memory-v2'),
    out: '',
    dryRun: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--dir') args.dir = path.resolve(argv[++i])
    else if (a === '--out') args.out = path.resolve(argv[++i])
    else if (a === '--dry-run') args.dryRun = true
  }
  return args
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs()
  const result = migrate(args)
  console.log(JSON.stringify(result, null, 2))
  if (!result.ok) process.exitCode = 1
}
