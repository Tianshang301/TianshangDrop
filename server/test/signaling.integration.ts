/**
 * 信令服务端集成测试 —— 顶层脚本形式（无测试框架）。
 *
 * 工程决策记录（重要，勿“重构”回去）：
 * 1. 不使用 vitest / node:test：在本机环境下，测试框架 worker/钩子上下文中
 *    WebSocket 帧会静默丢失或 Promise 永不恢复；顶层脚本运行 100% 稳定。
 * 2. 通过 `npm run test:integration` 执行，进程退出码即测试结果，
 *    GitHub Actions CI 直接消费该退出码。
 */
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { WebSocket, type WebSocket as WsSocket } from 'ws'
import { buildServer, type BuiltServer } from '../src/app'
import type { SignalingServerMessage } from '../../shared/protocol'

interface Harness {
  built: BuiltServer
  url: string
  httpUrl: string
  sockets: WsSocket[]
}

let passed = 0

async function startHarness(): Promise<Harness> {
  const built = await buildServer({ staticRoot: null, logLevel: 'silent' })
  await built.app.listen({ port: 0, host: '127.0.0.1' })
  const address = built.app.server.address() as AddressInfo
  return {
    built,
    url: `ws://127.0.0.1:${address.port}/ws`,
    httpUrl: `http://127.0.0.1:${address.port}`,
    sockets: [],
  }
}

async function stopHarness(harness: Harness): Promise<void> {
  for (const sock of harness.sockets) sock.terminate()
  await harness.built.app.close()
}

function open(harness: Harness): WsSocket {
  const sock = new WebSocket(harness.url)
  harness.sockets.push(sock)
  return sock
}

function waitOpen(sock: WsSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    if (sock.readyState === WebSocket.OPEN) return resolve()
    sock.once('open', () => resolve())
    sock.once('error', reject)
  })
}

function send(sock: WsSocket, message: object): void {
  sock.send(JSON.stringify(message))
}

/**
 * 每个 socket 挂载一个持久的消息收集器（队列）。
 * 服务端会背靠背连发多条消息（如 joined+waiting），若每次断言时才临时
 * 挂载监听器，第二条消息会在挂载前被错过 —— 必须用常驻收集器。
 */
interface MessageBuffer {
  queue: SignalingServerMessage[]
  waiters: Map<
    symbol,
    { type: string | null; resolve: (m: SignalingServerMessage) => void; timer: NodeJS.Timeout }
  >
}

const buffers = new WeakMap<WsSocket, MessageBuffer>()

function getBuffer(sock: WsSocket): MessageBuffer {
  let buf = buffers.get(sock)
  if (!buf) {
    buf = { queue: [], waiters: new Map() }
    sock.on('message', (data: unknown) => {
      const message = JSON.parse(String(data)) as SignalingServerMessage
      for (const [key, waiter] of buf!.waiters) {
        if (waiter.type === null || waiter.type === message.type) {
          buf!.waiters.delete(key)
          clearTimeout(waiter.timer)
          waiter.resolve(message)
          return
        }
      }
      buf!.queue.push(message)
    })
    buffers.set(sock, buf)
  }
  return buf
}

/** 等待一条指定类型的消息（先查积压队列，再挂等待器），带超时 */
function expectMessage(
  sock: WsSocket,
  expectedType: string,
  timeoutMs = 3000,
): Promise<SignalingServerMessage> {
  const buf = getBuffer(sock)

  const queuedIndex = buf.queue.findIndex((m) => m.type === expectedType)
  if (queuedIndex >= 0) {
    return Promise.resolve(buf.queue.splice(queuedIndex, 1)[0])
  }

  return new Promise<SignalingServerMessage>((resolve, reject) => {
    const key = Symbol()
    const timer = setTimeout(() => {
      buf.waiters.delete(key)
      reject(new Error(`等待 ${expectedType} 超时`))
    }, timeoutMs)
    buf.waiters.set(key, { type: expectedType, resolve, timer })
  })
}

async function withHarness(name: string, fn: (h: Harness) => Promise<void>): Promise<void> {
  const h = await startHarness()
  try {
    await fn(h)
    passed++
    console.log(`  ✓ ${name}`)
  } finally {
    await stopHarness(h)
  }
}

/** 双人房间就位 */
async function setupRoom(h: Harness, roomId: string): Promise<{ a: WsSocket; b: WsSocket }> {
  const a = open(h)
  await waitOpen(a)
  send(a, { type: 'join', room: roomId })
  await expectMessage(a, 'joined')
  await expectMessage(a, 'waiting')

  const b = open(h)
  await waitOpen(b)
  send(b, { type: 'join', room: roomId })
  await expectMessage(b, 'joined')
  await expectMessage(b, 'peers')
  await expectMessage(a, 'new-peer')
  return { a, b }
}

