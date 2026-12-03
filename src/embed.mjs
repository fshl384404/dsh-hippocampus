/**
 * 本地 embedding（BGE-small-zh-v1.5，ONNX）
 *
 * 只在 memory service 内调用；模型缓存到仓库 .cache，可由 DSH_MEMORY_CACHE 覆盖。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const MODEL_ID = process.env.DSH_MEMORY_EMBED_MODEL || 'Xenova/bge-small-zh-v1.5'

let extractorPromise = null

async function getExtractor() {
  if (!extractorPromise) {
    extractorPromise = (async () => {
      const { pipeline, env } = await import('@huggingface/transformers')
      env.remoteHost = process.env.HF_ENDPOINT || 'https://hf-mirror.com'
      env.cacheDir = process.env.DSH_MEMORY_CACHE || path.join(ROOT, '.cache')
      return pipeline('feature-extraction', MODEL_ID, { dtype: 'fp32' })
    })()
  }
  return extractorPromise
}

export async function embedTexts(texts) {
  const list = (Array.isArray(texts) ? texts : [texts]).map((text) => String(text ?? ''))
  if (!list.length) return []
  const extractor = await getExtractor()
  const out = await extractor(list, { pooling: 'mean', normalize: true })
  const dim = out.dims[out.dims.length - 1]
  const data = Array.from(out.data)
  const vectors = []
  for (let i = 0; i < data.length; i += dim) vectors.push(data.slice(i, i + dim))
  return vectors
}

export async function embedOne(text) {
  const [vector] = await embedTexts([text])
  return vector
}
