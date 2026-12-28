#!/usr/bin/env node
/**
 * P2：检索评估基线
 *
 * 读取 test/eval/cases.json，对 /search 的 keyword / vector / hybrid 三种模式
 * 计算 Recall@5、MRR、首条命中率和延迟。
 *
 * 只读，不改记忆、不改线上行为。
 *
 * 用法：
 *   node scripts/eval-retrieval.mjs
 *   node scripts/eval-retrieval.mjs --split holdout
 *   node scripts/eval-retrieval.mjs --out test/eval/baseline.json
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const DEFAULT_DIR = process.env.DSH_MEMORY_DIR || path.join(os.homedir(), '.dsh', 'surfcore', 'memory-v2')
const MODES = ['keyword', 'vector', 'hybrid']

export function percentile(values, p) {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

export function computeMetrics(rows, k = 5) {
  const total = rows.length
  if (!total) return { cases: 0, recallAt5: 0, mrr: 0, top1: 0, p50: null, p95: null }
  let hits = 0
  let top1 = 0
  let rr = 0
  for (const row of rows) {
    if (row.firstRank && row.firstRank <= k) hits += 1
    if (row.firstRank === 1) top1 += 1
    if (row.firstRank) rr += 1 / row.firstRank
  }
  return {
    cases: total,
    recallAt5: hits / total,
    mrr: rr / total,
    top1: top1 / total,
    p50: percentile(rows.map((row) => row.ms), 50),
    p95: percentile(rows.map((row) => row.ms), 95),
  }
}

function parseArgs(argv = process.argv.slice(2)) {
  const args = { dir: DEFAULT_DIR, split: 'all', out: '', k: 5 }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--dir') args.dir = path.resolve(argv[++i])
    else if (a === '--split') args.split = String(argv[++i])
    else if (a === '--out') args.out = path.resolve(argv[++i])
    else if (a === '--k') args.k = Math.max(1, Number(argv[++i]) || 5)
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
  try {
    token = fs.readFileSync(path.join(dir, 'service.token'), 'utf8').trim()
  } catch {}
  return { url: url.replace(/\/+$/, ''), token }
}

async function request(base, token, pathname) {
  const res = await fetch(`${base}${pathname}`, { headers: { authorization: `Bearer ${token}` } })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`)
  return body
}

async function main() {
  const args = parseArgs()
  const casesFile = new URL('../test/eval/cases.json', import.meta.url)
  const cases = JSON.parse(fs.readFileSync(casesFile, 'utf8')).cases
  const { url, token } = serviceConfig(args.dir)
  if (!token) {
    console.error('找不到 service.token；先启动 memory service')
    process.exit(1)
  }

  const memories = []
  const pageSize = 500
  for (let offset = 0; ; offset += pageSize) {
    const all = await request(url, token, `/memories?limit=${pageSize}&offset=${offset}`)
    const page = Array.isArray(all.memories) ? all.memories : []
    memories.push(...page)
    if (page.length < pageSize) break
  }
  const norm = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()
  const byText = memories.map((memory) => ({ id: memory.id, text: norm(memory.text) }))

  const missing = []
  const resolved = []
  const coreCases = []
  for (const testCase of cases) {
    if (args.split !== 'all' && testCase.split !== args.split) continue
    const ids = new Set()
    const unresolved = []
    for (const expected of testCase.expectedTexts || []) {
      const needle = norm(expected)
      const found = byText.filter((memory) => memory.text.includes(needle))
      if (!found.length) unresolved.push(expected)
      for (const memory of found) ids.add(memory.id)
    }
    if (unresolved.length) {
      missing.push({ id: testCase.id, query: testCase.query, unresolved })
      continue
    }
    if (testCase.core) {
      coreCases.push({ id: testCase.id, expectedIds: [...ids] })
      continue
    }
    resolved.push({ ...testCase, expectedIds: [...ids] })
  }

  if (missing.length) {
    console.error(JSON.stringify({ ok: false, warning: '部分用例找不到期望文本，已跳过', missing }, null, 2))
  }

  const coreMap = new Map(memories.map((memory) => [memory.id, memory]))
  const coreUncovered = coreCases.filter((testCase) => !testCase.expectedIds.every((id) => coreMap.get(id)?.alwaysRecall))

  const results = {}
  for (const mode of MODES) {
    const rows = []
    for (const testCase of resolved) {
      const started = performance.now()
      const body = await request(url, token, `/search?q=${encodeURIComponent(testCase.query)}&limit=10&mode=${mode}&track=0`)
      const ms = performance.now() - started
      const ids = (body.memories || []).map((memory) => memory.id)
      const rank = ids.findIndex((id) => testCase.expectedIds.includes(id)) + 1
      rows.push({
        id: testCase.id,
        query: testCase.query,
        expectedIds: testCase.expectedIds,
        topIds: ids,
        firstRank: rank || null,
        ms,
      })
    }
    results[mode] = rows
  }

  const summary = {}
  for (const mode of MODES) {
    summary[mode] = {}
    for (const split of ['test', 'holdout']) {
      const rows = results[mode].filter((row) => resolved.find((c) => c.id === row.id)?.split === split)
      if (rows.length) summary[mode][split] = computeMetrics(rows, args.k)
    }
  }

  const report = {
    ok: true,
    generatedAt: new Date().toISOString(),
    service: url,
    memories: memories.length,
    k: args.k,
    core: { cases: coreCases.length, covered: coreCases.length - coreUncovered.length, uncovered: coreUncovered.map((testCase) => testCase.id) },
    missing: missing.length,
    missingCases: missing,
    summary,
    results,
  }
  console.log(JSON.stringify(report, null, 2))
  if (args.out) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true })
    fs.writeFileSync(args.out, JSON.stringify(report, null, 2) + '\n', 'utf8')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('评估失败：' + String(error?.message ?? error))
    process.exit(1)
  })
}
