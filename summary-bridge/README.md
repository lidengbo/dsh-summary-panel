# summary-bridge

把一次会话里的提问整理成 Markdown 笔记：**选择性汇总**（多问合成一篇）与**多篇拆分**，内核零宿主 SDK 依赖。

删除两份宿主 manifest 后，`node bin/cli.js` 仍能跑通全部功能 —— 这是本包的架构判据。

## 它由三部分组成

| 层 | 位置 | 作用 |
|---|---|---|
| 内核 | `src/`、`bin/cli.js` | 读会话日志、抽问题、写 Markdown。只用 `node:` 内置模块 |
| 技能 | `skills/list-questions`、`skills/conclude` | 教 agent 何时用、按什么顺序做 |
| 钩子 | `hooks/` | SessionStart 报告内核位置；Stop 为空实现 |

DSH 侧的图形界面是**另一个包**，可选安装、可整包删除，内核功能不受影响。

## 安装

### DSH

```bash
# 内核（本包）
dsh plugin add ./summary-bridge            # 或已安装后：dsh plugin update summary-bridge
```

### Claude Code

```bash
claude plugin add ./summary-bridge
```

### Codex CLI

```bash
codex plugin add ./summary-bridge
```

> Codex 与 Claude 两条命令在本机**未实测**（本机没有 `codex` CLI；Claude 侧未跑 `claude plugin validate`），见文末「已知未验证项」。

## 配置

| 名称 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `SUMMARY_BRIDGE_HOME` | 环境变量 | 无 | 需要写工作区外路径时显式指定；不设置则只写工作区内 |
| `--input` | CLI 参数 | 无 | 会话日志路径，支持 `.jsonl` 与 `.jsonl.zstd` |
| `--latest` | CLI 参数 | 无 | 目录内最新的会话日志 |
| `--dir` | CLI 参数 | 无 | 输出目录，必须显式给出，不猜默认值 |

## 状态

- **本包不写任何状态目录**：`export` 只写 `--dir` 指定的目录，其余子命令只读。
- 没有需要重置的缓存；如需重来，删除已生成的 `.md` 即可。

## 卸载

```bash
dsh plugin remove summary-bridge
```

需要手动清理的只有两处：`bin/cli.js export` 写出的笔记文件、以及 DSH 插件树里 `summary-bridge` 这一行（`dsh plugin add` 会登记，正常卸载会一并移除）。

## 已知未验证项

1. **`engines.dsh` 未声明**。规范要求填写本机 DSH 版本，但本机同时存在两个版本号（桌面版 `0.14.0`、`@deepseek-ai/dsh` `0.2.2-rc.1`），Plugin Manager 实际比较哪一个未能核实，因此按规范「缺失时回退 peerDependencies」处理，未写死。
2. **Codex 侧装载未验证**：本机无 `codex` CLI。
3. **Claude 侧 `claude plugin validate` 未运行**：仅检查了 manifest 字段。
4. **在线规范未取到**：`https://dshdesktop.com/workbench/docs/development.md` 超时，本次依据 DSH 内置离线副本（版本 2026-10-27）。
5. **DSH 是否会从插件包内自动加载 `skills/`** 未验证；当前实测方式是让 agent 直接调用 `bin/cli.js`。

## 命令速查

```bash
node bin/cli.js check
node bin/cli.js list   --input <session.jsonl.zstd> [--json]
node bin/cli.js export --input <session> --ids 1,3,5 --dir "D:\notes" [--mode split] [--dry-run]
node bin/cli.js batch  --input <session> --tasks tasks.json
node tools/check.mjs
```
