# PLAN.md — TianshangDrop 开发计划

> 目标：使 TianshangDrop 达到工程级产品的成熟度（对标 TianshangGuard 的架构、
> 质量与文档水准）。本文件是路线图的唯一权威来源，随进度滚动更新。
> 工程约定见 [AGENTS.md](AGENTS.md)。

## 0. 总览与当前状态

| 阶段 | 内容 | 状态 |
|------|------|------|
| 阶段 1 | 架构重构：TypeScript 全量迁移 + 分层模块化 + 测试/CI 地基 | ✅ 已完成 |
| 阶段 2 | 核心功能扩展：文件夹传输 / SHA-256 校验 / 文本同步 / ZIP / TURN 套件 / PWA 外壳 | ✅ 已完成 |
| 阶段 3 | 可靠性与体验深化：断点续传 / E2EE / 历史 / 设计系统 / i18n / 扫码直连 | 🔶 进行中（P0 两项开工，见 §3） |
| 阶段 4 | 产品化收尾：文档体系 / 部署指南 / 安全审计 / 社区建设 | ⬜ 未开始 |

版本节奏：阶段 1 → v1.0.0，阶段 2 → v1.1.0。每完成一个阶段 minor +1。

## 1. 阶段 1：架构重构 ✅（v1.0.0）

交付物：

- 全仓 TypeScript（strict），前端 Vite + 无框架分层；服务端 Fastify + ws + pino
- 分层：`ui → domain → core/data → shared`（依赖方向强制）
- `shared/protocol.ts` 协议单一来源 + 运行时守卫
- observable store 状态管理；UI 仅订阅渲染
- Vitest 单元测试 + 顶层脚本 WS 集成测试 + GitHub Actions CI
- ESLint + Prettier + husky/lint-staged
- 修复遗留 Bug：静态文件服务、缺失的 `/api/ip`、未声明变量、硬编码 WS 地址
- DataChannel 改为 `ordered: true`（修复乱序重组损坏文件的隐患）

验收标准：验证清单全绿；双浏览器标签页可完成真实传输。

## 2. 阶段 2：核心功能扩展 ✅（v1.1.0）

| 功能 | 实现要点 |
|------|----------|
| 文件夹传输 | `webkitdirectory` 选择 + 拖拽 `webkitGetAsEntry` 递归；`file-start` 增加 `relativePath` |
| SHA-256 完整性 | js-sha256 流式计算（恒定内存）；两端校验，UI ✓/⚠ 徽标，不一致禁止下载 |
| 文本/剪贴板同步 | 独立 `text` 数据通道；Ctrl+Enter 发送；接收端尽力自动复制并标注状态 |
| ZIP 打包下载 | fflate 打包已接收文件，保留相对路径，路径去重 |
| PWA 外壳 | manifest + SVG 图标 + 原生 SW（导航 network-first、哈希资源 cache-first） |
| TURN 部署套件 | `deploy/docker-compose.coturn.yml` + `turnserver.conf` + 凭证生成说明 |

协议变更记录：`FileStartMessage += relativePath?/sha256?`；新增 `TextMessage`；
控制通道数从 1 → 2（progress + text）。

## 3. 阶段 3：可靠性与体验深化（进行中）

优先级从高到低，工作量为一人在无干扰情况下的粗估：

| # | 功能 | 说明 | 优先级 | 状态 |
|---|------|------|--------|------|
| 3.1 | 跨刷新断点续传 | 接收端分片落盘（OPFS）+ 分段长度 ACK + 重连后协商续传起点（细化设计见 §3.1） | P0 | ✅ 已完成 |
| 3.2 | 房间 E2EE（可选） | 房间密码 → PBKDF2 派生密钥 → AES-GCM 加密文件内容与元数据（细化设计见 §3.2） | P0 | ✅ 已完成 |
| 3.3 | 传输历史 | IndexedDB 存储收发记录（文件名/大小/时间/对端），支持搜索与重新下载 | P1 | ⬜ 未开始 |
| 3.4 | 设计系统 | 颜色/间距/圆角 token 化；深色模式（prefers-color-scheme）；微交互动画规范 | P1 | ⬜ 未开始 |
| 3.5 | 扫码直连 | 相机扫码加入房间（jsQR/wasm-barcode）；需 HTTPS 环境 | P2 | ⬜ 未开始 |
| 3.6 | i18n | 抽取 UI 文案为资源表，zh/en 双语，运行时切换 | P2 | ⬜ 未开始 |

