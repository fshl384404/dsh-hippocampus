import test from 'node:test'
import assert from 'node:assert/strict'
import { strengthOf, isCold, memoryAgeDays } from '../src/strength.mjs'
import { normalizeSettings, DEFAULT_SETTINGS } from '../src/settings.mjs'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-12-03T12:00:00+08:00')

test('强度：半衰期 30 天，100 分衰减到 50', () => {
  const memory = { weight: 100, saidAt: new Date(NOW - 30 * DAY).toISOString() }
  assert.ok(Math.abs(strengthOf(memory, { now: NOW, halfLifeDays: 30 }) - 50) < 1e-9)
  assert.ok(Math.abs(memoryAgeDays(memory, NOW) - 30) < 1e-9)
})

test('强度：优先用 lastAccessAt，没有才退回 saidAt', () => {
  const memory = {
    weight: 100,
    saidAt: new Date(NOW - 100 * DAY).toISOString(),
    lastAccessAt: new Date(NOW - 10 * DAY).toISOString(),
  }
  assert.ok(Math.abs(memoryAgeDays(memory, NOW) - 10) < 1e-9)
  assert.ok(strengthOf(memory, { now: NOW, halfLifeDays: 30 }) > 50)
})

test('冷记忆：核心豁免；阈值以下才算冷', () => {
  const old = { weight: 20, saidAt: new Date(NOW - 100 * DAY).toISOString() }
  assert.equal(isCold(old, { now: NOW, halfLifeDays: 30, coldThreshold: 10 }), true)
  assert.equal(isCold({ ...old, alwaysRecall: true }, { now: NOW, halfLifeDays: 30, coldThreshold: 10 }), false)
})

test('设置：默认关闭，非法值回退', () => {
  assert.deepEqual(normalizeSettings({}), DEFAULT_SETTINGS)
  const merged = normalizeSettings({ forgetting: { enabled: true, halfLifeDays: 0, coldThreshold: -1 } })
  assert.equal(merged.forgetting.enabled, true)
  assert.equal(merged.forgetting.halfLifeDays, DEFAULT_SETTINGS.forgetting.halfLifeDays)
  assert.equal(merged.forgetting.coldThreshold, DEFAULT_SETTINGS.forgetting.coldThreshold)
})
