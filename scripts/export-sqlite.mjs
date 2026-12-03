#!/usr/bin/env node
/**
 * SQLite → JSONL 导出（回滚用）
 *
 * 用法：
 *   node scripts/export-sqlite.mjs --dir <memory 目录> [--out <jsonl 路径>]
 *
 * 只导出 memories；tokens/embeddings 可由整理重建。
 */
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

function parseArgs(argv = process.argv.slice(2)) {
  const args = {
    dir: process.env.DSH_MEMORY_DIR || path.join(process.env.USERPROFILE || '', '.dsh', 'surfcore', 'memory-v2'),
    out: '',
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--dir') args.dir = path.resolve(argv[++i])
    else if (a === '--out') args.out = path.resolve(argv[++i])
  }
  return args
}

const args = parseArgs()
const dbPath = path.join(args.dir, 'memory.sqlite')
const out = args.out || path.join(args.dir, 'memories.export.jsonl')
if (!fs.existsSync(dbPath)) {
  console.error('找不到 memory.sqlite：' + dbPath)
  process.exit(1)
}

const db = new DatabaseSync(dbPath)
try {
  const rows = db.prepare('SELECT * FROM memories ORDER BY said_at ASC').all()
  const lines = rows.map((row) => JSON.stringify({
    id: row.id,
    text: row.text,
    saidAt: new Date(Number(row.said_at)).toISOString(),
    at: new Date(Number(row.at) || Number(row.said_at)).toISOString(),
    speaker: row.speaker ?? 'third',
    authority: row.authority ?? 'model',
    weight: Number(row.base_weight) || 0,
    alwaysRecall: Number(row.always_recall) === 1,
    kind: row.kind || 'memory',
    data: row.data ? JSON.parse(row.data) : null,
    conversation: row.conversation ?? '',
    createdAt: new Date(Number(row.created_at) || Number(row.said_at)).toISOString(),
    updatedAt: new Date(Number(row.updated_at) || Number(row.created_at) || Number(row.said_at)).toISOString(),
  }))
  fs.writeFileSync(out, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8')
  console.log(JSON.stringify({ ok: true, db: dbPath, out, rows: lines.length }, null, 2))
} finally {
  db.close()
}
