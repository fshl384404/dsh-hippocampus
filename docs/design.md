# 记忆架构 v2：一个写者、一份记忆、索引与心情

> 状态更新（2026-12-28）：这是 2026-12-03 的历史设计稿。当前主存储已迁到 `memory.sqlite`（P1），`memories.jsonl` 用作导出备份；其余「一个写者、一份记忆、按需视图」的边界仍成立。实际运行与 SurfCore 内部约定见仓库根 README。

> 2026-12-03 讨论定稿。只写方案，不改代码。

## 1. 唯一写者

**memory service** 是记忆目录的唯一写者。

- 桥接、B站、桌宠、桌面：只发请求，不写文件
- 整理、情绪、索引：都是 service 内部任务
- 外部只通过接口读写：`append`、`update`、`view`、`search`、`consolidate`

## 2. 存储

```
<memory>/
  memories.jsonl     唯一记忆流（追加 + 原地更新）
  index.jsonl        夜间整理产出的索引（可重建）
  service.lock       单实例锁
```

- `memories.jsonl` 是唯一源
- `index.jsonl` 是派生索引，删了可重建
- 不再有 inbox / card / full / archive / prompt 文件 / vector 文件

## 3. 记忆条目

| 字段 | 说明 |
| --- | --- |
| id | service 生成，对外用于引用 |
| text | 记忆内容，相对时间已换绝对日期 |
| saidAt | 这句话什么时候说的 |
| at | 说的是什么时候的事；空则按 saidAt |
| speaker | 主人 / 她 / 第三方 |
| authority | 主人明确更正 > 主人陈述 > 第三方 > 模型推断 |
| weight | 调用权重 |
| alwaysRecall | 核心记忆；每轮必带，不常规衰减 |
| kind | 普通 / 心情 / 心情历史（可选） |

## 4. 索引（夜间整理产出）

夜间整理保留，只产出索引，不产出记忆。

```json
{
  "id": "idx_2026-12-03",
  "date": "2026-12-03",
  "rangeStart": "...",
  "rangeEnd": "...",
  "memoryIds": ["..."],
  "keywords": ["..."],
  "summary": "一句话",
  "embedding": [0.1, 0.2]
}
```

- 语义检索走索引，命中后返回 `memoryIds`
- 视图只放记忆，不放索引
- 索引可全量重建
- 生成索引的模型调用属于 service 内部，不新增写者

## 5. 心情

### 当前心情

- 一条 `alwaysRecall` 的记忆：`kind = mood`
- 原地更新，不追加历史
- 桥接通过 service 读，决定音色/语气
- 夜间整理时由 worker 更新

### 当天心情历史

- 夜间整理额外写一条低权重记忆：`kind = mood-history`
- 内容：日期 + 一句心情描述（可带少量维度）
- 不参与每轮注入，只可检索
- 一天一条，用于「那天什么心情」

### 原来的 dsh-mood

- 状态文件退役
- 插件保留只读 UI，或整体下线
- 桥接不再读 `dsh-mood/qq.json`

## 6. 删除清单

| 删除 | 去向 |
| --- | --- |
| `memory-inbox.jsonl` | 桥接直接调 service |
| `memory-card.json` / `-full.jsonl` | 并入 `memories.jsonl` |
| `archive/*.md` 作为记忆 | 改为索引；人类可读页按需生成，不存 |
| `memory-card-prompt-*.md` | 视图按需返回，内存缓存 |
| `vector-memory.jsonl` 等向量文件 | 并入 `index.jsonl` 的 embedding |
| `memory_write` 工具 | 删除 |
| recall 队列 | 删除 |
| `core.json` | 改为 `alwaysRecall` 记忆 |
| `dsh-mood` 状态文件 | 改为心情记忆 |
| 夜间摘要写 prompt md | 改为写索引 + 心情历史 |

## 7. 迁移顺序

1. **冻结**：画写者矩阵，禁止新增写文件的地方
2. **立 service**：surfcore 插件内实现接口与单实例锁
3. **桥接切换**：先双读（旧文件 + service），确认视图一致
4. **整理收编**：整理脚本改为调 service 的 consolidate，输出索引 + 心情历史
5. **hippocampus 收编**：`memory_search` 改走 service 索引，删除它的 archive 写入
6. **情绪收编**：写当前心情记忆；桥接改读 service；dsh-mood 下线或只读
7. **删旧文件**：备份后删除；保留 `memories.jsonl` + `index.jsonl`
8. **升级演练**：模拟 DSH 升级，验证插件重装、契约自检、索引重建

## 8. 冲突与宿主边界

- 只用一个插件写记忆目录
- 工具名、提示词段 id 带前缀；重名直接报错
- 不写 DSH 会话文件；压缩归宿主
- 端口用发现文件 + 单实例锁
- 功能不补 `app.asar`；升级后跑契约自检

## 9. 未决

- embedding 用哪个模型、是否本地
- 心情维度保留多少（10 维 or 4 维）
- 索引摘要的长度与重建频率
