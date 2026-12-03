# dsh-memory

SurfCore 的记忆服务。目标是**一个写者、一份记忆流、按需视图**。

- 唯一存储：`memories.jsonl`
- 唯一写者：本服务
- 索引、视图、心情都是派生，可重建
- 外部（桥接 / B站 / 桌宠 / 桌面）只通过接口读写，不碰文件

设计文档见 [`docs/design.md`](docs/design.md)（来自 `surfcore/docs/memory-architecture-v2.md`）。

## 当前进度

- [x] 仓库骨架
- [x] `src/store.mjs`：memories.jsonl 追加、原地更新、原子写、单实例锁
- [ ] HTTP 接口
- [ ] 导入旧数据
- [ ] 索引（夜间整理产出）
- [ ] 心情判断
- [ ] 视图生成

## 测试

```bash
npm test
```
