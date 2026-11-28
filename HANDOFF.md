# 交接文档 · summary-bridge / dsh-summary-panel

> 给接手的会话看。读完这份就能继续改，不需要回溯历史。
> 最后更新：2026-11-28 15:05 ｜ 面板 0.6.1 ｜ 内核 0.1.4

---

## 0. 先看这一节（用户口味）

- **只改被要求的东西。** 用户明确说过：「我并没有要求你改，我要求你改你再改。」不要顺手加功能、顺手重构、顺手升版本。
- **不要用「已完成」掩盖未验证。** 这个项目反复出过「装上≠生效」「注册成功≠能渲染」的坑，报告里必须分开写「自证」和「人证」。
- **改动前先看本文件第 5 节的坑**，尤其 `repin` 和「字符串替换改代码」。

---

## 1. 两个产物

| 路径 | 版本 | 是什么 |
|---|---|---|
| `summary-bridge/summary-bridge-0.1.4.tgz` | 0.1.4 | 跨宿主内核：`skills/`、`hooks/`、`bin/cli.js`、`src/`，零宿主依赖 |
| `ui/package/summary-bridge-panel-0.6.1.tgz` | 0.6.1 | DSH 面板：问题列表（含时间/产出文件卡片）、设置、后台执行、六条 `/api` 接口 |

内核**不依赖**面板；删掉面板，`node bin/cli.js` 全部子命令照跑（这是架构判据，规范里写死的）。

---

## 2. 目录与职责

```
dsh-summary-panel/
├─ summary-bridge/                 # 内核（跨宿主）
│  ├─ bin/cli.js                   # list / export / batch / check
│  ├─ src/session-log.mjs          # 多帧 zstd 解码（坑！见 5.4）
│  ├─ src/questions.mjs            # 问题抽取 + 注入块过滤
│  ├─ src/render.mjs               # 标题推导、文件名、合并/分开、批量 prompt
│  ├─ skills/{list-questions,conclude}/SKILL.md
│  ├─ hooks/{hooks.json,session-start.js,stop.js}
│  └─ tools/{check.mjs,test.mjs}
├─ ui/package/                     # DSH 面板（工作台包）
│  ├─ dsh/index.js                 # 宿主半边：8 条 /api 路由
│  ├─ lib/client.js                # 浏览器半边：整个面板 UI
│  ├─ src/                         # 内核模块的同步副本 + progress/background/providers/custom-llm
│  └─ tools/test-client.mjs        # 加载与注册
├─ ui/tools/test-render.mjs        # 渲染冒烟（防黑屏）
├─ ui/tools/test-detail.mjs         # 详情/设置/添加模型 真渲染
├─ ui/tools/test-routes.mjs        # 路由级集成
├─ tools/verify.mjs                # 一条命令跑全部
├─ tools/repin.ps1                 # 装完必须跑（坑！见 5.1）
├─ tools/sync-kernel.mjs           # 内核 → UI 的模块同步
└─ docs/{验收,使用说明,STATUS,DELIVERY}.md
```

---

## 3. 架构与数据流

```
面板（浏览器） ──fetch──> 宿主 8 条 /api 路由 ──> 会话日志(zstd) / ctx.llm / 自建 OpenAI 兼容客户端 / 磁盘
        │
        └─ 输入框 bridge 提供 sessionId，用于「只看当前会话」
```

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/questions` | `?input=` 指定文件 ｜ `?session=` 按会话 ｜ `?list=1` 列候选；每条带 `time/answeredAt/headings/files` |
| GET | `/progress` | 扫 `已存：` 行，带存在性校验 |
| GET | `/tasks` | 后台任务状态（仅内存） |
| GET | `/models` | provider/model 目录（含面板自加的 `custom:true` 组）+ 会话自身模型 |
| GET/POST | `/settings` | 目录/模式/模型，落 `~\.dsh-summary-panel\settings.json` |
| POST | `/run` | 后台跑模型写文件，**不进会话** |
| GET/POST | `/providers` | 面板自加的模型端点（GET 密钥只露尾四位；POST `save`/`delete`） |
| POST | `/provider-models` | 代理请求 `${baseURL}/models`，给「拉取」按钮用（避开 CORS） |

后台执行的四种结局：DSH 注册模型 → 走 `ctx.llm`；面板自加模型 → 走自建 OpenAI 兼容客户端；无模型 → 原文导出（标 `raw-export`/`degraded`）；序号越界 → `failed`。

---

## 4. 验证（每次改完都要跑）

```powershell
cd <项目目录>
node tools\verify.mjs      # 七段：漂移→内核清单→内核测试→客户端加载→渲染冒烟→详情渲染→路由集成
```

单跑与排障：

```powershell
node summary-bridge\tools\check.mjs
node summary-bridge\tools\test.mjs
node ui\tools\test-client.mjs
node ui\tools\test-render.mjs
node ui\tools\test-routes.mjs
node summary-bridge\bin\cli.js list --input <会话日志> --json
```

---

## 5. 五个坑（都真踩过）

### 5.1 装完必须 `repin`，否则重启还是旧版
`install_local_workbench(replace: true)` 只把新版本放进 `profiles\.generations\live\`，**不改 profile 的三处指向**。不 repin，重启加载的永远是第一次装的那版。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\repin.ps1 -Package summary-bridge-panel
```

