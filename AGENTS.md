# AGENTS.md — 开发进度要求与工程约定

> 本文档面向所有在本仓库工作的开发者与 AI 编码代理。开始编码前必读；
> 完成任何改动后必须执行「验证清单」中的全部命令。

## 1. 项目概述

TianshangDrop（原名 AirDrop Web）是基于 WebRTC 的浏览器端 P2P 文件/文本传输工具：
单页前端（TypeScript + Vite，无框架）+ 信令服务器（Fastify + ws + pino）。
文件数据永远不经过服务器，信令只交换 SDP/ICE。

- 语言：全仓 TypeScript（strict），前后端共享协议定义于 `shared/protocol.ts`
- 运行环境：Node.js ≥ 20
- 品牌：**TianshangDrop**（勿再使用 AirDrop Web）

## 2. 常用命令

| 命令 | 作用 |
|------|------|
| `npm run dev` | 并行启动信令服务(:3000) + Vite 开发服务(:5173) |
| `npm run build` | 生产构建：Vite 前端(dist/) + esbuild 服务端 bundle(server/dist/) |
| `npm start` | 构建并以生产模式启动（静态+API+WS 同端口） |
| `npm run typecheck` | 两套 tsconfig 的 `--noEmit` 检查，**必须为 0 错误** |
| `npm run lint` | ESLint + Prettier 检查 |
| `npm run lint:fix` | 自动修复格式/lint 问题 |
| `npm test` | Vitest 单元测试（数量以实际输出为准） |
| `npm run test:integration` | WS 集成测试（顶层脚本形式，退出码即结果） |
| `node scripts/e2e-transfer-probe.cjs` | 双页面真实传输探针（前置：`npm run dev` 已启动；浏览器走系统 Edge 通道，无需下载 chromium） |

## 3. 验证清单（完成任何任务前逐条执行）

```bash
npx tsc --noEmit -p tsconfig.json        # 前端
npx tsc --noEmit -p server/tsconfig.json # 服务端
npx eslint .
npx prettier --check .
npm test
npm run test:integration
npm run build
```

全部通过才算完成。涉及页面行为的改动还应做生产模式冒烟测试：
启动后确认 `/`、`/api/ip`、`/api/config`、`/sw.js`、`/manifest.webmanifest` 均 200。

## 4. 目录结构与分层规则

```
src/        前端（Vite root）
  core/     引擎层：RtcEngine、FileEngine、directoryReader、hashUtils（无 DOM 业务逻辑）
  domain/   业务层：ConnectionService、TransferService、TextService（不碰 DOM）
  data/     信令客户端、HTTP API 客户端
  state/    observable store（唯一状态源）
  ui/       屏幕组件（订阅 store 渲染；事件委托代替内联 onclick）
  public/   PWA 资产（manifest/sw.js/icon），SW 为原生 JS，被 eslint 忽略
server/     后端
  src/app.ts      buildServer() —— 生产入口与集成测试共用
  src/signaling/  RoomManager（纯逻辑可单测）+ ws 适配层
shared/     前后端共享协议类型与运行时守卫（协议改动的唯一入口）
deploy/     coturn TURN 自托管部署物
```

依赖方向：`ui → domain → core/data → shared`。禁止反向引用；禁止 ui 直接操作
RtcEngine/FileEngine。

## 5. 强制工程决策（勿“简化”回旧方案）

1. **DataChannel 必须 `ordered: true`**
   接收端按偏移重组分片，乱序投递会导致文件损坏。历史教训见 TransferService 注释。
2. **WS 集成测试是纯顶层脚本**（`server/test/signaling.integration.ts`），
   不用 vitest / node:test。
   原因：框架的 worker/钩子上下文下，背靠背消息（joined+waiting 连发）会因
   “断言时才临时挂载监听器”而丢失第二帧。必须使用持久消息队列模式收集消息
   （见该文件 `getBuffer`/`expectMessage`）。在改成测试框架前先读文件头注释。
3. **协议类型单一来源**：新增/修改消息一律先改 `shared/protocol.ts`（含运行时
   守卫与 parse 函数），前端服务端不得各自定义结构体。
4. **状态管理**：领域层只调 `store.update()`；UI 只通过 `store.subscribe` 渲染。
   高频进度更新走既有 item 级 DOM 复用逻辑，不要整列表 innerHTML 重建。
5. **完整性校验**：SHA-256 用 js-sha256 流式计算（恒定内存）；接收端逐块喂入
   hasher，磁盘写盘与内存组装两条路径都必须校验。
6. **配置外部化**：ICE servers 经 `.env` 的 `ICE_SERVERS`(JSON) 下发到
   `/api/config`；前端兜底常量放 `src/config.ts`。禁止在前端硬编码新配置。
7. **Service Worker**：改发布产物结构时必须递增 `src/public/sw.js` 的
   `CACHE_VERSION`。
8. **数据通道分段键必须用 label 派生槽位**（`channelSlotFromLabel`），
   禁止用协商的 `RTCDataChannel.id` —— id 跨端不可靠（真实浏览器可能把
   `fileTransfer-0` 协商到 id=1），曾导致接收端恒为 0 字节文件。
   回归测试见 `src/core/rtc/channelSlot.test.ts`。
9. **断点续传分段必须分片对齐截断**：崩溃残留的半截尾块不可信，续传前缀
   向下取整到 CHUNK_SIZE 边界，尾部由发送端重发、`openSegment` 截断自愈；
   OPFS 不可用时回退内存模式并明示“无法跨刷新续传”。
   参见 `src/core/file/resumeStore.ts` 头注释。

## 6. 代码风格

- strict TypeScript；禁用 `any`（eslint error）；未使用变量为 error
- 无分号、单引号、printWidth 100（Prettier 托管，勿手工对齐）
- 注释与 UI 文案用中文；标识符用英文
- 不留调试 console.log（`no-console` 仅放行 warn/error；测试文件除外）
- 提交信息沿用仓库惯例：`refactor:` / `feat:` / `chore:` / `fix:` 前缀

## 7. 本机环境注意事项（Windows / PowerShell 5.1）

- **勿用 `Get-Content`/`Set-Content` 往返读写 UTF-8 源文件**——会 GBK 乱码损坏
  中文注释（已发生过）。改文件一律用编辑工具。
- 删除含超长路径的目录（如旧 dist/win-unpacked）时 `Remove-Item` 会失败，
  先 `robocopy 空目录 目标 /MIR` 再删。
- npm 的 allow-scripts 策略会拦截 postinstall（husky/esbuild）；hooksPath 已
  手动指向 `.husky`，esbuild CLI 可直接使用，无需重装。
- 测试端口冲突时先清理残留 node 进程（`Get-NetTCPConnection -LocalPort <p>`）。

## 8. 新增功能的标准流程

1. 协议先行：`shared/protocol.ts` 加字段/消息 + 类型守卫 + 单测
2. 领域层实现（TransferService/RtcEngine 等），补单元测试（vitest，与源文件同目录）
3. UI 接线：store 订阅渲染，事件委托处理交互
4. 若涉及其它端行为，更新 `server/test/signaling.integration.ts` 场景
5. 更新两份 README（`README.md` 与 `readme/README.zh-CN.md`）的特性/路线图
6. 过一遍第 3 节验证清单
