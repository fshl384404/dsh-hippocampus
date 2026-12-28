import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore } from '../src/store.mjs'
import { cosine, loadEmbeddings, saveEmbeddings, searchEmbeddings, embeddingsForModel } from '../src/embeddings.mjs'
import { consolidateAll } from '../src/consolidate.mjs'

test('余弦：相同为 1，正交为 0', () => {
  assert.ok(Math.abs(cosine([1, 2, 3], [1, 2, 3]) - 1) < 1e-9)
  assert.equal(cosine([1, 0], [0, 1]), 0)
})

test('向量检索按相似度排序', () => {
  const map = new Map([
    ['a', { memoryId: 'a', vector: [1, 0, 0] }],
    ['b', { memoryId: 'b', vector: [0, 1, 0] }],
    ['c', { memoryId: 'c', vector: [0.9, 0.1, 0] }],
  ])
  const hits = searchEmbeddings(map, [1, 0, 0], { limit: 3 })
  assert.deepEqual(hits.map((hit) => hit.id), ['a', 'c'])
})

test('整理时用假 embedder 写入向量，检索能命中', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-emb-'))
  const store = await new MemoryStore({ dir }).open()
  try {
    await store.append({ text: '明天十点考试', saidAt: '2026-12-03T08:00:00+08:00' })
    await store.append({ text: '买了两盒方便面', saidAt: '2026-12-03T09:00:00+08:00' })
    const fakeEmbedder = async (texts) => texts.map((text) => [text.includes('考试') ? 1 : 0, text.includes('面') ? 1 : 0, 0.1])
    const result = await consolidateAll(store, { embed: true, embedder: fakeEmbedder })
    assert.equal(result.embedded.added, 2)
    const map = loadEmbeddings(dir)
    assert.equal(map.size, 2)
    const hits = searchEmbeddings(map, [1, 0, 0.1], { limit: 2 })
    assert.equal(store.get(hits[0].id).text, '明天十点考试')
  } finally {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('模型变更：旧模型向量不参与检索，整理时按新模型重嵌入', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-memory-emb-model-'))
  const store = await new MemoryStore({ dir }).open()
  try {
    await store.append({ id: 'm1', text: '旧模型向量', saidAt: '2026-12-03T08:00:00+08:00' })
    const legacy = new Map([['m1', { memoryId: 'm1', model: 'old-model', vector: [1, 0, 0] }]])
    saveEmbeddings(dir, legacy)
    assert.equal(embeddingsForModel(loadEmbeddings(dir), 'new-model').size, 0)
    assert.equal(embeddingsForModel(loadEmbeddings(dir), 'old-model').size, 1)

    const fakeEmbedder = async (texts) => texts.map(() => [0, 1, 0])
    const result = await consolidateAll(store, { embed: true, embedder: fakeEmbedder, embedModel: 'new-model' })
    assert.equal(result.embedded.added, 1)
    assert.equal(loadEmbeddings(dir).get('m1').model, 'new-model')
  } finally {
    store.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
