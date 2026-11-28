# dsh-summary-panel

把一次会话里的提问挑出来，整理成 Markdown 笔记。两个部分，互不依赖：

| 部分 | 是什么 | 依赖 |
|---|---|---|
| `summary-bridge/` | 内核：`bin/cli.js`（list / export / batch / check）+ 两份 skill（`list-questions`、`conclude`）+ hooks | 纯 Node，无宿主依赖 |
| `ui/package/` | DSH Desktop 面板：右栏「总结」页、输入框按钮、后台执行、导出 | DSH Desktop 0.14.x |

删掉面板，`node bin/cli.js` 全部子命令照跑 —— 这是架构判据。

## 能做什么

- **提问索引**：把会话里的提问列成编号表，过滤掉注入的系统块、确认句、斜杠命令本身
- **一键整理**：勾选若干问 → 后台调模型写成一篇（或每问一篇）Markdown，**不进会话上下文**
- **面板详情**：每问的回答时间、产出文件卡片（点击用 DSH 打开 / 点路径复制）、回答的标题大纲
- **定位**：按事件序号跳到会话里那一轮，高亮 3 秒后渐隐（走 Chat 视图的 `loadThrough` + `anchorSeq`，不是文本搜索）
- **模型选择**：跟随当前会话、指定 DSH 已注册的模型，或**自行添加 OpenAI 兼容端点**（地址 / 密钥 / 模型，可拉 `/models`）
- **提示词预设**：精简 / 保留细节 / 只要结论 / 自定义
- **单问字数上限**：超了保留头 70% + 尾 30% 并标注原文长度，避免一条长回答把 prompt 撑爆
- **导出**：Markdown 始终写；可选 DOCX（自研 zip + OOXML，无依赖）与 PDF（走 DSH 自带的 LibreOffice kit，缺了会明确报错而不是写空文件）
- **设置**：主题跟随系统（含浅/深覆盖）、输出目录、整理方式，落 `~/.dsh-summary-panel/settings.json`（跨端口、重启不丢）

## 环境要求

- Node **≥ 22.15**（`.jsonl.zstd` 依赖 `node:zlib` 的 `zstdDecompressSync`；低版本会直接报错）
- 面板需要 DSH Desktop 0.14.x，通过本地工作台通道安装

## 安装（DSH 面板）

```powershell
cd ui\package
pnpm pack                                  # 产出 summary-bridge-panel-<版本>.tgz
# 用 DSH 的本地工作台安装器装这个 tgz（replace: true）
powershell -NoProfile -ExecutionPolicy Bypass -File ..\..\tools\repin.ps1 -Package summary-bridge-panel
# 重启 Harness
```

`repin` 必须跑：安装器只把新版本放进 `profiles\.generations\live\`，不改 profile 里的三处指向，不 repin 重启后加载的仍是旧版。

## 验证

```powershell
node tools\verify.mjs
```

一次跑七段：共享模块漂移 → 内核清单 → 内核测试 → 客户端包加载 → 渲染冒烟 → 详情/设置渲染 → 路由级集成。改完任何东西都跑它。

## 目录

```
summary-bridge/            内核（跨宿主）
  bin/cli.js               list / export / batch / check
  src/{session-log,questions,render}.mjs
  skills/{list-questions,conclude}/SKILL.md
  hooks/{hooks.json,session-start.js,stop.js}
ui/package/                DSH 面板
  dsh/index.js             宿主半边：8 条 /api 路由
  lib/client.js            浏览器半边：全部 UI
  src/                     内核模块副本 + progress / background / providers / custom-llm / export-docx / office-pdf
ui/tools/                  test-client / test-render / test-detail / test-routes
tools/                     verify.mjs（总入口）、repin.ps1、sync-kernel.mjs
docs/                      验收记录、使用说明、状态、交付说明
```

## 已知限制

- 「定位」依赖 Chat 视图的节点结构与 `data-chat-node-key` 属性，属于非公开接口；DSH 升级后可能失效，失效时退回文本扫描
- PDF 导出需要 DSH 自带的 LibreOffice kit（`resources/office-cli.mjs`），其它环境只出 DOCX
- DOCX 只覆盖标题 / 段落 / 列表 / 引用 / 代码块 / 表格；表格按等宽文本行写入，不改列宽
- 面板属于 DSH 的 slot / 私有服务，跨宿主只有内核那一半可复用

## 许可

MIT（见 `LICENSE`）。
