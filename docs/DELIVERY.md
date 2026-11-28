# 交付索引

一句话：**内核 + DSH 面板两个包都已打包、装上、pin 好；界面层只差你重启后看一次。**

## 产物

| 路径 | 版本 | 用途 |
|---|---|---|
| `summary-bridge\summary-bridge-0.1.4.tgz` | 0.1.4 | 跨宿主内核：skills / hooks / CLI，零宿主依赖 |
| `ui\package\summary-bridge-panel-0.2.4.tgz` | 0.2.4 | DSH 面板：问题列表、任务卡、后台执行 |

## 怎么验

```powershell
# 一条命令跑完整套（四段）
node tools\verify.mjs

# 单跑
node summary-bridge\tools\check.mjs        # 清单合规
node summary-bridge\tools\test.mjs         # 12 项功能测试
node ui\tools\test-client.mjs              # 客户端加载与注册
node ui\tools\test-routes.mjs              # 5 条路由 + 后台任务
```

命令行能力（不需要界面）：

```powershell
node summary-bridge\bin\cli.js list   --input <会话日志> --json
node summary-bridge\bin\cli.js export --input <会话日志> --ids 1,3,5 --dir "D:\notes"
node summary-bridge\bin\cli.js batch  --input <会话日志> --tasks tasks.json
```

## 证据在哪

| 内容 | 文件 |
|---|---|
| 规范第 7 节十条验收 | [验收.md](验收.md) |
| 面板怎么用、两种执行方式对照 | [使用说明.md](使用说明.md) |
| 当前进度、阻塞点、维护须知 | [STATUS.md](STATUS.md) |

## 五条接口

| 方法 | 路径 |
|---|---|
| GET | `/api/summary-bridge/questions`（`?list=1` 列会话，`?input=` 指定） |
| GET | `/api/summary-bridge/progress` |
| GET | `/api/summary-bridge/tasks` |
| GET | `/api/summary-bridge/models` |
| POST | `/api/summary-bridge/run` |

## 已自证 / 未自证

**已自证**：内核 12 项测试、清单合规、5 条路由的路径与方法、后台任务跑到 done 并落盘、越界序号落成 failed、客户端包加载与注册、多帧 zstd 解码、`已存：` 三种回报格式解析、桌面存在性校验。

**未自证**（都需要人或真 provider）：
1. 0.2.x 的三块界面（列表瘦身、conclude 记录、后台任务区）——没有目视记录。
2. `ctx.llm` 真 provider 的目录与调用——代码里用的是 stub；凭据文件里有一条 secret 记录，推测 provider 已配置。
3. 任务卡 45%→100% 的渲染——数据链路已闭环（`count` 3→4），渲染未看。

## 维护红线

- 升级本地包**必须**跑 `tools\repin.ps1`：`install_local_workbench(replace:true)` 只往 `.generations/live/` 放新版本，不改 profile 的三处指向，重启后仍是旧版。
- 共享模块由 `tools\sync-kernel.mjs` 单向同步，`--check` 不一致即失败。
- 探针包 `dsh-summary-probe`（工作台「探测」）确认后可卸载。
