# 记忆系统分阶段计划

> 2026-12-03 建立；P0 已完成；P1 SQLite 迁移与切换已完成；P2 检索基线已完成；P3 强度/遗忘已实现、默认关闭；P4 中间视图已试验、未采纳；P5 B站读取路径已接、待真实唤醒验证（见 surfcore/docs/cases/2026-12-03-memory-p0.md、...-p1.md、...-p2.md、...-p3.md、...-p4-negative.md、...-p5.md，docs/p2-baseline.md、docs/p3-forgetting.md、docs/p4-negative.md）。原则：一次只切一条垂直切片；行为不变的改动优先；每阶段有验收、回滚、止损。

## 总原则

1. **先稳定，再迁移，再优化**
2. **迁移阶段不改行为**：SQLite 只是换存储，视图、衰减、检索都先不动
3. **新能力默认关闭**：视图、衰减、访问加权都走开关
4. **没有基线不做优化**
5. **超时即停**：一个阶段超出一个工作会话，停下来复盘，不硬推

## 阶段表

| 阶段 | 内容 | 依赖 | 验收 | 回滚 |
| --- | --- | --- | --- | --- |
| P0 | 稳定性与可观测性 | 无 | 失败可见、服务可自愈、无重复写入 | 保留当前代码与快照 |
| P1 | SQLite 迁移（行为不变） | P0 | 条数/内容/查询一致，可回滚 | JSONL + 旧服务 |
| P2 | 检索评估基线 | P1 | 基线指标与评估集冻结 | 不改线上行为 |
| P3 | 强度与遗忘（开关） | P2 | 核心不退化，冷记忆可搜 | 关开关 |
| P4 | 中间视图（开关） | P2/P3 | L1 不低于基线，延迟达标 | 关开关 |
| P5 | B站 接入与旧存储清理 | P1 | B站 读新服务 | 恢复旧路径 |
| P6 | 可选：gist 模型化 / 重排 | P4 | 评估提升且成本可接受 | 关开关 |

## P0 稳定性与可观测性

**目标**：让失败不再静默，让服务不再依赖手动拉起。

范围：

- 视图/搜索失败要计数、记日志、暴露在 `/health`
- 桥接回退旧卡时打点，不再 `catch {}` 无声
- memory service 加入 start-all 的启动顺序与健康检查；DSH 重启后自动恢复
- 写入幂等：客户端生成 id 或 idempotency key，服务端唯一约束
- 删除 `memory-debug.jsonl` 或用正式日志替代
- 单实例锁、端口发现、失败退出路径回归

不做：数据库、视图、衰减、检索调权。

验收：

- 人为停掉 service，桥接日志出现「回退」计数，恢复后自动重连
- DSH 重启后跑一次 start-all 或看门狗，服务自动可用
- outbox 重试同一条不产生重复记忆
- `/health` 有写入失败、视图失败、回退次数

回滚：保留当前 bridge 备份与 service 代码。

时间盒：一个工作会话。

## P1 SQLite 迁移（行为不变）

**目标**：换存储，不改语义。

范围：

- 迁移脚本可重跑、幂等
- 表：`memories`、`memory_tokens`、`embeddings`；预留 `views`、`view_memories`、`base_weight`、`last_access_at`、`access_count`
- 导入后校验：条数、id 集合、抽样文本、tokens、embeddings
- 服务读 DB；JSONL 只做导出/备份
- 备份：迁移前 `.backup` + 原 JSONL 保留

不做：视图检索、衰减、访问加权、B站。

验收：

- 10 个真实查询结果与迁移前一致或差异可解释
- 启动、视图 p95、更新 p95 有前后对比
- 回滚演练：停新服务，恢复 JSONL 版本，能读
- 迁移脚本第二次执行不重复插入

回滚：旧服务 + JSONL 快照。

时间盒：一个工作会话；超时保留双份数据，不切。

## P2 检索评估基线

**目标**：有可重复的尺子。

范围：

- 30 个真实问题 + 10 个 holdout，标期望记忆 id
- 指标：Recall@5、MRR、首条命中率、视图延迟
- 比较：纯关键词、纯向量、当前混合
- 场景：日期、别名、指代、否定、跨会话隔离

不做：改线上检索逻辑。

验收：基线数字冻结，评估脚本可重复跑。

**状态：2026-12-03 已完成。**

- 评估集：30 test + 10 holdout；2 条核心身份记忆不参与搜索指标
- 基线（test，28 条非核心）：keyword R@5 39.3%，vector 60.7%，hybrid 67.9%；hybrid MRR 0.547
- holdout：keyword 70%，vector 80%，hybrid 80%
- 原始结果：`test/eval/baseline-20261203.json`
- 脚本：`npm run eval`
- 隔离：`test/view-isolation.test.mjs`
- 已知限制见 `docs/p2-baseline.md`

时间盒：半个会话。

## P3 强度与遗忘（开关）

**目标**：验证单一强度函数，不分类。

范围：