**这台机器的执行策略是 Restricted**：直接 `powershell -File` 会报「running scripts is disabled」。必须带 `-ExecutionPolicy Bypass`（`pwsh` 不在 PATH，别指望它）。

脚本会自检三处一致；备份写在 `profiles\desktop\package.json.bak-repin-*`。
注意 `dependencies` 与 `pnpm.overrides` **同键名**（一个版本号、一个 `link:`），一条正则通吃会把 override 写坏。

### 5.2 渲染错误会黑屏
0.3.3 漏了一个 `const restored = React.useRef(false)`，面板渲染即抛 `ReferenceError`，整个界面黑掉。
**这就是 `test-render.mjs` 存在的原因**：它真调用每个注册组件。改 UI 后必须跑。

### 5.3 用字符串替换改 JS 极易吃掉整段代码
改 `client.js` 时用 PowerShell `Replace`，锚点不精确会**整段删掉却语法合法**（`node --check` 通过、逻辑没了）。
教训：改完不只查语法，必须跑 `test-render` + 核对关键符号是否还在（`grep` 一下）。
必要时**整份重写**比连续打补丁安全（`dsh/index.js` 已经这样重写过一次）。

### 5.4 会话日志是多帧 zstd
`session.v4.jsonl.zstd` 是**拼接的多个 zstd 帧**，`zstdDecompressSync` 只解第一帧，会静默丢掉 90% 消息。
`src/session-log.mjs` 按魔数切帧处理。别换成 `zstdDecompressSync(buf)` 一把梭。

### 5.5 `localStorage` 跨不过端口变化
DSH 网页壳每次启动换端口，origin 变了 `localStorage` 就是空的。所以设置存宿主侧文件，`localStorage` 只当页面内缓存。

---

## 6. 已知未解决 / 未验证

| 事项 | 状态 | 说明 |
|---|---|---|
| **「定位」按钮** | 自证通过、待人证 | 0.4.3 起走 seq 跳转：`ctx.get('sessions').binding(id).session.loadThrough(seq)` 把历史页拉到覆盖该轮，再从 `uiConversation.binding(id).target('chat')` 的节点里按 `anchorSeq` 找到 `key`，用 `[data-chat-node-key]` 定位 DOM 行；找不到才退回旧的文本扫描。这套是抄 `dsh-synapse` 的「在 DSH 打开」。**真机点击未验证**——插件作用域里能否 `ctx.get('sessions'/'uiConversation')` 还没实测 |
| **真 provider 调用** | 未验证 | 代码里跑的是 stub。凭据文件里有 secret，推测已配置；`/models` 会返回真实目录或空 |
| **任务卡进度回写** | 已实现未目视 | `bg → tasks` 合并逻辑已写，用户截图显示过卡住 10% 的旧版，新版未见 |
| **卸载残留** | 未实测 | 规范第 7 节第 9 条 |
| **Codex / Claude manifest** | 未交付 | 用户第 3 轮决定「只做 DSH」 |
| **`engines.dsh`** | 未声明 | 桌面版 0.14.0 与 `@deepseek-ai/dsh` 0.2.2-rc.1 并存，比较哪个未核实，按规范回退 peerDependencies |

---

## 7. 用户提过但还没做的需求（候选）

