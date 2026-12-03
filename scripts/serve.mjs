#!/usr/bin/env node
/**
 * memory service 常驻入口（独立进程）
 *
 * 用法：
 *   node scripts/serve.mjs                 # 默认 ~/.dsh/surfcore/memory-v2，端口 3200
 *   node scripts/serve.mjs --port 3106 --dir <目录>
 */
import path from 'node:path'
import os from 'node:os'
import { startMemoryServer } from '../src/server.mjs'

function parseArgs(argv = process.argv.slice(2)) {
  const args = {
    dir: process.env.DSH_MEMORY_DIR || path.join(os.homedir(), '.dsh', 'surfcore', 'memory-v2'),
    port: Number(process.env.DSH_MEMORY_PORT) || 3200,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--dir') args.dir = path.resolve(argv[++i])
    else if (a === '--port') args.port = Number(argv[++i]) || args.port
  }
  return args
}

const args = parseArgs()
const service = await startMemoryServer({ dir: args.dir, port: args.port })

console.log(`[memory] listening ${service.url}`)
console.log(`[memory] dir ${service.dir}`)
console.log(`[memory] token ${service.dir}${path.sep}service.token`)

let closing = false
async function shutdown(signal) {
  if (closing) return
  closing = true
  console.log(`[memory] ${signal}，正在关闭`)
  try {
    await service.close()
  } finally {
    process.exit(0)
  }
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
