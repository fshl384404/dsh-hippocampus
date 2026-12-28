/**
 * 按需视图：从记忆流现算一段提示词文本。
 *
 * 规则：
 *   - 核心记忆（alwaysRecall）永远先带
 *   - 普通记忆按查询相关性 / 时间召回
 *   - 每条都带时间
 *   - 不在视图里制造摘要或事实
 */
import { KIND } from './store.mjs'
import { isCold } from './strength.mjs'

const SPEAKER_LABEL = { owner: '主人', self: '她', third: '第三方' }
const DEFAULT_MAX_CHARS = 2400
const HEADER = '【记忆（已按当前话题检索，优先直接用；缺细节再查 memory_search）】'
function dateHint(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }).formatToParts(now)
  const get = (type) => parts.find((part) => part.type === type)?.value ?? ''
  const y = Number(get('year'))
  const m = Number(get('month'))
  const d = Number(get('day'))
  const names = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
  const idx = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday'))
  if (!Number.isFinite(y) || idx < 0) return ''
  const monday = new Date(Date.UTC(y, m - 1, d - idx))
  const md = `${String(monday.getUTCMonth() + 1).padStart(2, '0')}-${String(monday.getUTCDate()).padStart(2, '0')}`
  return `（今天是 ${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')} ${names[idx]}；本周一为 ${md}。）`
}

const FOOTER = '（时间是先后顺序；同一件事以较新的为准；时间接近或不确定时并列说明，不要当成确定事实。）'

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

function formatLine(memory) {
  const speaker = SPEAKER_LABEL[memory.speaker] ?? '第三方'
  return `- ${formatTime(memory.saidAt)} ${speaker}：${String(memory.text).replace(/\s+/g, ' ')}`
}

function queryTerms(query) {
  const text = String(query ?? '').toLowerCase().trim()
  if (!text) return []
  const terms = new Set()
  for (const part of text.split(/[^\u4e00-\u9fa5a-z0-9]+/)) {
    if (!part) continue
    if (/[\u4e00-\u9fa5]/.test(part)) {
      if (part.length <= 2) terms.add(part)
      else for (let i = 0; i + 2 <= part.length; i += 1) terms.add(part.slice(i, i + 2))
    } else if (part.length >= 3) {
      terms.add(part)
    }
  }
  return [...terms]
}

function scoreMemory(memory, terms) {
  const text = String(memory.text ?? '').toLowerCase()
  let score = 0
  for (const term of terms) if (text.includes(term)) score += 1
  if (score) score += (Number(memory.weight) || 0) / 1000
  return score
}

// R04：她把每句回复也都存进记忆，久了会淹掉主人陈述，甚至把「自己当时说错的话」当成事实召回。
// 自动视图只收「主人 / 第三方」的记忆和 B站公开见闻；她自己的 QQ/桌宠发言仍可用 memory_search 显式查。
function isSelfNoise(memory) {
  if (memory?.speaker !== 'self') return false
  if (memory?.conversation === 'bili') return false
  if (memory?.data?.source === 'bili-memory') return false
  return true
}

export function buildView(store, { conversation = '', query = '', limit = 20, maxChars = DEFAULT_MAX_CHARS, recall = [], forgetting = null } = {}) {
  const all = store.list({ limit: 100000 })
  const forgettingOn = forgetting?.enabled === true
  const cold = (memory) => forgettingOn && isCold(memory, forgetting)
  const core = all
    .filter((m) => m.alwaysRecall)
    .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0))

  let pool = all.filter((m) => !m.alwaysRecall && m.kind !== KIND.MOOD_HISTORY && !isSelfNoise(m) && !cold(m))
  if (conversation) {
    pool = pool.filter((m) => !m.conversation || m.conversation === conversation)
  }

  const recallList = (Array.isArray(recall) ? recall : []).filter((m) => m && !m.alwaysRecall && m.kind !== KIND.MOOD_HISTORY && !isSelfNoise(m) && !cold(m))
  const recallIds = new Set(recallList.map((m) => m.id))
  let rest = pool.filter((m) => !recallIds.has(m.id))

  const terms = queryTerms(query)
  if (terms.length) {
    rest = rest
      .map((m) => ({ memory: m, score: scoreMemory(m, terms) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || Date.parse(b.memory.saidAt) - Date.parse(a.memory.saidAt))
      .map((item) => item.memory)
  } else {
    rest = rest.sort((a, b) => Date.parse(b.saidAt) - Date.parse(a.saidAt))
  }
  pool = [...recallList, ...rest]

  const lines = []
  const ids = []
  let chars = FOOTER.length
  const push = (memory) => {
    const line = formatLine(memory)
    if (chars + line.length + 1 > maxChars) return false
    lines.push(line)
    ids.push(memory.id)
    chars += line.length + 1
    return true
  }

  for (const memory of core) push(memory)
  let count = 0
  for (const memory of pool) {
    if (count >= Math.max(0, limit)) break
    if (!push(memory)) break
    count += 1
  }

  const body = lines.length ? lines.join('\n') : '（暂时没有可用的记忆）'
  return {
    text: `${lines.length ? `${HEADER}\n` : ''}${body}\n\n${FOOTER}${dateHint() ? `\n${dateHint()}` : ''}`,
    memoryIds: ids,
    stats: {
      core: core.length,
      recalled: count,
      chars: body.length + FOOTER.length,
      coldExcluded: forgettingOn
        ? all.filter((m) => !m.alwaysRecall && m.kind !== KIND.MOOD_HISTORY && cold(m)).length
        : 0,
    },
  }
}