const tests = [
  async function 第一个加入者收到_joined_waiting(): Promise<void> {
    await withHarness('第一个加入者收到 joined + waiting', async (h) => {
      const a = open(h)
      await waitOpen(a)
      send(a, { type: 'join', room: 'room-a' })
      const joined = await expectMessage(a, 'joined')
      assert.equal((joined as { room: string }).room, 'room-a')
      assert.ok(typeof (joined as { peerId: string }).peerId === 'string')
      await expectMessage(a, 'waiting')
    })
  },

  async function 第二个加入者收到_peers_先加入者收到_new_peer(): Promise<void> {
    await withHarness('第二个加入者收到 peers，先加入者收到 new-peer', async (h) => {
      const a = open(h)
      await waitOpen(a)
      send(a, { type: 'join', room: 'room-b' })
      await expectMessage(a, 'joined')
      await expectMessage(a, 'waiting')

      const b = open(h)
      await waitOpen(b)
      send(b, { type: 'join', room: 'room-b' })
      await expectMessage(b, 'joined')
      await expectMessage(b, 'peers')
      await expectMessage(a, 'new-peer')
    })
  },

  async function 成员离开后剩余成员收到_peer_left(): Promise<void> {
    await withHarness('成员离开后剩余成员收到 peer-left', async (h) => {
      const { a, b } = await setupRoom(h, 'room-leave')
      b.close()
      await expectMessage(a, 'peer-left')
    })
  },

  async function offer_只转发给同房间其他成员(): Promise<void> {
    await withHarness('offer 只转发给同房间其他成员，不回显给发送者', async (h) => {
      const { a, b } = await setupRoom(h, 'room-offer')

      let echoed = false
      const onEcho = (): void => {
        echoed = true
      }
      a.once('message', onEcho)

      send(a, { type: 'offer', offer: { type: 'offer', sdp: 'v=0' } })
      const relayed = await expectMessage(b, 'offer')
      assert.deepEqual((relayed as { offer: { sdp: string } }).offer.sdp, 'v=0')

      await new Promise((r) => setTimeout(r, 150))
      a.off('message', onEcho)
      assert.equal(echoed, false, 'offer 不应回显给发送者')
    })
  },

  async function candidate_与_answer_转发(): Promise<void> {
    await withHarness('candidate 与 answer 转发同样只发给对端', async (h) => {
      const { a, b } = await setupRoom(h, 'room-relay')

      send(a, { type: 'answer', answer: { type: 'answer', sdp: 'v=0-a' } })
      const answerMsg = await expectMessage(b, 'answer')
      assert.deepEqual((answerMsg as { answer: { sdp: string } }).answer.sdp, 'v=0-a')

      send(b, { type: 'candidate', candidate: { candidate: 'candidate:1 udp' } })
      const cand = await expectMessage(a, 'candidate')
      assert.equal(
        (cand as { candidate: { candidate: string } }).candidate.candidate,
        'candidate:1 udp',
      )
    })
  },

  async function 非法_JSON_收到_error_回复(): Promise<void> {
    await withHarness('非法 JSON 收到 error 回复且不影响后续消息', async (h) => {
      const a = open(h)
      await waitOpen(a)
      a.send('{broken json')
      await expectMessage(a, 'error')

      send(a, { type: 'join', room: 'room-err' })
      await expectMessage(a, 'joined')
    })
  },

  async function HTTP_API_返回合法结构(): Promise<void> {
    await withHarness('/api/config 与 /api/ip 返回合法结构', async (h) => {
      const configRes = await fetch(`${h.httpUrl}/api/config`)
      assert.equal(configRes.ok, true)
      const configJson = (await configRes.json()) as { iceServers: unknown[] }
      assert.ok(Array.isArray(configJson.iceServers))
      assert.ok(configJson.iceServers.length > 0)

      const ipRes = await fetch(`${h.httpUrl}/api/ip`)
      assert.equal(ipRes.ok, true)
      const ipJson = (await ipRes.json()) as { ips: unknown[] }
      assert.ok(Array.isArray(ipJson.ips))
    })
  },
]

async function main(): Promise<void> {
  console.log('信令服务端集成测试')
  for (const test of tests) {
    await test()
  }
  console.log(`\n全部通过: ${passed}/${tests.length} 个用例`)
}

main().catch((err) => {
  console.error('\n✗ 集成测试失败:', err instanceof Error ? err.message : err)
  process.exit(1)
})
