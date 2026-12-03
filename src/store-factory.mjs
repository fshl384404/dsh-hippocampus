import fs from 'node:fs'
import path from 'node:path'
import { MemoryStore } from './store.mjs'
import { SQLiteStore } from './sqlite-store.mjs'

/** 后端选择：显式参数 > 环境变量 > <dir>/backend.txt > jsonl。 */
export function resolveBackend(dir) {
  const env = String(process.env.DSH_MEMORY_BACKEND || '').trim().toLowerCase()
  if (env === 'sqlite' || env === 'jsonl') return env
  try {
    const saved = fs.readFileSync(path.join(dir, 'backend.txt'), 'utf8').trim().toLowerCase()
    if (saved === 'sqlite' || saved === 'jsonl') return saved
  } catch {}
  return 'jsonl'
}

export async function openStore({ dir, backend } = {}) {
  const kind = String(backend || resolveBackend(dir)).toLowerCase()
  if (kind === 'sqlite') return new SQLiteStore({ dir }).open()
  return new MemoryStore({ dir }).open()
}
