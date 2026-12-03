#!/usr/bin/env node
/**
 * 旧记忆 → dsh-memory 导入
 *
 * 用法：
 *   node scripts/import-legacy.mjs --memory-dir <旧 memory 目录> --out <新目录>
 *   node scripts/import-legacy.mjs ... --dry-run
 *
 * 原则：
 *   - inbox 是原始消息，优先导入
 *   - 记忆卡只补 inbox 里没有的（B站、手动、旧 QQ）
 *   - core.json 变成 alwaysRecall 记忆
 *   - dsh-mood 变成当前心情记忆（映射到四维）
 *   - 旧摘要页不导入（它们是索引，不是记忆）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore, KIND } from '../src/store.mjs'
import { normalizeRelativeTime } from '../src/relative-time.mjs'
import { moodText } from '../src/mood.mjs'

function parseArgs(argv = process.argv.slice(2)) {
  const args = {
    memoryDir: path.join(os.homedir(), '.dsh', 'surfcore', 'characters', 'char-mwz3sosd', 'memory'),
    out: path.join(os.homedir(), '.dsh', 'surfcore', 'memory-v2'),
    dryRun: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--memory-dir') args.memoryDir = path.resolve(argv[++i])
    else if (a === '--out') args.out = path.resolve(argv[++i])
    else if (a === '--dry-run') args.dryRun = true
  }
  return args
}

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10)
const clamp01 = (n) => Math.max(0, Math.min(1, n))

function mapMood(dims = {}) {
  const num = (key) => Number(dims[key]) || 0
  const pleasure = clamp01(0.5 + (num('happy') - num('sad') - num('angry') * 0.5 + num('sour') * 0.3) / 200)
  const energy = clamp01(0.5 + (num('happy') * 0.5 + num('curious') * 0.3 - num('spent') * 0.7) / 150)
  const tension = clamp01((num('stress') + num('worry') + num('angry') * 0.6) / 150)
  const closeness = clamp01(0.55 - (num('sour') * 0.5 + num('angry') * 0.4) / 200 + num('happy') / 400)
  return { pleasure, energy, tension, closeness }
}

function inboxToMemory(line) {
  const at = Date.parse(String(line.at ?? ''))
  if (!Number.isFinite(at)) return null
  const text = normalizeRelativeTime(String(line.text ?? '').trim(), at)
  if (!text) return null
  const speaker = line.isSelf === true ? 'self' : (line.isOwner === true ? 'owner' : 'third')
  const authority = line.isOwner === true ? 'owner' : (line.isSelf === true ? 'model' : 'third-party')
  return {
    text,
    saidAt: new Date(at).toISOString(),
    at: new Date(at).toISOString(),
    speaker,
    authority,
    conversation: String(line.conversationKey ?? ''),
    kind: KIND.MEMORY,
  }
}

function cardToMemory(record) {
  const at = Date.parse(String(record.createdAt ?? record.lastSeenAt ?? ''))
  if (!Number.isFinite(at)) return null
  const text = normalizeRelativeTime(String(record.text ?? record.title ?? '').trim(), at)
  if (!text) return null
  const source = String(record.source ?? '')
  const speaker = source === 'qq-self' || source === 'pet-self' ? 'self'
    : source === 'qq-owner' || source === 'pet-owner' || source === 'manual' ? 'owner'
    : 'third'
  const authority = source === 'manual' ? 'owner-explicit'
    : speaker === 'owner' ? 'owner'
    : 'third-party'
  return {
    text,
    saidAt: new Date(at).toISOString(),
    at: new Date(at).toISOString(),
    speaker,
    authority,
    conversation: String(record.conversationKey ?? ''),
    alwaysRecall: record.pinned === true || record.firstMet === true || record.anchor === true,
    kind: KIND.MEMORY,
  }
}

async function main() {
  const args = parseArgs()
  const inboxFile = path.join(args.memoryDir, 'memory-inbox.jsonl')
  const cardFile = path.join(args.memoryDir, 'memory-card.json')
  const coreFile = path.join(args.memoryDir, 'core.json')
  const moodFile = path.join(os.homedir(), '.dsh', 'state', 'dsh-mood', 'qq.json')

  const seen = new Set()
  const memories = []
  const report = { inbox: 0, cardExtra: 0, bili: 0, core: 0, mood: 0, skipped: 0 }

  if (fs.existsSync(inboxFile)) {
    for (const line of fs.readFileSync(inboxFile, 'utf8').split(/\r?\n/)) {
      const raw = line.trim()
      if (!raw) continue
      let item
      try { item = JSON.parse(raw) } catch { report.skipped += 1; continue }
      const memory = inboxToMemory(item)
      if (!memory) { report.skipped += 1; continue }
      const key = `${dayOf(Date.parse(memory.saidAt))}|${memory.text}`
      if (seen.has(key)) continue
      seen.add(key)
      memories.push(memory)
      report.inbox += 1
    }
  }

  if (fs.existsSync(cardFile)) {
    const card = JSON.parse(fs.readFileSync(cardFile, 'utf8'))
    for (const record of Array.isArray(card.records) ? card.records : []) {
      const memory = cardToMemory(record)
      if (!memory) { report.skipped += 1; continue }
      const key = `${dayOf(Date.parse(memory.saidAt))}|${memory.text}`
      if (seen.has(key)) continue
      seen.add(key)
      memories.push(memory)
      if (String(record.source ?? '').startsWith('bili')) report.bili += 1
      else report.cardExtra += 1
    }
  }

  if (fs.existsSync(coreFile)) {
    const core = JSON.parse(fs.readFileSync(coreFile, 'utf8'))
    const at = Date.parse(String(core.updatedAt ?? '')) || Date.now()
    const blocks = core.blocks ?? {}
    const lines = [
      blocks.identity ? `名字：${blocks.identity}` : '',
      blocks.owner ? `主人：${blocks.owner}` : '',
      blocks.agreements ? `约定：${blocks.agreements}` : '',
    ].filter(Boolean)
    for (const text of lines) {
      memories.push({
        text,
        saidAt: new Date(at).toISOString(),
        at: new Date(at).toISOString(),
        speaker: 'owner',
        authority: 'owner-explicit',
        alwaysRecall: true,
        weight: 100,
        kind: KIND.MEMORY,
      })
      report.core += 1
    }
  }

  if (fs.existsSync(moodFile)) {
    const mood = JSON.parse(fs.readFileSync(moodFile, 'utf8'))
    const dims = mapMood(mood.dims ?? {})
    const at = Number(mood.updatedAt) || Date.now()
    memories.push({
      text: moodText(dims),
      saidAt: new Date(at).toISOString(),
      at: new Date(at).toISOString(),
      speaker: 'self',
      authority: 'model',
      alwaysRecall: true,
      weight: 100,
      kind: KIND.MOOD,
      data: { dims, sourceDims: mood.dims ?? {}, reason: String(mood.reason ?? '').slice(0, 300) },
    })
    report.mood += 1
  }

  console.log(JSON.stringify({ dryRun: args.dryRun, out: args.out, total: memories.length, report }, null, 2))

  if (args.dryRun) return
  fs.mkdirSync(args.out, { recursive: true })
  const store = await new MemoryStore({ dir: args.out }).open()
  try {
    const written = await store.appendMany(memories)
    console.log(`已写入 ${written.length} 条记忆 → ${args.out}`)
  } finally {
    store.close()
  }
}

main().catch((error) => {
  console.error('导入失败：', error?.message ?? error)
  process.exitCode = 1
})
