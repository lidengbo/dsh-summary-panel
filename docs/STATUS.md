# 当前状态（交接用）

更新时间：2026-11-27 23:30

## 一句话

内核完成、面板完成、五条接口通、路由级集成测试通过；**只差一次重启后的目视确认**。

## 产物

| 产物 | 版本 | 体积 | 状态 |
|---|---|---|---|
| `summary-bridge\summary-bridge-0.1.4.tgz` | 0.1.4 | 17.1 KB | 内核：`check` 全过 + 12 项测试全过 |
| `ui\package\summary-bridge-panel-0.2.4.tgz` | 0.2.4 | 13 KB | 已装、已 pin；运行中仍是 0.2.0 |

## 0.2.x 相对 0.1.x 的增量

- **后台执行**：`POST /api/summary-bridge/run`，宿主用 `ctx.llm.stream()` 直接调模型，会话里不产生任何消息；token 仍计费。
- **模型目录**：`GET /api/summary-bridge/models`，面板顶部下拉选 provider/model；目录为空时红字提示。
- **列表瘦身**：每行只留 Q 号 + 问题首行，字数删除，点「详情」原位展开。
- **conclude 记录**：完成的卡不再堆在主区域，折叠进「conclude 记录（N）」，带时间/模式/Q 号/字数/路径。
- **任务持久化**：任务、目录、模式存 localStorage，刷新或重启不丢。
- **会话切换**：`?list=1` 返回 `{path, mtime}`，面板顶部下拉可切换最近 20 份日志（默认最新）。\n- **无模型降级**：provider 解析不到时仍写出文件，标 `raw-export` + `degraded`，来源行注明「原文导出，未调用模型」。\n- **路由级集成测试**：`ui/tools/test-routes.mjs` 从 `apply()` 起验证 5 条路由的路径与方法、后台任务跑通、越界序号失败。

## 证据链

| 层 | 证据 | 自证 |
|---|---|---|
| 内核 CLI | 12 项测试；合并/分开都落盘 | ✅ |
| 内核清单 | `tools/check.mjs` 全部检查通过 | ✅ |
| 宿主路由 | 5 条路径+方法断言；后台任务 done 100%；越界序号 failed | ✅ |
| 客户端包 | `ui/tools/test-client.mjs` 加载+注册 13 行全绿 | ✅ |
| 面板渲染 | 用户确认「右栏弹出面板、列出问题」（0.1.5 时） | ✅（人证） |
| 后台真模型 | `ctx.llm` 用的是 stub，真 provider 未验证 | ❌ |
| 列表瘦身/记录/后台三块 | 0.2.x 新增，尚无人看过 | ❌ |

## 阻塞点

运行中的 Harness 仍加载 0.2.0（15:26 挂载后未重启），磁盘已 pin 0.2.2。一次「Harness → 重启 Harness」即可。

## 维护须知

- **升级本地包必须跑 `tools/repin.ps1`**：`install_local_workbench(replace: true)` 只往 `.generations/live/` 放新版本，不改 profile 的三处指向。
- 共享模块漂移由 `tools/sync-kernel.mjs --check` 拦截；`node tools/verify.mjs` 一次跑完四段。
- 备份：`profiles\desktop\package.json.bak-repin-*`
- 探针包 `dsh-summary-probe`（工作台「探测」）确认完可卸载。
