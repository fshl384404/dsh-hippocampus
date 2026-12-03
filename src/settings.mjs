import fs from 'node:fs'
import path from 'node:path'

export const DEFAULT_SETTINGS = Object.freeze({
  forgetting: Object.freeze({
    enabled: false,
    halfLifeDays: 30,
    coldThreshold: 10,
  }),
})

function numberOr(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/** 合并 settings.json；缺省关闭，字段非法时回退默认值。 */
export function normalizeSettings(input = {}) {
  const raw = input?.forgetting && typeof input.forgetting === 'object' ? input.forgetting : {}
  const halfLifeDays = numberOr(raw.halfLifeDays, DEFAULT_SETTINGS.forgetting.halfLifeDays)
  const coldThreshold = numberOr(raw.coldThreshold, DEFAULT_SETTINGS.forgetting.coldThreshold)
  return {
    forgetting: {
      enabled: raw.enabled === true,
      halfLifeDays: halfLifeDays > 0 ? halfLifeDays : DEFAULT_SETTINGS.forgetting.halfLifeDays,
      coldThreshold: coldThreshold >= 0 ? coldThreshold : DEFAULT_SETTINGS.forgetting.coldThreshold,
    },
  }
}

export function loadSettings(dir) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'))
    return normalizeSettings(raw)
  } catch {
    return normalizeSettings(DEFAULT_SETTINGS)
  }
}
