import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { migrate } from '../scripts/migrate-sqlite.mjs'

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-migrate-'))
  const now = Date.now()
  const memories = [
    { id: 'a', text: '明天考试', saidAt: new Date(now).toISOString(), at: new Date(now).toISOString(), speaker: 'owner', authority: 'owner', weight: 70, alwaysRecall: false, kind: 'memory', data: null, conversation: 'private:1' },
    { id: 'b', text: '她叫汐珂', saidAt: new Date(now - 1000).toISOString(), speaker: 'owner', authority: 'owner-explicit', weight: 100, alwaysRecall: true, kind: 'memory', data: { pinned: true }, conversation: '' },
  ]
  fs.writeFileSync(path.join(dir, 'memories.jsonl'), memories.map((m) => JSON.stringify(m)).join('\n') + '\n')
  fs.writeFileSync(path.join(dir, 'tokens.json'), JSON.stringify({ version: 1, tokens: { 考试: ['a'], 汐珂: ['b'] } }))
  fs.writeFileSync(path.join(dir, 'embeddings.jsonl'), JSON.stringify({ memoryId: 'a', model: 'test', vector: [0.1, 0.2, 0.3], at: new Date(now).toISOString() }) + '\n')
  return dir
}

test('迁移：条数、id、文本、tokens、向量、幂等', () => {
  const dir = fixture()
  try {
    const first = migrate({ dir })
    assert.equal(first.ok, true, JSON.stringify(first))
    assert.equal(first.memories.after, 2)
    assert.equal(first.tokens.rows, 2)
    assert.equal(first.embeddings.rows, 1)

    const db = new DatabaseSync(path.join(dir, 'memory.sqlite'))
    try {
      assert.equal(db.prepare('SELECT COUNT(*) c FROM memories').get().c, 2)
      assert.equal(db.prepare('SELECT text FROM memories WHERE id = ?').get('b').text, '她叫汐珂')
      assert.equal(db.prepare('SELECT always_recall FROM memories WHERE id = ?').get('b').always_recall, 1)
      const row = db.prepare('SELECT vector, dim FROM embeddings WHERE memory_id = ?').get('a')
      assert.equal(row.dim, 3)
      const vec = new Float32Array(row.vector.buffer, row.vector.byteOffset, row.vector.byteLength / 4)
      assert.equal(vec.length, 3)
      assert.ok(Math.abs(vec[1] - 0.2) < 1e-6)
    } finally {
      db.close()
    }

    const second = migrate({ dir })
    assert.equal(second.ok, true)
    assert.equal(second.memories.after, 2, '第二次迁移不应重复插入')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('dry-run 不写 DB', () => {
  const dir = fixture()
  try {
    const result = migrate({ dir, dryRun: true })
    assert.equal(result.dryRun, true)
    assert.equal(result.memories, 2)
    assert.equal(fs.existsSync(path.join(dir, 'memory.sqlite')), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