### 3.1 跨刷新断点续传 — 细化设计（P0）

现状痛点：`fileId` 每次发送随机生成、接收端磁盘模式依赖 `showSaveFilePicker`
（需用户手势，被动接收常失败回退内存）、连接断开即全部作废。

核心决策：

1. **存储层用 OPFS**：无需用户手势、刷新后保留、全现代浏览器可用。
   目录 `tianshangdrop-resume/<sessionId>/seg-<channelId>` + `meta.json`；
   特性检测失败回退内存模式（沿用风险登记簿既定策略）。
2. **会话标识**：发送端已有发送前全文件 SHA-256 → 直接充当跨刷新稳定的
   `sessionId`；无哈希时回退 `${name}:${size}:${lastModified}`。
3. **ACK 用分段长度而非位图**：每通道 `ordered:true` 且严格顺序追加，
   「分段文件已写字节数」即该通道连续已收前缀，比位图更简单且同样正确。
   （原规划的位图方案与 `resume-offer/resume-accept` 命名据此修订）
4. **顺带修复潜伏 Bug**：现磁盘模式按到达序直写单文件，多通道时会乱序
   损坏（当前 `PARALLEL_CHANNELS=1` 未触发）；改为每通道独立分段后消除。
5. **重哈希**：js-sha256 哈希器状态不可序列化，发生续传的文件在合并完成后
   对最终产物整体重新哈希再比对声明值；未续传保持现有流式路径。

协议新增（单一来源 `shared/protocol.ts`，含守卫）：

- `resume-query { sessionId; name; size; sha256? }` —— 发送端在通道就绪/
  重连后询问接收端已有进度
- `resume-state { sessionId; accepted; segments:[{channelId; startOffset;
  endOffset; receivedBytes}] }` —— 接收端回报各区间续传点；
  `accepted:false` 或区间不匹配 → 发送端从 0 重发并清理远端分段

工作包顺序：① 协议+守卫+单测 → ② 续传数学纯函数 `resumeMath` → ③ OPFS
引擎 `resumeStore`（接口+内存假实现供测试）→ ④ 发送侧协商与中断保持 →
⑤ 接收侧分段追加/合并导出/重哈希 → ⑥ store/UI 续传状态接线。

### 3.2 房间 E2EE — 细化设计（P0）

1. **密钥派生**：`PBKDF2(SHA-256, 密码, salt, 600000)` → AES-GCM-256；
   salt = `SHA-256("tianshangdrop:" + roomId)` 前 16 字节（确定性派生免去
   额外信令协商；预计算弱点记录入威胁模型，阶段 4 再评估随机 salt）。
2. **加密范围**：DataChannel 上的一切——控制 JSON（含文件名）、二进制
   分片、文本消息；信令 SDP/ICE 不加密（建连必需）。信令协议零改动。
3. **帧格式**（纯函数便于单测）：`[1B 版本][12B IV][密文+16B GCM tag]`，
   JSON 控制消息同样封装为加密帧，在 RtcEngine 解密后再走原分发路径。
4. **密码错误检测**：首条消息 GCM 校验失败 → 明确报「房间密码不一致」。
5. **SAS 校验码**：两端展示 `SHA-256(rawKey)` 前 6 位供人工核对同密码。

工作包顺序：① 加解密核心 `src/core/crypto/e2ee.ts`+单测 → ② RtcEngine
通道层封装+解密失败事件 → ③ ConnectionService/main/store 接线 →
④ UI（密码输入/🔒徽标/SAS/错误态；QR 码仍只含房间号）。

阶段验收：断点续传在刷新页面后可恢复 ≥100MB 传输且最终 SHA-256 校验通过；
E2EE 开启时信令侧抓包不可见明文文件名；单测 ≥70 个。

