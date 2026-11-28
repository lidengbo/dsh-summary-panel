---
name: list-questions
description: 把一个会话里的提问整理成编号表。用户发送 /list 或要求「看看我问过什么」时使用；只做索引，不总结、不评价、不建议下一步。纯操作指令、补充陈述、确认句和斜杠命令本身不纳入。
license: MIT
compatibility: 需要 node ≥20；若会话日志是 .jsonl.zstd，需要 node:zlib 的 zstdDecompressSync（Node 22.15+/23.8+ 提供）。
metadata:
  author: summary-bridge
  version: 0.1.0
---

# /list — 会话提问索引

## 何时用

- 用户只发 `/list`（可带一个过滤词）
- 用户问「我问过什么」「这轮都问了啥」

不要用于：总结内容（用 `conclude`）、复述答案、给出建议。

## 怎么取列表（优先走内核，别手数）

```bash
node bin/cli.js list --input <session.jsonl[.zstd]>            # 表格
node bin/cli.js list --input <session> --json                  # 机读
node bin/cli.js list --latest <sessions-dir>                   # 目录里最新的会话
```

`--json` 每项含 `no / question / answerChars / images / seq`，`no` 就是后续 `conclude` 要用的序号。

拿不到日志路径时，按下面的规则自己从对话里数。

## 纳入与排除

**纳入**：真在问「是什么 / 为什么 / 怎么做 / 能不能 / 有什么区别」的句子。

**排除**：

- 纯操作指令（「存进 obsidian」「换个目录」「开工吧」）
- 补充信息的陈述（「我的笔记在 Obsidian 仓库里」）
- 对上一句的确认（「对」「好」「可以」）
- 斜杠命令本身（`/list`、`/conclude`、`/goal`）

判定：这句话单独拿出来，读的人知道「他想知道某件事」吗？

## 输出格式

```markdown
| # | 问题 |
|---|---|
| Q1 | …… |
```

表格外最多一行统计（`共 6 问`），不加开场白、不加反问。

## 编号与范围

- Q1 起按提问先后；每次**重建**，不追加
- 过滤词命中时保留原 Q 号，不重排；无命中输出空表 + `没有匹配「X」的问题`
- 只覆盖**当前会话**

## 触发写法（按宿主各写一句）

- DSH / Claude：`/list`，或直接说「列一下我问过的」
- Codex：`$list-questions`