- 设置里继续加项：笔记模板、按工作区区分的默认目录、并发上限、token 预算、降级策略、后台任务落盘保留 N 天、提示词覆盖、导出 docx/pdf
- 后台任务记录落盘（现在只存内存，重启即清）

---

## 8. 装 / 升 / 回滚

```powershell
# 装新版
cd ui\package
& "%APPDATA%\dsh-desktop\harness\.desktop-bin\pnpm.cmd" pack
# → 用 install_local_workbench 工具装 <产物路径>，replace: true
powershell -File ..\..\tools\repin.ps1 -Package summary-bridge-panel
# → 提示用户「Harness → 重启 Harness」

# 回滚到某个旧 generation：改 profile 三处指向后重建 node_modules 软链
# 或把 .bak-repin-* 覆盖回 profile\package.json
```

宿主挂载日志：`%USERPROFILE%\.dsh-summary-panel.log`（测试不会写它，靠 `SUMMARY_BRIDGE_TEST=1` 隔离）。

---

## 9. 新会话开场白（可直接粘）

> 接手这个项目（本仓库根目录）。先读根目录 `HANDOFF.md` 和 `docs\验收.md`，再跑 `node tools\verify.mjs` 确认基线全绿。
> 规则：只改我明确要求的东西；改完 UI 必须跑 `test-render.mjs`；装完包必须跑 `tools\repin.ps1` 再让我重启 Harness。
> 当前要改的是：<在这里写具体需求>

---

## 10. 版本线（关键节点）

| 版本 | 变化 |
|---|---|
| 0.1.x | 面板雏形：问题列表、任务卡、指令合成；右栏 tab + 工具条按钮 |
| 0.2.x | 后台执行（宿主调 `ctx.llm`）、模型目录、列表瘦身、conclude 记录、持久化 |
| 0.3.x | 一键执行（去掉「加入任务」）、会话绑定（`?session=`）、浏览文件夹、设置持久化、**黑屏 bug 与其修复** |
| 0.4.x | 去掉会话下拉、每问「定位」、设置页（模型选择）、定位的诊断与 `window.find` 兜底 |
| 0.4.3 | 详情展开重排（提问/回答时间 + 产出文件链接，来自 `已存：` 行与 `write` 调用）；「定位」改为 seq 精确跳转 + `loadThrough` 分页 |
| 0.4.4 | 定位高亮：实心 3 秒 → `outline-color` 1 秒渐变消失；修掉「第二次定位把高亮当成原样式存回去」导致黄框常驻的 bug |
| 0.4.5 | 详情里的文件改成 DSH 那种卡片（类型徽标 + 名/路径 + 大小/字数 + `›`）；无产出时显示「没有输出文件」；新增 `test-detail.mjs`；**修 `API_SETTINGS` 未声明**（设置一直没真正读写宿主） |
| 0.4.6 | 主面板去掉与设置重复的「后台模型」行和「来源」行；整理方式前面加「多选时生效」说明 |
| 0.4.7 | 回答摘要改成标题大纲：只列该篇最浅一级标题（`answerOutline`），没有标题才退回 180 字预览 |
| 0.4.8 | 修设置页「后台模型」下拉被撑成 220px 高（`styles.input` 的 `flex-basis` 在纵向容器里变成了高度） |
| 0.5.0 | 设置页加「自定义模型」：可添加 OpenAI 兼容端点（地址/密钥/模型，可拉 /models），加完直接进下拉；`/run` 走自建客户端。修 `ctx.llm.listProviders()` 返回对象导致下拉只显示 `[object Object](0)`、模型列表为空 |
| 0.5.1 | 下拉选项显式给背景/文字色（原来浅色系统下白底白字看不见）；面板主题改为跟随系统（`prefers-color-scheme` + 设置里可选 跟随系统/浅色/深色，落宿主设置） |
| 0.6.0 | 设置加三项：单问字数上限（`clipAnswer`，超了保留头 70%/尾 30% 并标注）、提示词预设（精简/保留细节/只要结论/自定义）、导出格式（DOCX 自研生成；PDF 走 DSH 自带 LibreOffice kit） |
| 0.6.1 | 去掉「指令预览」文本框与复制按钮（`commandPreview`）；`composeCommand`/`submit` 现为无引用的遗留函数 |
