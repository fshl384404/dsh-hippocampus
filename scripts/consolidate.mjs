#!/usr/bin/env node
/**
 * 手动/计划任务入口：夜间整理
 *
 * 用法：
 *   node scripts/consolidate.mjs                 # 整理所有未建索引的日期
 *   node scripts/consolidate.mjs --day 2026-12-03
 *   node scripts/consolidate.mjs --dir <memory 目录>
 */
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { openStore } from '../src/store-factory.mjs'
import { consolidateAll, consolidateDay } from '../src/consolidate.mjs'

function parseArgs(argv = process.argv.slice(2)) {
  const args = { dir: path.join(os.homedir(), '.dsh', 'surfcore', 'memory-v2'), day: '', embed: true }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--dir') args.dir = path.resolve(argv[++i])
    else if (a === '--day') args.day = String(argv[++i] ?? '')
    else if (a === '--no-embed') args.embed = false
  }
  return args
}

const args = parseArgs()

async function serviceConsolidate() {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(args.dir, 'service.url'), 'utf8'))
    const token = fs.readFileSync(path.join(args.dir, 'service.token'), 'utf8').trim()
    const res = await fetch(String(saved.url).replace(/\/+$/, '') + '/consolidate', { method: 'POST', headers: { authorization: 'Bearer ' + token } })
    const body = await res.json()
    if (!body.ok) return null
    return body
  } catch { return null }
}

const viaService = await serviceConsolidate()
if (viaService) {
  console.log(JSON.stringify({ via: 'service', ...viaService }, null, 2))
  process.exit(0)
}

const store = await openStore({ dir: args.dir, backend: process.env.DSH_MEMORY_BACKEND || 'jsonl' })
try {
  const now = Date.now()
  if (args.day) {
    const result = await consolidateDay(store, args.day, { now })
    console.log(JSON.stringify(result, null, 2))
  } else {
    const result = await consolidateAll(store, { now, embed: args.embed })
    console.log(JSON.stringify({ days: result.days, embedded: result.embedded ?? null, results: result.results.map((row) => ({ day: row.day, skipped: row.skipped ?? null, memories: row.entry?.memoryIds?.length ?? 0, moodHistory: Boolean(row.moodHistory) })) }, null, 2))
  }
} finally {
  store.close()
}
