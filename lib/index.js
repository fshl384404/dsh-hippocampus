// dsh-hippocampus 插件：只做「工具适配」。
//
// 记忆由独立的 memory service（scripts/serve.mjs）持有，插件不读写记忆文件。
// 工具通过本地 HTTP 调用服务；服务不在时返回明确错误，不做本地兜底。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-hippocampus'

export const inject = ['tools']

const DEFAULT_DATA_DIR = path.join(os.homedir(), '.dsh', 'surfcore', 'memory-v2')
const FALLBACK_URL = 'http://127.0.0.1:3200'

function outputShape() {
  return {
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['ok', 'text'],
      properties: { ok: { type: 'boolean' }, text: { type: 'string' } },
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.text || '') }],
  }
}

function serviceAddress(dataDir) {
  let url = FALLBACK_URL
  let token = ''
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'service.url'), 'utf8'))
    if (saved?.url) url = String(saved.url)
  } catch {}
  try {
    token = fs.readFileSync(path.join(dataDir, 'service.token'), 'utf8').trim()
  } catch {}
  return { url: url.replace(/\/+$/, ''), token }
}

async function request(dataDir, pathname) {
  const { url, token } = serviceAddress(dataDir)
  if (!token) throw new Error('记忆服务令牌不存在（服务可能没启动）')
  const res = await fetch(`${url}${pathname}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5000),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body.ok === false) {
    throw new Error(body.error || `记忆服务返回 ${res.status}`)
  }
  return body
}

const timeFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function formatTime(isoText) {
  const ms = Date.parse(String(isoText ?? ''))
  if (!Number.isFinite(ms)) return '时间不明'
  return timeFmt.format(new Date(ms)).replace(/\//g, '-')
}

const SPEAKER = { owner: '主人', self: '她', third: '第三方' }

function formatMemory(memory) {
  const speaker = SPEAKER[memory.speaker] ?? '第三方'
  return `- ${formatTime(memory.saidAt)} ${speaker}：${String(memory.text).replace(/\s+/g, ' ')}`
}

export function apply(ctx, config = {}) {
  const dataDir = String(config.dataDir || process.env.DSH_MEMORY_DIR || DEFAULT_DATA_DIR).trim()

  ctx.inject(['tools'], (toolCtx) => {
    toolCtx.tools.register({
      name: 'memory_search',
      description: '检索记忆（关键词 + 语义）。返回命中的原始记忆，不返回摘要。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '要查的内容' },
          k: { type: 'number', description: '返回条数，默认 8' },
        },
        required: ['query'],
      },
      output: outputShape(),
      execute: async (args) => {
        const query = String(args?.query ?? '').trim()
        if (!query) return { ok: false, text: 'query 不能为空' }
        try {
          const k = Math.min(50, Math.max(1, Number(args?.k) || 8))
          const body = await request(dataDir, `/search?q=${encodeURIComponent(query)}&limit=${k}`)
          const memories = Array.isArray(body.memories) ? body.memories : []
          if (!memories.length) return { ok: true, text: '记忆里没有相关记录。' }
          return { ok: true, text: memories.map(formatMemory).join('\n') }
        } catch (error) {
          return { ok: false, text: '记忆检索失败：' + String(error?.message ?? error) }
        }
      },
    })

    toolCtx.tools.register({
      name: 'memory_read',
      description: '按 id 读一条记忆。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: '记忆 id' } },
        required: ['id'],
      },
      output: outputShape(),
      execute: async (args) => {
        const id = String(args?.id ?? '').trim()
        if (!id) return { ok: false, text: 'id 不能为空' }
        try {
          const body = await request(dataDir, `/memories/${encodeURIComponent(id)}`)
          return { ok: true, text: formatMemory(body.memory) }
        } catch (error) {
          return { ok: false, text: '读取记忆失败：' + String(error?.message ?? error) }
        }
      },
    })

    toolCtx.tools.register({
      name: 'memory_core_read',
      description: '读核心记忆（alwaysRecall 的那些）。',
      parameters: { type: 'object', properties: {}, required: [] },
      output: outputShape(),
      execute: async () => {
        try {
          const memories = []
          const pageSize = 500
          for (let offset = 0; ; offset += pageSize) {
            const body = await request(dataDir, `/memories?limit=${pageSize}&offset=${offset}`)
            const page = Array.isArray(body.memories) ? body.memories : []
            memories.push(...page)
            if (page.length < pageSize) break
          }
          const core = memories.filter((memory) => memory.alwaysRecall)
          if (!core.length) return { ok: true, text: '还没有核心记忆。' }
          return { ok: true, text: core.map(formatMemory).join('\n') }
        } catch (error) {
          return { ok: false, text: '读取核心记忆失败：' + String(error?.message ?? error) }
        }
      },
    })
  })
}
