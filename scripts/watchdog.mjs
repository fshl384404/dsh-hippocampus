#!/usr/bin/env node
/**
 * memory service 看门狗（P0）
 *
 * 每 5 分钟由计划任务调用：
 *   - /health 正常：退出 0
 *   - 端口被占但健康检查失败：只记日志，不杀进程（避免写坏数据）
 *   - 端口没人监听：后台拉起 serve.mjs，等健康检查
 *
 * 日志：~/.dsh/surfcore/state/memory-watchdog.log
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

const DATA_DIR = process.env.DSH_MEMORY_DIR || path.join(os.homedir(), '.dsh', 'surfcore', 'memory-v2')
const STATE_DIR = path.join(os.homedir(), '.dsh', 'surfcore', 'state')
const LOG = path.join(STATE_DIR, 'memory-watchdog.log')
const LOCK = path.join(STATE_DIR, 'memory-watchdog.lock')
const PORT = Number(process.env.DSH_MEMORY_PORT) || 3200
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')

function log(message) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true })
    fs.appendFileSync(LOG, `[${new Date().toISOString()}] ${message}\n`, 'utf8')
  } catch {}
}

function acquireLock() {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true })
    fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' })
    return true
  } catch {
    try {
      const pid = Number(fs.readFileSync(LOCK, 'utf8'))
      if (pid) process.kill(pid, 0)
      return false
    } catch {
      try { fs.unlinkSync(LOCK) } catch {}
      return acquireLock()
    }
  }
}

function releaseLock() {
  try { fs.unlinkSync(LOCK) } catch {}
}

async function health() {
  let url = `http://127.0.0.1:${PORT}`
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'service.url'), 'utf8'))
    if (saved?.url) url = String(saved.url).replace(/\/+$/, '')
  } catch {}
  try {
    const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(3000) })
    const body = await res.json()
    return { ok: res.ok && body?.ok === true, url, body }
  } catch (error) {
    return { ok: false, url, error: String(error?.message ?? error) }
  }
}

function portListening() {
  return new Promise((resolve) => {
    import('node:net').then(({ default: net }) => {
      const socket = net.connect({ host: '127.0.0.1', port: PORT })
      socket.setTimeout(800)
      socket.once('connect', () => { socket.destroy(); resolve(true) })
      socket.once('timeout', () => { socket.destroy(); resolve(false) })
      socket.once('error', () => resolve(false))
    }).catch(() => resolve(false))
  })
}

if (!acquireLock()) {
  process.exit(0)
}

try {
  const first = await health()
  if (first.ok) {
    process.exit(0)
  }

  log(`健康检查失败：${first.error || first.body?.error || 'unknown'} (${first.url})`)
  if (await portListening()) {
    log('端口有进程但健康检查失败，可能是启动中或卡住；看门狗不杀进程，等待人工处理')
    process.exit(1)
  }

  log('端口无人监听，拉起 serve.mjs')
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'serve.mjs'), '--port', String(PORT)], {
    cwd: ROOT,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, DSH_MEMORY_DIR: DATA_DIR, DSH_MEMORY_PORT: String(PORT) },
  })
  child.unref()

  for (let i = 0; i < 15; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const check = await health()
    if (check.ok) {
      log(`服务已恢复：pid=${child.pid}`)
      process.exit(0)
    }
  }
  log(`拉起后 15 秒仍不健康：pid=${child.pid}`)
  process.exit(1)
} finally {
  releaseLock()
}
