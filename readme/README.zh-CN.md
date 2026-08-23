# 📁 TianshangDrop

基于 WebRTC 的浏览器端点对点文件传输工具。无需安装任何应用、无需数据线，打开网页即可在任意设备间传输文件。

[![CI](https://github.com/Tianshang301/TianshangDrop/actions/workflows/ci.yml/badge.svg)](https://github.com/Tianshang301/TianshangDrop/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](../LICENSE)
![Node.js](https://img.shields.io/badge/node-%E2%89%A520-brightgreen?logo=node.js&logoColor=white)

[English](../README.md) | 简体中文

## ✨ 特性

- 🔒 **P2P 直连** — 通过 WebRTC DataChannel 直接传输，服务器永不接触文件数据
- 🛡️ **房间端到端加密（可选）** — 设置房间密码即启用 AES-GCM 加密：文件名、内容、文本全部密文过网，双端校验码比对防密码不一致
- ⏯️ **断点续传** — 接收分片经 OPFS 落盘，连接中断或刷新页面后自动协商续传起点，SHA-256 保证最终一致
- ✅ **SHA-256 完整性校验** — 收发双端流式计算校验和，损坏即被发现并标记
- 📁 **文件夹传输** — 选择或拖拽整个文件夹，目录结构端到端保留
- 📝 **文本同步** — 独立文本通道，接收端自动复制到剪贴板
- 📦 **ZIP 打包下载** — 多个接收文件可一键打包，保留相对路径
- 🚀 **局域网极速** — 直连利用本地带宽，传输速度更快
- 📊 **实时进度** — 接收端确认的真实进度回传
- 📋 **多文件队列** — 支持多选、拖拽、粘贴入队
- 💡 **零配置** — 三步完成：打开网页 → 输入房间号 → 连接
- 📱 **全平台支持** — 任何现代浏览器均可使用（Chrome / Safari / Edge / Firefox）
- 🔌 **PWA** — 可安装到主屏；Service Worker 提供应用外壳离线访问

## 🚀 快速开始

### 环境要求

- Node.js v20+
- 支持 WebRTC 的现代浏览器

### 开发模式运行

```bash
git clone https://github.com/Tianshang301/TianshangDrop.git
cd TianshangDrop
npm install
cp .env.example .env   # 可选：调整 PORT / ICE_SERVERS
npm run dev            # 同时启动信令服务(:3000)与 Vite 开发服务(:5173)
```

两台设备分别打开 `http://localhost:5173`。

### 生产模式运行

```bash
npm run build          # 构建前端 (dist/) 与服务端 bundle
npm start              # 从 http://localhost:3000 提供完整服务
```

用启动日志打印的局域网地址在手机上打开，即刻开始传输。

### 完成第一次传输

1. 手机和电脑连接同一 Wi-Fi
2. 在两个设备上打开应用 URL
3. 输入相同的**房间号**（如 `123456`）
4. 点击"连接" → 开始传输文件！

> 💡 **提示**：无法连接？请检查防火墙是否放行 3000 端口；自动探测失败时页面会展示手动输入服务器 IP 的降级入口。

## ⚙️ 配置

### 环境变量

所有服务端配置均为环境变量（见 `.env.example`）：

| 变量         | 默认值             | 说明                                       |
| ------------ | ------------------ | ------------------------------------------ |
| `PORT`       | `3000`             | HTTP/WebSocket 监听端口                    |
| `HOST`       | `0.0.0.0`          | 监听地址                                   |
| `LOG_LEVEL`  | `info`             | pino 日志级别                              |
| `ICE_SERVERS`| Google 公共 STUN   | JSON 数组；公网传输需配置 TURN             |

TURN 配置示例：

```bash
ICE_SERVERS='[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:turn.example.com:3478","username":"u","credential":"p"}]'
```

前端启动时从 `/api/config` 拉取 ICE 配置；接口不可达时回退到内置 STUN 列表。

### 通过 TURN 实现公网传输

默认仅限局域网。部署内置的 coturn 中继并在 `ICE_SERVERS` 中配置即可：

```bash
# 先修改 deploy/turnserver.conf 中的 static-auth-secret 为随机长字符串，然后：
docker compose -f deploy/docker-compose.coturn.yml up -d
# 再在 TianshangDrop 的 .env 里：
ICE_SERVERS='[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:你的IP:3478","username":"user","credential":"<hmac凭证>"}]'
```

防火墙需放行：`3478/tcp+udp` 与中继端口段 `49160-49200/udp`。凭证生成方式见 `deploy/docker-compose.coturn.yml` 注释。

## 🏛️ 架构

### 技术栈

| 组件       | 技术选型                                  |
| ---------- | ----------------------------------------- |
| 前端       | TypeScript + Vite（无框架）               |
| 状态管理   | 轻量 observable store                     |
| 实时通信   | WebRTC DataChannel                        |
| 信令服务   | Fastify + ws（TypeScript）                |
| 日志       | pino                                      |
| 测试       | Vitest（单元）+ node:test（集成）         |
| CI         | GitHub Actions                            |

### 项目结构

```
tianshangdrop/
├── src/                        # 前端（Vite）
│   ├── main.ts                 # 组装入口
│   ├── config.ts               # 前端共享常量
│   ├── core/                   # 引擎层
│   │   ├── rtc/RtcEngine.ts    #   PeerConnection 与数据通道
│   │   └── file/FileEngine.ts  #   分片 / 流式写盘 / 重组
│   ├── domain/                 # 业务层
│   │   ├── connection/ConnectionService.ts
│   │   └── transfer/TransferService.ts
│   ├── data/                   # 信令客户端、API 客户端
│   ├── state/store.ts          # Observable store
│   └── ui/                     # 连接屏 / 传输屏
├── server/                     # 后端（Fastify + ws + pino）
│   └── src/
│       ├── app.ts              # buildServer() —— 生产与测试共用
│       ├── config.ts           # dotenv 配置
│       ├── http/routes.ts      # 静态资源、/api/ip、/api/config
│       ├── signaling/          # RoomManager（纯逻辑）+ ws 适配层
│       └── index.ts            # 入口
├── shared/protocol.ts          # 前后端共享协议类型与运行时校验
└── .github/workflows/ci.yml    # Lint → Typecheck → Test → Build
```

### 工作原理

```mermaid
sequenceDiagram
    participant A as 设备 A
    participant S as 信令服务器
    participant B as 设备 B

    A->>S: 1. 加入房间
    B->>S: 2. 加入同一房间
    S-->>A: peers / new-peer
    A->>S: 3. Offer (SDP)
    S->>B: 4. 转发 Offer
    B->>S: 5. Answer (SDP)
    S->>A: 6. 转发 Answer
    A->>B: 7. ICE 候选交换（经信令转发）
    A<<->>B: 8. P2P DataChannel 建立
    A->>B: 9. file-start → 二进制分片 → file-end
    B-->>A: progress-update（200ms 间隔）
    B-->>A: file-received
```

信令服务器仅交换连接元数据（SDP/ICE），文件数据通过有序可靠 DataChannel 直接在设备间传输。

协议消息类型统一定义于 [`shared/protocol.ts`](../shared/protocol.ts)，两端共享同一套运行时类型守卫。

## 🧪 开发

### 命令

```bash
npm run lint              # ESLint + Prettier 检查
npm run typecheck         # 前端与服务端两套 tsconfig 的 --noEmit 检查
npm test                  # Vitest 单元测试（数量以运行器实际输出为准）
npm run test:integration  # 针对真实服务器的 WS 集成测试（7 个用例）
node scripts/e2e-transfer-probe.cjs
                          # 双页面真实传输探针（前置：先启动 npm run dev；
                          # 走系统 Edge 通道，无需下载 chromium）
npm run build             # 生产构建（前端 + 服务端 bundle）
```

### 测试说明

集成测试刻意采用**纯顶层脚本**而非测试框架：在本机部分环境下，vitest / node:test 的 worker 上下文中 WebSocket 帧会静默丢失或监听器错过背靠背消息。在把它"简化"回测试框架之前，请先阅读 `server/test/signaling.integration.ts` 头部注释。

工程约定与完整开发计划见 [AGENTS.md](../AGENTS.md) 与 [PLAN.md](../PLAN.md)。

## ❓ 常见问题

**Q: 一直显示"等待配对"？**
A: 确保两设备输入的房间号完全一致，信令服务器正常运行。刷新页面重试。

**Q: 手机和电脑无法连接？**
A: 确认在同一局域网。部分公共 Wi-Fi 会隔离设备，可尝试使用手机热点。

**Q: 大文件传输？**
A: 接收端分片实时写入浏览器私有文件系统（OPFS），完成后点击"下载"由浏览器直接落盘——全程内存占用恒定，无需逐个选择保存位置。OPFS 不可用的环境回退为内存组装。

**Q: 传输中断了怎么办？**
A: 无需操作。重连后自动协商续传起点，只补发缺失部分；接收端刷新页面也不会丢失已收进度（以 SHA-256 校验为准）。

**Q: 房间密码是什么？**
A: 可选的端到端加密口令。两端输入相同密码后，所有数据（含文件名）以 AES-GCM 加密传输，信令服务器与抓包者均不可见明文；连接后页面会显示校验码，两端一致即确认密码相同。二维码仅包含房间号，不含密码。

**Q: 支持互联网远程传输吗？**
A: 见[通过 TURN 实现公网传输](#通过-turn-实现公网传输)。

## 🗺️ 路线图

- ~~**阶段 1**：TypeScript + 分层架构 + 状态管理 + CI~~ ✅
- ~~**阶段 2**：文件夹传输 · SHA-256 校验 · 文本同步 · ZIP 打包 · TURN 部署套件 · PWA 外壳~~ ✅
- **阶段 3**：~~跨刷新断点续传 · 房间 E2EE~~ ✅ · 传输历史（IndexedDB）· 设计系统与深色模式 · i18n · 扫码直连
- **阶段 4**：架构文档 · 部署指南 · 安全审计报告

> 详细状态与验收标准以 [PLAN.md](../PLAN.md) 为准。

## 📄 开源协议

MIT License

## 🤝 贡献

欢迎提交 Issue 和 Pull Request！觉得有用请给个 ⭐！
