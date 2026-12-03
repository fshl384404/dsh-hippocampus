import test from 'node:test'
import assert from 'node:assert/strict'
import { computeMetrics, percentile } from '../scripts/eval-retrieval.mjs'

test('percentile：最近秩', () => {
  assert.equal(percentile([10, 20, 30, 40], 50), 20)
  assert.equal(percentile([10, 20, 30, 40], 95), 40)
  assert.equal(percentile([], 50), null)
})

test('computeMetrics：Recall@5 / MRR / top1', () => {
  const rows = [
    { firstRank: 1, ms: 10 },
    { firstRank: 3, ms: 20 },
    { firstRank: null, ms: 30 },
  ]
  const metrics = computeMetrics(rows, 5)
  assert.equal(metrics.cases, 3)
  assert.equal(metrics.recallAt5, 2 / 3)
  assert.equal(metrics.top1, 1 / 3)
  assert.ok(Math.abs(metrics.mrr - (1 + 1 / 3) / 3) < 1e-9)
  assert.equal(metrics.p50, 20)
  assert.equal(metrics.p95, 30)
})
