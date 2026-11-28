# summary-bridge-panel

DSH 侧的可视化外壳：把当前会话的提问列出来、勾选、分任务，然后合成 `/conclude` 指令交给 agent 执行。

内核（读日志、抽问题、写 Markdown）在另一个包里：`summary-bridge`。本包只是界面 + 一个只读接口，删掉它内核功能不受影响。

## 它做了什么

| 区域 | 行为 |
|---|---|
| 问题列表 | `GET /api/summary-bridge/questions` 返回编号问题，勾选决定要总结哪几条 |
| 模式 | 合并成一篇 / 分开成多篇 |
| 输出目录 | 必须显式填写，空目录不允许提交 |
| 任务 | 每次「加入任务」生成一张卡片；「执行」把它们合成一条指令塞进会话输入框并发送 |
| 执行 | 由 agent 按 `conclude` skill 写入文件，面板不直接写盘 |

## 接口

```
GET /api/summary-bridge/questions            最新会话日志
GET /api/summary-bridge/questions?input=<路径>  指定日志
GET /api/summary-bridge/questions?list=1     候选日志列表
```

环境变量 `SUMMARY_BRIDGE_SESSIONS` 可覆盖会话日志根目录（默认 `%APPDATA%\dsh-desktop\harness\sessions`）。

## 安装 / 卸载

```bash
# 作为工作台包安装（Plugin Manager / install_local_workbench）
dsh plugin add ./dsh-summary-panel-0.1.0.tgz
dsh plugin remove summary-bridge-panel
```

## 已知限制

- 面板**不写文件**：写盘由 agent 完成，面板只负责合成指令。这是有意的——渲染进程没有文件系统。
- 进度条是**阶段进度**，不是 token 级真实进度。
- 工具条「总结」按钮只在右栏 tab 可用时才有反应；否则请用工作台面板。
- 目录选择目前是手填，尚未接入宿主目录选择器。
