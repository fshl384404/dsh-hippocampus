/**
 * 心情：四维（愉悦 / 能量 / 压力 / 亲近）
 *
 * 判断程序无状态：只读文本和当前心情，给出有界增量。
 * 真正写记忆的是 store；这里只算。
 */
import { KIND, AUTHORITY } from './store.mjs'

export const DIM_KEYS = ['pleasure', 'energy', 'tension', 'closeness']
export const DIM_LABEL = { pleasure: '愉悦', energy: '能量', tension: '压力', closeness: '亲近' }
export const DEFAULT_DIMS = Object.freeze({ pleasure: 0.55, energy: 0.5, tension: 0.25, closeness: 0.55 })

const MAX_STEP = 0.12

const LEXICON = [
  { re: /开心|高兴|笑|好玩|好吃|太好了|舒服|安心/, delta: { pleasure: 0.08, energy: 0.03 } },
  { re: /难过|委屈|哭|失望|伤心|低落/, delta: { pleasure: -0.1, tension: 0.03 } },
  { re: /生气|烦|讨厌|气死|滚|闭嘴/, delta: { pleasure: -0.08, tension: 0.08 } },
  { re: /累|困|没力气|熬夜|撑不住/, delta: { energy: -0.1, tension: 0.02 } },
  { re: /兴奋|期待|冲|出去玩|走|开黑|放假/, delta: { energy: 0.1, pleasure: 0.03 } },
  { re: /考试|作业|deadline|来不及|压力|紧张|怕/, delta: { tension: 0.1, pleasure: -0.04 } },
  { re: /想你|抱|陪我|亲|贴贴|喜欢你/, delta: { closeness: 0.08, pleasure: 0.03 } },
  { re: /别烦|走开|不理|讨厌你|烦人/, delta: { closeness: -0.1, tension: 0.05 } },
  { re: /没事|还好|睡了|晚安|安静/, delta: { tension: -0.06, energy: -0.02 } },
]

const clamp01 = (n) => Math.max(0, Math.min(1, n))

export function describeDims(dims) {
  if (dims.tension >= 0.6) return '紧张'
  if (dims.pleasure <= 0.4 && dims.energy <= 0.45) return '低落'
  if (dims.energy <= 0.4) return '疲惫'
  if (dims.pleasure >= 0.65 && dims.energy >= 0.6) return '开心'
  return '平静'
}

/** 从一句话算心情增量；返回 dims 与一点解释，不写任何东西。 */
export function judgeMood(text, current = DEFAULT_DIMS) {
  const content = String(text ?? '')
  const delta = { pleasure: 0, energy: 0, tension: 0, closeness: 0 }
  const hits = []
  for (const rule of LEXICON) {
    if (!rule.re.test(content)) continue
    hits.push(rule.re.source)
    for (const key of DIM_KEYS) delta[key] += rule.delta[key] ?? 0
  }
  const next = {}
  for (const key of DIM_KEYS) {
    const step = Math.max(-MAX_STEP, Math.min(MAX_STEP, delta[key]))
    next[key] = clamp01((Number(current[key]) || 0) + step)
  }
  return { dims: next, delta, hits }
}

export function moodText(dims) {
  const parts = DIM_KEYS.map((key) => `${DIM_LABEL[key]} ${dims[key].toFixed(2)}`)
  return `当前心情：${parts.join('，')}（${describeDims(dims)}）`
}

/** 把一次判断应用到当前心情记忆；没有就创建。返回更新后的记忆。 */
export async function applyMoodTurn(store, text, { now = Date.now() } = {}) {
  const existing = store.list({ kind: KIND.MOOD, limit: 10 })[0] ?? null
  const current = existing?.data?.dims ?? DEFAULT_DIMS
  const judged = judgeMood(text, current)
  const patch = {
    text: moodText(judged.dims),
    data: { dims: judged.dims },
    saidAt: new Date(now).toISOString(),
    alwaysRecall: true,
  }
  if (existing) {
    const updated = await store.update(existing.id, patch)
    return { memory: updated, ...judged }
  }
  const created = await store.append({
    ...patch,
    speaker: 'self',
    authority: AUTHORITY.MODEL,
    kind: KIND.MOOD,
    weight: 100,
  })
  return { memory: created, ...judged }
}