- `strength = base_weight × 2^(-(now - last_access_at)/半衰期)`
- `alwaysRecall` 不衰减
- 明确检索命中才更新访问；自动注入不算
- 冷线以下不自动进视图，仍可搜索
- 参数从评估集调，不按内容分类

不做：内容分类、删除记忆、视图级衰减。

验收：

- 核心/置顶记忆不退化
- 冷记忆仍能通过 `memory_search` 找回
- 评估集 Recall 不低于基线
- 关闭开关后行为恢复

回滚：关开关，字段保留。

时间盒：一个工作会话。

**状态：2026-12-03 已实现，默认关闭。**

- `src/strength.mjs`：`weight * 2^(-ageDays/30)`；`alwaysRecall` 豁免
- `settings.json`：默认 `enabled:false`，`halfLifeDays:30`，`coldThreshold:10`
- `/search` 与单条 `GET` 才 touch；`/view` 不 touch；评估固定 `track=0`
- 视图过滤冷记忆；`stats.coldExcluded`
- 预览：`npm run preview:forgetting -- --threshold 20`
- 当前 942 条：阈值 10 冷 0，阈值 20 冷 461
- 单测 40/40；P2 基线不变
- 未开启：阈值由用户决定

## P4 中间视图（开关）

**目标**：验证 coarse-to-fine 是否真的更好。

范围：

- L1 视图：时间范围、参与者、关键词、确定性 gist、memoryIds
- 视图级检索；命中后 gist + 少量原文进上下文
- `memory_expand(viewId)` 取原文
- 视图失效：原文更正/删除时重建；原文优先
- 今日未入视图的记忆走 raw 兜底

不做：模型生成 gist（先确定性）、ANN、跨天复杂话题聚类。

验收：

- L1 对比纯 L2：Recall@5 不降，延迟在预算内
- 冲突场景：视图旧说 vs 原文新说，最终回答用原文
- 关闭开关恢复旧路径

回滚：关开关，视图表保留。

时间盒：一个工作会话；评估不达标就停。

**状态：2026-12-03 已试验，未采纳，代码已回退。**

- 方案：按「天 + 会话」聚 L1，top5 视图候选，再跑 hybrid
- 结果：test R@5 67.9%（持平），holdout MRR 0.750→0.670，p50 54→71.5ms
- 结论：分组太粗 + 候选裁剪丢证据；生产无改动
- 记录：`docs/p4-negative.md`
- 下一次若做：改话题/实体聚类，先证明 Recall@5 提升

## P5 B站 接入与旧存储清理

**目标**：消除第二套记忆路径。

范围：

- B站 唤醒前向 service 取视图，不再读旧 `prompt-bili`
- 旧 `memory-card.json`、`memory-inbox.jsonl`、`archive/*.md`、`vector-memory.jsonl`、`dsh-mood` 状态按清单删除或归档
- 删除旧代码路径和临时 debug

验收：B站 唤醒能拿到新记忆；旧文件删除后无引用报错。

回滚：旧文件归档保留到验收后。

时间盒：一个工作会话。

**状态：2026-12-04 读取路径已接；旧记忆卡取消；B站 坏会话已退役；等 DSH 重启验证新会话。**

- `scheduler.promptBili` → `memory-service.refreshView('bili')`；`memory.biliServiceView` 默认 true
- 旧记忆卡：`memoryCard.enabled=false`；bridge 删除旧 prompt/group 回退，只读 service `cachedView`；旧文件冻结
- B站 坏会话：`lastTurnEnd=blocked`；旧 session 已备份到 `_quarantine/bili-session-blocked-20261204-122557/` 并移走
- B站 新见闻 outbox：`src/bili-memory-outbox.js`、`scripts/bili-outbox.mjs`；bridge/watchdog 每 5 分钟 sync+flush；幂等
- 验证：`/view?conversation=bili` 含公开见闻、无 QQ 私聊；outbox pending=0
- 待办：重启 DSH → 新 B站 会话 → 验证 prompt；再归档旧文件
- 桥接当前 DSH 事件流 403，需另查 CLI 连接

## P6 可选优化

只有 P2/P4 证明有效才做：

- 模型生成 gist
- BGE 查询指令
- reranker
- ANN

## 成本护栏

| 项 | 约束 |
| --- | --- |
| 人工 | 每阶段一个工作会话；超时停 |
| 模型调用 | 夜间整理已有预算；gist/重排先算再开 |
| CPU/内存 | embedding 与 TTS 错峰；p95 监控 |
| 存储 | 向量超过 200MB 先转二进制或 DB |
| 维护 | 每阶段结束删临时项，写一句状态 |

## 停止条件

出现任一条，停止推进并复盘：

- P0 验收不过
- 迁移后查询结果出现无法解释的差异
- 评估集 Recall 下降超过 5%
- 视图/回退失败没有可见计数
- 一阶段超过时间盒
- 线上出现记忆串会话或重复写入

## 待定

- 半衰期与冷线具体数值（P3 用评估集定）
- gist 用确定性还是模型（P4 先确定性）
- B站 接入方式（P5 再定）
- 是否保留 `kind` 字段作为角色标记
