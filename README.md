# dsh-hippocampus

**定位：SurfCore 的内部记忆组件，不是通用 DSH 记忆插件。** 这个仓库的默认路径、端口、时区、中文分词和 SurfCore 的 QQ/B站/桌宠写入都绑定在一起；发布时只当「绑定 SurfCore」或「设计/灵感参考」介绍。

SurfCore 的记忆服务 + DSH 工具适配器。目标是**一个写者、一份记忆、按需视图**。

> 配套边界：本仓库只放 memory service、DSH 工具适配器、索引/评估和运维脚本。SurfCore 侧的接入改动（QQ 唤醒的日期保留、常驻 systemPrompt 核心层、会话滚动配置、桥接/桌宠写入逻辑等）在 SurfCore 工作区里，不在这个仓库；文档只声称本仓库能独立验证的部分。

- 当前主存储：`memory.sqlite`（SQLite WAL）；`memories.jsonl` 是导出/回滚备份（`npm run export`），切换后端看 `backend.txt`
- 唯一写者：`scripts/serve.mjs`（独立进程，端口默认 3200）
- `lib/index.js` 是 DSH 工具适配器，只注册 `memory_search` / `memory_read` / `memory_core_read`，**不负责启动服务**
- 索引、视图、心情、向量都是派生，可重建
- 服务由 SurfCore 的启动/看门狗（`scripts/watchdog.mjs`，Windows 计划任务）拉起；单独装这个 npm 包不会自动起服务

设计文档见 [`docs/design.md`](docs/design.md)（历史设计，当前主存储已迁 SQLite）。

风险登记与分阶段计划：

- [`docs/risk-register.md`](docs/risk-register.md)
- [`docs/roadmap.md`](docs/roadmap.md)

## 运行（SurfCore 内部）

```bash
npm install
npm run serve        # 默认 ~/.dsh/surfcore/memory-v2，端口 3200
```

一般不需要手动起；SurfCore 的 `start-all` / 看门狗会拉起。端口 3100–3199 被 Windows 保留，所以用 3200。数据目录可用 `DSH_MEMORY_DIR` 或 `--dir` 覆盖；端口用 `--port` / `DSH_MEMORY_PORT`。

## 记忆注入约定

- QQ/桌宠自动视图只带「主人 / 第三方」记忆和 B站公开见闻；她自己的 QQ/桌宠发言仍存库，但默认不自动进视图（防止自我发言膨胀覆盖事实），需要时用 `memory_search` 显式查。
- QQ 的常驻人格/身份/核心记忆走 SurfCore 的 DSH systemPrompt 段（`plugins/surfcore/lib/core-prompt.js`），不是本仓库插件注册的。
- 每次唤醒的按话题视图由 SurfCore bridge 调 `/view` 后渲染，保留日期；不要在渲染层剥掉时间（见 `../surfcore/docs/cases/2026-12-28-recall-date.md`）。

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

## 纠正错误记忆

```bash
npm run forget -- --id <memory-id>
```

先把该条完整记录追加备份到 `~/.dsh/surfcore/backups/memory-forgotten.jsonl`，再调服务的 `DELETE /memories/:id`；服务会同步清掉 `tokens.json` / `embeddings.jsonl` 里的旧 id（视图是现算的，不存）。默认备份路径可用 `DSH_MEMORY_FORGOTTEN` 或 `--out` 覆盖。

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
