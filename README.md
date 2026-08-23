# 📁 TianshangDrop

A browser-based, peer-to-peer file transfer tool powered by WebRTC. Transfer files between any devices — no apps, no cables, just open and share.

[![CI](https://github.com/Tianshang301/TianshangDrop/actions/workflows/ci.yml/badge.svg)](https://github.com/Tianshang301/TianshangDrop/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Node.js](https://img.shields.io/badge/node-%E2%89%A520-brightgreen?logo=node.js&logoColor=white)

English | [简体中文](readme/README.zh-CN.md)

## ✨ Features

- 🔒 **P2P Encrypted** — Files transfer directly between devices via WebRTC DataChannel; the server never sees file data
- 🛡️ **Optional Room E2EE** — Set a room password to enable AES-GCM end-to-end encryption: filenames, contents and texts all travel encrypted, with a matching-code check on both ends
- ⏯️ **Resumable Transfers** — Received chunks persist via OPFS; after a disconnect or page reload, transfers resume automatically from the negotiated offset, verified by SHA-256
- ✅ **SHA-256 Integrity** — Streaming checksum computed on both ends; corruption is detected and flagged
- 📁 **Folder Transfer** — Pick or drag a whole folder; directory structure is preserved end-to-end
- 📝 **Text Sync** — Dedicated text channel with auto-copy-to-clipboard on the receiving device
- 📦 **ZIP Bulk Download** — Received files can be packed into a single ZIP preserving paths
- 🚀 **LAN Speed** — Direct connection utilizes full local bandwidth
- 📊 **Live Progress** — Real-time receiver-confirmed progress reporting
- 📋 **Multi-file Queue** — Queue multiple files, drag & drop or paste
- 💡 **Zero Setup** — 3 steps: open page → enter room code → connect
- 📱 **Works Everywhere** — Any modern browser (Chrome, Safari, Edge, Firefox)
- 🔌 **PWA** — Installable; app shell served offline via Service Worker

## 🚀 Getting Started

### Requirements

- Node.js v20+
- Modern browser with WebRTC support

### Run in Development

```bash
git clone https://github.com/Tianshang301/TianshangDrop.git
cd TianshangDrop
npm install
cp .env.example .env   # optional: adjust PORT / ICE_SERVERS
npm run dev            # runs signaling server (:3000) + vite dev server (:5173)
```

Open `http://localhost:5173` on both devices.

### Run in Production

```bash
npm run build          # builds frontend (dist/) + server bundle
npm start              # serves everything from http://localhost:3000
```

Open the LAN URL printed at startup on your phone and start transferring.

### Make Your First Transfer

1. Connect phone and computer to the same Wi-Fi
2. Open the app URL on both devices
3. Enter the same **room code** on both (e.g., `123456`)
4. Click "Connect" → transfer files!

> 💡 **Tip**: Can't connect? Check firewall settings for port 3000, or use the manual server IP fallback shown when auto-detection fails.

## ⚙️ Configuration

### Environment Variables

All server settings are environment variables (see `.env.example`):

| Variable      | Default            | Description                                |
|---------------|--------------------|--------------------------------------------|
| `PORT`        | `3000`             | HTTP/WebSocket listen port                 |
| `HOST`        | `0.0.0.0`          | Listen address                             |
| `LOG_LEVEL`   | `info`             | pino log level                             |
| `ICE_SERVERS` | Google public STUN | JSON array; add TURN for internet transfer |

Example with TURN:

```bash
ICE_SERVERS='[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:turn.example.com:3478","username":"u","credential":"p"}]'
```

The frontend fetches ICE servers from `/api/config` at startup, falling back to built-in STUN defaults if unreachable.

### Internet Transfers via TURN

LAN by default. Deploy the bundled coturn relay and point `ICE_SERVERS` at it:

```bash
# edit deploy/turnserver.conf (set a random static-auth-secret), then:
docker compose -f deploy/docker-compose.coturn.yml up -d
# then in .env of TianshangDrop:
ICE_SERVERS='[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:YOUR_IP:3478","username":"user","credential":"<hmac-credential>"}]'
```

Firewall: open `3478/tcp+udp` and the relay range `49160-49200/udp`. Credential generation is documented in `deploy/docker-compose.coturn.yml`.

## 🏛️ Architecture

### Tech Stack

| Component      | Technology                              |
|----------------|------------------------------------------|
| Frontend       | TypeScript + Vite (no framework)        |
| State          | Lightweight observable store            |
| Real-time Comm | WebRTC DataChannel                      |
| Signaling      | Fastify + ws (TypeScript)               |
| Logging        | pino                                    |
| Testing        | Vitest (unit) + node:test (integration) |
| CI             | GitHub Actions                          |

### Project Structure

```
tianshangdrop/
├── src/                        # Frontend (Vite)
│   ├── index.html
│   ├── main.ts                 # Composition root
│   ├── config.ts               # Shared frontend constants
│   ├── core/                   # Engines
│   │   ├── rtc/RtcEngine.ts    #   PeerConnection & data channels
│   │   └── file/FileEngine.ts  #   Chunking / streaming / assembly
│   ├── domain/                 # Business logic
│   │   ├── connection/ConnectionService.ts
│   │   └── transfer/TransferService.ts
│   ├── data/                   # Signaling client, API client
│   ├── state/store.ts          # Observable store
│   ├── ui/                     # Screens (connect / transfer)
│   └── utils/
├── server/                     # Backend (Fastify + ws + pino)
│   └── src/
│       ├── app.ts              # buildServer() — shared by prod & tests
│       ├── config.ts           # dotenv-driven configuration
│       ├── http/routes.ts      # Static files, /api/ip, /api/config
│       ├── signaling/          # RoomManager (pure) + ws adapter
│       └── index.ts            # Entry point
├── shared/protocol.ts          # Shared signaling/datachannel types & guards
└── .github/workflows/ci.yml    # Lint → Typecheck → Test → Build
```

### How It Works

```mermaid
sequenceDiagram
    participant A as Device A
    participant S as Signaling Server
    participant B as Device B

    A->>S: 1. join room
    B->>S: 2. join same room
    S-->>A: peers / new-peer
    A->>S: 3. offer (SDP)
    S->>B: 4. relay offer
    B->>S: 5. answer (SDP)
    S->>A: 6. relay answer
    A->>B: 7. ICE candidates (relayed)
    A<<->>B: 8. P2P DataChannel established
    A->>B: 9. file-start → binary chunks → file-end
    B-->>A: progress-update (200ms interval)
    B-->>A: file-received
```

The signaling server only exchanges connection metadata (SDP/ICE). All file data flows directly peer-to-peer over an ordered, reliable DataChannel.

Protocol message types are defined once in [`shared/protocol.ts`](shared/protocol.ts) with runtime type guards shared by both ends.

## 🧪 Development

### Scripts

```bash
npm run lint              # ESLint + Prettier check
npm run typecheck         # tsc --noEmit for frontend & server projects
npm test                  # Vitest unit tests (count as printed by the runner)
npm run test:integration  # WS integration tests against real server (7 cases)
node scripts/e2e-transfer-probe.cjs
                          # Real two-page transfer probe (start `npm run dev` first;
                          # uses system Edge channel, no chromium download needed)
npm run build             # Production build (frontend + server bundle)
```

### Testing Notes

Integration tests deliberately use **plain top-level scripts** instead of test-framework runners: under vitest/node-test worker contexts on some machines, WebSocket frames can be silently dropped or listeners miss back-to-back messages. See `server/test/signaling.integration.ts` header comments before "simplifying" it back to a framework.

Engineering conventions and the full development plan live in [AGENTS.md](AGENTS.md) and [PLAN.md](PLAN.md).

## ❓ FAQ

**Q: Stuck on "Waiting for peer"?**
A: Ensure both devices use the same room code and the server is running. Refresh and retry.

**Q: Can't connect phone and PC?**
A: Verify both are on the same network. Some public Wi-Fi networks isolate devices—try mobile hotspot.

**Q: Large file transfer?**
A: The receiver streams chunks straight into the browser's private origin file system (OPFS); when done, hit "Download" and the browser writes it to disk. Memory usage stays constant regardless of file size. Browsers without OPFS fall back to in-memory assembly.

**Q: What if a transfer breaks?**
A: Nothing to do. On reconnect both sides negotiate resume points automatically and only missing bytes are re-sent; received progress even survives a page refresh (SHA-256 verifies the final result).

**Q: What is the room password?**
A: An optional end-to-end encryption passphrase. With the same password entered on both devices everything (filenames included) is AES-GCM encrypted in transit — invisible to the signaling server and packet captures. A short verification code shown on both ends confirms the passwords match. QR codes contain only the room id, never the password.

**Q: Internet (remote) transfer?**
A: See [Internet Transfers via TURN](#internet-transfers-via-turn).

## 🗺️ Roadmap

- ~~**Phase 1**: TypeScript + layered architecture + state management + CI~~ ✅
- ~~**Phase 2**: Folder transfer · SHA-256 integrity · text/clipboard sync · ZIP download · TURN deployment kit · PWA shell~~ ✅
- **Phase 3**: ~~Chunk-level resume across reloads · E2EE rooms~~ ✅ · transfer history (IndexedDB) · design system & dark mode · i18n · QR scan-to-connect
- **Phase 4**: Architecture docs · deployment guide · security audit report

> Detailed status and acceptance criteria live in [PLAN.md](PLAN.md).

## 📄 License

MIT License

## 🤝 Contributing

Issues and PRs welcome! Give a ⭐ if you find this useful.
