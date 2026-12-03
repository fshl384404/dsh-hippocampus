/**
 * 强度：单一衰减函数，不按内容分类。
 *
 * strength = base_weight * 2^(-ageDays / halfLifeDays)
 * age 从 last_access_at 起算；没有访问记录时退回 saidAt。
 * alwaysRecall 不参与冷记忆判断。
 */
const DAY_MS = 24 * 60 * 60 * 1000

function timeOf(value) {
  const ms = Date.parse(String(value ?? ''))
  return Number.isFinite(ms) ? ms : null
}

export function memoryAgeDays(memory, now = Date.now()) {
  const last = timeOf(memory?.lastAccessAt) ?? timeOf(memory?.saidAt) ?? timeOf(memory?.createdAt)
  if (last === null) return 0
  return Math.max(0, (now - last) / DAY_MS)
}

export function strengthOf(memory, { now = Date.now(), halfLifeDays = 30 } = {}) {
  const base = Number(memory?.weight)
  if (!Number.isFinite(base) || base <= 0) return 0
  const life = Number(halfLifeDays)
  if (!Number.isFinite(life) || life <= 0) throw new Error('halfLifeDays 必须大于 0')
  const age = memoryAgeDays(memory, now)
  return base * Math.pow(2, -age / life)
}

export function isCold(memory, { now = Date.now(), halfLifeDays = 30, coldThreshold = 10 } = {}) {
  if (!memory || memory.alwaysRecall) return false
  return strengthOf(memory, { now, halfLifeDays }) < Number(coldThreshold)
}
