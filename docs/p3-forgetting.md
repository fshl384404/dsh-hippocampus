# P3 强度与遗忘（默认关闭）

## 目的

验证一条强度函数能不能承担“淡出”，而不是先给记忆分类。

## 设计

只有一个函数：

```text
strength = base_weight × 2^(-ageDays / halfLifeDays)
ageDays = now - lastAccessAt（没有访问记录时退回 saidAt）
```

- `base_weight` 就是原来的 `weight`；来源（主人 vs 模型）只是初始权重，不单独建层。
- `alwaysRecall` 不参与冷记忆判断。
- 冷记忆 = `strength < coldThreshold`；不持久化 `cold`，每次视图现算。
- 冷记忆**仍然可搜到**；只是不进入自动注入的视图。
- 只有显式检索才更新 `lastAccessAt` / `accessCount`：`/search` 和 `GET /memories/:id`。
- 自动视图 `/view` 不记录访问。
- 评估脚本固定 `track=0`，不会因为跑基线而改变记忆强度。

## 开关

`<memory-v2>/settings.json`：

```json
{
  "forgetting": {
    "enabled": true,
    "halfLifeDays": 30,
    "coldThreshold": 10
  }
}
```

默认（文件不存在）：

```json
{
  "forgetting": {
    "enabled": false,
    "halfLifeDays": 30,
    "coldThreshold": 10
  }
}
```

改完要重启 memory service；`/health` 会回显当前 `forgetting` 配置。

## 操作

先预览影响（只读）：

```bash
npm run preview:forgetting
npm run preview:forgetting -- --threshold 20
```

当前 942 条、半衰期 30 天：

| 阈值 | 冷记忆 | 暖记忆 |
| ---: | ---: | ---: |
| 10（默认） | 0 | 942 |
| 20 | 461 | 481 |

也就是说默认阈值现在不会隐藏任何东西；阈值 20 会隐藏近一半（主要是模型权重 20 的旧记忆）。这是策略选择，不该由代码替用户决定。

开启：

1. 写 `settings.json`，`enabled: true`
2. 重启 service
3. `/health` 确认 `forgetting.enabled=true`
4. `/view` 的 `stats.coldExcluded` 应大于 0（如果阈值选得够高）
5. `/search` 仍能搜到冷记忆；返回 `tracked` > 0

回滚：

1. `settings.json` 改 `enabled: false`，或删掉文件
2. 重启 service
3. 视图恢复包含全部记忆；访问字段保留，不影响行为

## 验证

- 单测：40/40，覆盖强度衰减、核心豁免、冷记忆不进视图、冷记忆可搜、显式检索才记访问、SQLite touch、重开持久化。
- P2 基线在 P3 代码上复跑，指标不变：hybrid test R@5 67.9%，holdout 80%。
- 真实 SQLite 副本、阈值 20：`/view` 的 `stats.coldExcluded` = 455（核心 3 条始终保留）。
- 默认关闭时，视图与 P2 完全一致。

## 取舍

- 方案 A：按内容分类决定遗忘。否决：用户明确不要分类，且分类边界不可维护。
- 方案 B：单一强度函数，来源只作为初始权重（本方案）。可解释、可调、可回滚。
- 方案 C：后台定时扫全库写 `cold`。暂不做：942 条现算足够；持久化会引入“状态和记忆不同步”。

## 残余

- 每次视图现算全量，O(n)；记忆到几万条再考虑缓存/索引。
- 没有后台 aging 任务；强度是查询时算的。
- `cold` 列仍未使用；冷状态不持久化。
- 访问只在 `/search` 和单个 `GET` 时更新；`/view` 不更新。
- 评估集固定 `track=0`；生产检索会改变访问时间，基线复跑不再完全等价。
- `lastAccessAt` 迁移前为 null，强度退回 `saidAt`；旧记忆的“最后一次访问”不可考。
- JSONL 后端也支持 touch，但会重写整个文件；生产已切 SQLite。
