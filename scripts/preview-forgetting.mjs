#!/usr/bin/env node
/**
 * 预览遗忘开关的影响：只读，不改设置、不改记忆。
 *
 * 用法：
 *   node scripts/preview-forgetting.mjs
 *   node scripts/preview-forgetting.mjs --half-life 30 --threshold 20
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isCold, strengthOf } from '../src/strength.mjs'

const args = {
  dir: process.env.DSH_MEMORY_DIR || path.join(os.homedir(), '.dsh', 'surfcore', 'memory-v2'),
  halfLifeDays: 30,
  coldThreshold: 10,
}
for (let i = 2; i < process.argv.length; i += 1) {
  const a = process.argv[i]
  if (a === '--dir') args.dir = path.resolve(process.argv[++i])
  else if (a === '--half-life') args.halfLifeDays = Number(process.argv[++i]) || args.halfLifeDays
  else if (a === '--threshold') args.coldThreshold = Number(process.argv[++i])
}

const dbPath = path.join(args.dir, 'memory.sqlite')
if (!fs.existsSync(dbPath)) {
  console.error('找不到 memory.sqlite：' + dbPath)
  process.exit(1)
}

const db = new DatabaseSync(dbPath)
try {
  const rows = db.prepare('SELECT id, text, base_weight, said_at, last_access_at, always_recall FROM memories').all()
  const now = Date.now()
  let cold = 0
  const samples = []
  for (const row of rows) {
    const memory = {
      id: row.id,
      text: row.text,
      weight: Number(row.base_weight) || 0,
      saidAt: row.said_at ? new Date(Number(row.said_at)).toISOString() : '',
      lastAccessAt: row.last_access_at ? new Date(Number(row.last_access_at)).toISOString() : '',
      alwaysRecall: Number(row.always_recall) === 1,
    }
    if (isCold(memory, { now, halfLifeDays: args.halfLifeDays, coldThreshold: args.coldThreshold })) {
      cold += 1
      if (samples.length < 5) samples.push({ id: memory.id, strength: Number(strengthOf(memory, { now, halfLifeDays: args.halfLifeDays }).toFixed(2)), text: memory.text.slice(0, 60) })
    }
  }
  console.log(JSON.stringify({
    ok: true,
    dir: args.dir,
    total: rows.length,
    cold,
    warm: rows.length - cold,
    halfLifeDays: args.halfLifeDays,
    coldThreshold: args.coldThreshold,
    samples,
  }, null, 2))
} finally {
  db.close()
}
