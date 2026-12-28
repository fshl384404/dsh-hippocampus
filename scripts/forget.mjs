#!/usr/bin/env node
/**
 * 删除一条错误记忆（自用运维脚本）。
 *
 * 先备份到 ~/.dsh/surfcore/backups/memory-forgotten.jsonl，再调服务的 DELETE；
 * 服务会顺手清 tokens/embeddings 里的旧 id，避免幽灵条目占 top-N。
 *
 * 用法：
 *   node scripts/forget.mjs --id <memory-id>
 *   node scripts/forget.mjs --id <memory-id> --out <backup.jsonl>
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function parseArgs(argv = process.argv.slice(2)) {
  const args = {
    dir: process.env.DSH_MEMORY_DIR || path.join(os.homedir(), '.dsh', 'surfcore', 'memory-v2'),
    id: '',
    out: process.env.DSH_MEMORY_FORGOTTEN || path.join(os.homedir(), '.dsh', 'surfcore', 'backups', 'memory-forgotten.jsonl'),
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--id') args.id = String(argv[++i] ?? '').trim()
    else if (a === '--dir') args.dir = path.resolve(argv[++i])
    else if (a === '--out') args.out = path.resolve(argv[++i])
  }
  return args
}

function serviceConfig(dir) {
  let url = 'http://127.0.0.1:3200'
  let token = ''
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'service.url'), 'utf8'))
    if (saved?.url) url = String(saved.url)
  } catch {}
  try { token = fs.readFileSync(path.join(dir, 'service.token'), 'utf8').trim() } catch {}
  return { url: url.replace(/\/+$/, ''), token }
}

const args = parseArgs()
if (!args.id) {
  console.error('用法：node scripts/forget.mjs --id <memory-id>')
  process.exit(2)
}
const { url, token } = serviceConfig(args.dir)
if (!token) {
  console.error('找不到记忆服务 token；先确认 memory service 在运行')
  process.exit(1)
}
const headers = { authorization: `Bearer ${token}` }

const got = await fetch(`${url}/memories/${encodeURIComponent(args.id)}`, { headers })
const body = await got.json().catch(() => ({}))
if (!got.ok || !body?.memory) {
  console.error('读不到这条记忆：' + (body?.error || `HTTP ${got.status}`))
  process.exit(1)
}

fs.mkdirSync(path.dirname(args.out), { recursive: true })
fs.appendFileSync(args.out, `${JSON.stringify({ deletedAt: new Date().toISOString(), memory: body.memory })}\n`, 'utf8')

const removed = await fetch(`${url}/memories/${encodeURIComponent(args.id)}`, { method: 'DELETE', headers })
const removedBody = await removed.json().catch(() => ({}))
if (!removed.ok || removedBody?.ok === false) {
  console.error('删除失败：' + (removedBody?.error || `HTTP ${removed.status}`))
  process.exit(1)
}
console.log(JSON.stringify({ ok: true, id: args.id, backup: args.out, speaker: body.memory.speaker, text: String(body.memory.text ?? '').slice(0, 80) }))
