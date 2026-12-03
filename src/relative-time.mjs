/**
 * 相对时间归一（2026-12-01）
 *
 * 只做一件事：把「明天/昨天/下周五」这类相对说法，按消息发生的时刻换成具体日期。
 * 不判断过期，不做失效，只为以后复述时不把「明天」当成永远有效。
 *
 * 时区固定 Asia/Shanghai；日期用「M月D日」。
 */

const DAY = 24 * 60 * 60 * 1000

function shanghaiParts(ms) {
  const d = new Date(ms + 8 * 60 * 60 * 1000)
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), w: d.getUTCDay() }
}

function fmt(ms) {
  const p = shanghaiParts(ms)
  return `${p.m}月${p.d}日`
}

function shift(ms, days) {
  return ms + days * DAY
}

/** 下周X / 上周X 的偏移：本周一=0 的坐标里算。 */
function weekdayTarget(baseMs, targetWeekday, weekOffset) {
  const p = shanghaiParts(baseMs)
  const mondayBased = (p.w + 6) % 7 // 周一=0 … 周日=6
  const target = (Number(targetWeekday) + 6) % 7
  let delta = target - mondayBased + weekOffset * 7
  return shift(baseMs, delta)
}

const WEEKDAY = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 }

export function normalizeRelativeTime(text, atMs) {
  const raw = String(text ?? '')
  if (!raw) return raw
  const at = Number.isFinite(Number(atMs)) ? Number(atMs) : Date.now()
  let out = raw

  // 先处理「下周X / 上周X / 这周X / 本周X」
  out = out.replace(/(下|上)(?:个)?(?:周|星期)([一二三四五六日天])/g, (m, dir, w) => {
    const target = WEEKDAY[w]
    if (target === undefined) return m
    const offset = dir === '下' ? 1 : (dir === '上' ? -1 : 0)
    return fmt(weekdayTarget(at, target, offset))
  })

  // 再处理单日相对词（长词优先，避免「大后天」被「后天」截断）
  const dayWords = [
    ['大后天', 3], ['大前天', -3],
    ['后天', 2], ['前天', -2],
    ['明天', 1], ['明日', 1], ['昨天', -1], ['昨日', -1],
  ]
  for (const [word, delta] of dayWords) {
    if (!out.includes(word)) continue
    const target = fmt(shift(at, delta))
    out = out.split(word).join(target)
  }
  return out
}

export default normalizeRelativeTime