### 阶段 3（P0 部分）协议与实现变更记录

- `FileStartMessage += sessionId? / resumedBytes?`；新增 `ResumeQueryMessage`、
  `ResumeStateMessage`（含深度运行时守卫）。信令协议零改动。
- 新增模块：`src/core/file/resumeMath.ts`（续传点纯函数）、
  `src/core/file/resumeStore.ts`（OPFS 分段存储，接口 + 内存假实现）、
  `src/core/crypto/e2ee.ts`（PBKDF2/AES-GCM + 帧编解码）。
- 接收端持久化改为「每通道独立 OPFS 分段、顺序追加」，顺带修复多通道下
  按到达序直写单文件的乱序损坏隐患；完成产物以 File 懒引用组装 Blob，
  大文件不再整块进内存。原 `showSaveFilePicker` 接收路径移除，
  `savedToDisk` 字段删除（统一为完成后下载）。
- E2EE 覆盖 DataChannel 上一切载荷（控制 JSON/二进制分片/文本）；
  RtcEngine 出站按通道串行化保序，入站解密失败触发明确报错。
- 已知限制：发送端刷新后发送意图丢失（仅接收端持久化）；续传会话目录
  保留至 7 天过期清理；E2EE 盐由房间号确定派生（预计算弱点记录于威胁
  模型，阶段 4 评估随机盐协商）。

### 阶段 3 实测修复记录

1. **入站事件竞态**：DataChannel 事件即发即忘分发，而 file-start 含异步
   OPFS I/O —— 处理完成前到达的分片被静默丢弃。已用 recvChain 串行链
   保序（含回归锁测试）。
2. **通道身份改用 label**：实测浏览器不采纳 createDataChannel 显式 id
   （申请 0/1/2 实际分配 1/3/5），以 channel.id 作分段写入键导致磁盘分段
   恒为空、下载 0 字节。现统一由 label 解析稳定槽位号
   （`channelSlotFromLabel`）。
3. **完成产物物化为内存 Blob**：OPFS 懒引用复合 Blob 经 `<a download>`
   的浏览器下载管线会得到空文件（同页 fetch/arrayBuffer 正常），故合并时
   读入内存 —— 内存峰值等于文件大小（与 v1.1.0 内存模式上限一致），
   流式落盘导出（FS Access API + 用户手势）列为后续优化。

## 4. 阶段 4：产品化收尾（远期）

- 架构文档：Mermaid 组件图 + 时序图（信令/数据通道协议已有基础）
- 部署指南：Docker Compose 一键部署（应用 + coturn）、Nginx 反代与 HTTPS 证书
- 性能基准报告：1GB 局域网传输速度/内存峰值/大目录（500+ 文件）开销
- 安全自审计：威胁模型文档化（信令窥探/MITM/TURN 滥用/XSS），Responsible Disclosure 条款
- 社区：CONTRIBUTING.md、Issue/PR 模板、CHANGELOG 自动化

## 5. 明确不做（Non-Goals）

- 服务端中转文件数据（违背零存储原则）
- 引入前端框架重写（保持无框架轻量实现）
- 公共免费 TURN 服务（成本不可控，只提供自托管套件）
- 大于单文件 2TB 的极端场景优化

## 6. 风险登记簿

| 风险 | 等级 | 缓解 |
|------|------|------|
| 浏览器 WebRTC 兼容差异 | 中 | 保持 Chrome/Edge 优先路径，其余浏览器回退内存模式 |
| TURN 流量成本 | 高 | 只提供自托管；文档强调凭证时效与带宽限制 |
| 大文件内存峰值 | 中 | 流式读写已落地；ZIP 打包仅针对小批量文件，超大集合提示分批 |
| 测试环境 WS 不稳定 | 已解决 | 见 AGENTS.md 第 5.2 条工程决策 |
| 维护者精力 | 高 | 小步快跑，每阶段独立可发布 |

## 7. 复盘机制

- 每完成一个功能项：过一遍 AGENTS.md 第 3 节验证清单
- 每完成一个阶段：更新本文件状态列与两份 README 的特性/路线图，minor 版本 +1
