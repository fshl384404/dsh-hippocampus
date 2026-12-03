# dsh-hippocampus

SurfCore 的记忆服务 + DSH 工具适配器。目标是**一个写者、一份记忆、按需视图**。

- 唯一存储：`memories.jsonl`
- 唯一写者：`scripts/serve.mjs`（独立进程）
- 索引、视图、心情都是派生，可重建
- DSH 插件 `lib/index.js` 只注册 `memory_search` / `memory_read` / `memory_core_read`，不读写记忆文件

设计文档见 [`docs/design.md`](docs/design.md)。

风险登记与分阶段计划：

- [`docs/risk-register.md`](docs/risk-register.md)
- [`docs/roadmap.md`](docs/roadmap.md)

## 运行

```bash
npm install
npm run serve        # 默认 ~/.dsh/surfcore/memory-v2，端口 3200
```

端口 3100–3199 被 Windows 保留，所以用 3200。

## 数据

| 文件 | 作用 |
| --- | --- |
| `memory.sqlite` | 当前主存储（SQLite，P1 起） |
| `backend.txt` | 存储后端开关：`sqlite` / `jsonl` |
| `memories.jsonl` | JSONL 备份；切换后不再自动更新 |
| `index.jsonl` | 每日索引（关键词、摘要） |
| `tokens.json` | 关键词倒排 |
| `embeddings.jsonl` | BGE-small 向量（本地 ONNX） |
| `settings.json` | 可选；遗忘开关与参数，默认关闭 |
| `service.token` / `service.url` | 本地接口发现 |

回滚：`npm run export` 导出 DB 到 JSONL，覆盖 `memories.jsonl`，`backend.txt` 写 `jsonl`。

## 整理

夜间整理只产出索引和当天心情历史，不产出记忆副本。

```bash
npm run consolidate             # 通过服务；服务不在时本地跑
npm run consolidate -- --day 2026-12-03
```

## 检索评估

```bash
npm run eval                    # test + holdout，三种模式
npm run eval -- --split holdout
```

评估集在 `test/eval/cases.json`，基线见 `docs/p2-baseline.md`。

## 遗忘开关（默认关闭）

```bash
npm run preview:forgetting -- --threshold 20
```

在 `settings.json` 写 `forgetting.enabled=true` 后重启服务；详见 `docs/p3-forgetting.md`。

## 测试

```bash
npm test
```
