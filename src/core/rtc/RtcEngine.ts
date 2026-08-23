import { DecryptError, openPayload, PAYLOAD_KIND_JSON, sealBinary, sealJson } from '../crypto/e2ee'
import {
  parseDataChannelJsonMessage,
  type DataChannelJsonMessage,
  type IceCandidatePayload,
  type IceServerConfig,
  type SessionDescription,
  type TextMessage,
} from '../../../shared/protocol'
import {
  BUFFER_LOW_THRESHOLD,
  CONTROL_CHANNELS,
  PARALLEL_CHANNELS,
  PROGRESS_CHANNEL_LABEL,
  TEXT_CHANNEL_LABEL,
} from '../../config'

/** 文件通道标签前缀（完整名 fileTransfer-<槽位>） */
const FILE_CHANNEL_PREFIX = 'fileTransfer'

/** 进度/文本通道的内部槽位号（仅作本端 Map 键，不上线） */
export const PROGRESS_CHANNEL_SLOT = 100
export const TEXT_CHANNEL_SLOT = 101

/**
 * 从通道标签解析稳定的槽位号。
 *
 * 必须以 label 而非 RTCDataChannel.id 作为通道身份：实测部分浏览器不采纳
 * createDataChannel 传入的显式 id（如申请 0/1/2 实际分配 1/3/5），而 label
 * 经 DCEP 在对端原样保留 —— 曾因用 id 作分段写入键导致接收文件恒为空。
 */
export function channelSlotFromLabel(label: string): number {
  if (label.startsWith(`${FILE_CHANNEL_PREFIX}-`)) {
    const suffix = label.slice(FILE_CHANNEL_PREFIX.length + 1)
    if (/^\d+$/.test(suffix)) return Number(suffix)
  }
  if (label === PROGRESS_CHANNEL_LABEL) return PROGRESS_CHANNEL_SLOT
  if (label === TEXT_CHANNEL_LABEL) return TEXT_CHANNEL_SLOT
  return -1
}

export interface RtcEngineEvents {
  onLocalCandidate?(candidate: RTCIceCandidate): void
  onConnectionStateChange?(state: RTCPeerConnectionState): void
  /** 所有传输/控制通道就绪（文件通道 + 进度通道 + 文本通道） */
  onChannelsReady?(): void
  onControlMessage?(message: DataChannelJsonMessage): void
  onBinaryChunk?(data: ArrayBuffer, channelId: number): void
  onTextMessage?(message: TextMessage): void
  onChannelError?(): void
  onChannelClosed?(): void
  /** E2EE 开启时收到无法解密的帧：几乎必然是房间密码不一致 */
  onDecryptFailed?(): void
}

/**
 * WebRTC 引擎：PeerConnection 与数据通道的完整生命周期管理。
 * 连接状态机：new → connecting → connected → disconnected/failed/closed
 *
 * E2EE：设置房间密钥后，所有出站消息封装为 AES-GCM 加密帧、所有入站
 * 二进制帧先解密再分发；发送按通道串行化以保证线上字节序与调用序一致。
 */
export class RtcEngine {
  private readonly iceServers: IceServerConfig[]
  events: RtcEngineEvents

  private pc: RTCPeerConnection | null = null
  private channels: RTCDataChannel[] = []
  private progressChannel: RTCDataChannel | null = null
  private openedCount = 0
  /** E2EE 房间密钥；null 表示明文模式 */
  private cryptoKey: CryptoKey | null = null
  /** 每通道发送串行化链：加密为异步操作，必须保序 */
  private sendTails = new Map<number, Promise<void>>()
  /** 通道 → 稳定槽位号（由 label 解析；channel.id 不可靠，见 channelSlotFromLabel） */
  private readonly slots = new WeakMap<RTCDataChannel, number>()

  /** 取通道槽位；未登记的通道返回 -1 */
  private slotOf(channel: RTCDataChannel): number {
    return this.slots.get(channel) ?? -1
  }

  constructor(iceServers: IceServerConfig[], events: RtcEngineEvents = {}) {
    this.iceServers = iceServers
    this.events = events
  }

  get hasConnection(): boolean {
    return this.pc !== null
  }

  /** 已打开的文件传输通道（不含进度/文本通道） */
  get openTransferChannels(): RTCDataChannel[] {
    return this.channels
      .filter((c) => c.readyState === 'open' && c.label.startsWith('fileTransfer'))
      .slice(0, PARALLEL_CHANNELS)
  }

  /** 设置/清除房间加密密钥（加入房间前由 ConnectionService 调用） */
  setCrypto(key: CryptoKey | null): void {
    this.cryptoKey = key
  }

  get isEncrypted(): boolean {
    return this.cryptoKey !== null
  }

  /** 创建新的 PeerConnection（若已存在则先释放旧连接） */
  createConnection(): void {
    this.close()
    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      iceCandidatePoolSize: 10,
    })

    pc.onicecandidate = (event) => {
      if (event.candidate) this.events.onLocalCandidate?.(event.candidate)
    }
    pc.onconnectionstatechange = () => {
      if (this.pc === pc) this.events.onConnectionStateChange?.(pc.connectionState)
    }
    pc.ondatachannel = (event) => {
      this.setupChannel(event.channel)
    }

    this.pc = pc
  }

  /** 发起端：创建文件通道 + 进度通道并生成 Offer */
  async createOffer(): Promise<SessionDescription> {
    const pc = this.requirePc()
    for (let i = 0; i < PARALLEL_CHANNELS; i++) {
      // ordered: true —— 分片按序到达是接收端按偏移重组的前提。
      // 不显式指定 id：部分浏览器不采纳且可能引发冲突，槽位由 label 承载。
      this.setupChannel(pc.createDataChannel(`fileTransfer-${i}`, { ordered: true }))
    }
    this.setupChannel(pc.createDataChannel(PROGRESS_CHANNEL_LABEL, { ordered: true }))
    this.setupChannel(pc.createDataChannel(TEXT_CHANNEL_LABEL, { ordered: true }))
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    return this.localDescription()
  }

  /** 接收端：接受 Offer 并生成 Answer */
  async acceptOffer(offer: SessionDescription): Promise<SessionDescription> {
    const pc = this.requirePc()
    await pc.setRemoteDescription(offer)
    const answer = await pc.createAnswer()
    await pc.setLocalDescription(answer)
    return this.localDescription()
  }

  async acceptAnswer(answer: SessionDescription): Promise<void> {
    await this.requirePc().setRemoteDescription(answer)
  }

  async addRemoteCandidate(candidate: IceCandidatePayload | null): Promise<void> {
    if (!this.pc || !candidate || !candidate.candidate) return
    try {
      await this.pc.addIceCandidate({
        candidate: candidate.candidate,
        sdpMid: candidate.sdpMid ?? undefined,
        sdpMLineIndex: candidate.sdpMLineIndex ?? undefined,
        usernameFragment: candidate.usernameFragment ?? undefined,
      })
    } catch (err) {
      console.warn('添加 ICE 候选失败:', err)
    }
  }

  // ---------------------------------------------------------------------------
  // 出站发送（明文直发；E2EE 时按通道串行加密，保序且背压错误可传播）
  // ---------------------------------------------------------------------------

  /** 发送 JSON 控制消息（file-start/file-end/续传协商等），await 可捕获发送错误 */
  sendJson(channel: RTCDataChannel, message: DataChannelJsonMessage | TextMessage): Promise<void> {
    return this.enqueueSend(channel, async () => {
      if (this.cryptoKey) {
        this.transmit(channel, await sealJson(this.cryptoKey, message))
      } else {
        this.transmit(channel, JSON.stringify(message))
      }
    })
  }

  /** 发送二进制文件分片，await 可捕获缓冲区溢出（OperationError） */
  sendBinary(channel: RTCDataChannel, data: ArrayBuffer): Promise<void> {
    return this.enqueueSend(channel, async () => {
      if (this.cryptoKey) {
        this.transmit(channel, await sealBinary(this.cryptoKey, data))
      } else {
        this.transmit(channel, data)
      }
    })
  }

  /** 接收端回传控制消息：优先进度通道，否则任一打开的通道；失败仅告警 */
  sendControl(message: DataChannelJsonMessage): void {
    const channel =
      this.progressChannel && this.progressChannel.readyState === 'open'
        ? this.progressChannel
        : this.channels.find((c) => c.readyState === 'open')
    if (channel && channel.readyState === 'open') {
      this.sendJson(channel, message).catch((err) => {
        console.warn('控制消息发送失败:', err)
      })
    }
  }

  /** 通过文本通道发送消息（文本同步）；失败仅告警 */
  sendText(message: TextMessage): void {
    const channel = this.channels.find(
      (c) => c.label === TEXT_CHANNEL_LABEL && c.readyState === 'open',
    )
    if (channel) {
      this.sendJson(channel, message).catch((err) => {
        console.warn('文本消息发送失败:', err)
      })
    }
  }

  /** 按通道串行化：前序失败不阻塞后续，但每个调用方的 Promise 保留自身错误 */
  private enqueueSend(channel: RTCDataChannel, task: () => Promise<void>): Promise<void> {
    if (!this.cryptoKey) {
      // 明文模式保持同步直发，零额外开销
      return task()
    }
    const key = this.slotOf(channel)
    const own = (this.sendTails.get(key) ?? Promise.resolve()).then(task, task)
    this.sendTails.set(
      key,
      own.then(
        () => undefined,
        () => undefined,
      ),
    )
    return own
  }

  private transmit(channel: RTCDataChannel, payload: string | ArrayBuffer): void {
    if (channel.readyState !== 'open') {
      throw new Error('数据通道未打开')
    }
    if (typeof payload === 'string') {
      channel.send(payload)
    } else {
      channel.send(payload)
    }
  }

  close(): void {
    for (const channel of this.channels) {
      channel.onopen = null
      channel.onmessage = null
      channel.onerror = null
      channel.onclose = null
      try {
        channel.close()
      } catch {
        /* 忽略 */
      }
    }
    if (this.pc) {
      this.pc.onicecandidate = null
      this.pc.onconnectionstatechange = null
      this.pc.ondatachannel = null
      try {
        this.pc.close()
      } catch {
        /* 忽略 */
      }
    }
    this.pc = null
    this.channels = []
    this.progressChannel = null
    this.openedCount = 0
    this.sendTails.clear()
  }

  private setupChannel(channel: RTCDataChannel): void {
    channel.binaryType = 'arraybuffer'
    channel.bufferedAmountLowThreshold = BUFFER_LOW_THRESHOLD
    this.slots.set(channel, channelSlotFromLabel(channel.label))
    if (channel.label === PROGRESS_CHANNEL_LABEL) this.progressChannel = channel
    if (!this.channels.includes(channel)) this.channels.push(channel)

    channel.onopen = () => {
      this.openedCount++
      if (this.openedCount >= PARALLEL_CHANNELS + CONTROL_CHANNELS) {
        this.events.onChannelsReady?.()
      }
    }
    channel.onmessage = (event) => {
      if (typeof event.data === 'string') {
        // 明文 JSON 仅存在于 E2EE 关闭时；开启后对端不会发送明文帧
        const message = parseDataChannelJsonMessage(event.data)
        if (!message) return
        this.routeMessage(message)
      } else if (event.data instanceof ArrayBuffer) {
        const slot = this.slotOf(channel)
        if (this.cryptoKey) {
          void this.dispatchEncrypted(event.data, slot)
        } else {
          this.events.onBinaryChunk?.(event.data, slot)
        }
      }
    }
    channel.onerror = () => this.events.onChannelError?.()
    channel.onclose = () => this.events.onChannelClosed?.()
  }

  /** 加密帧分发：解密一次后按载荷类型路由 */
  private async dispatchEncrypted(frame: ArrayBuffer, slot: number): Promise<void> {
    const key = this.cryptoKey
    if (!key) return
    try {
      const payload = await openPayload(key, frame)
      if (payload.kind === PAYLOAD_KIND_JSON) {
        const message = parseDataChannelJsonMessage(payload.text)
        if (message) this.routeMessage(message)
      } else {
        this.events.onBinaryChunk?.(payload.data, slot)
      }
    } catch (err) {
      if (err instanceof DecryptError) {
        this.events.onDecryptFailed?.()
      } else {
        console.warn('加密帧处理失败:', err)
      }
    }
  }

  private routeMessage(message: DataChannelJsonMessage): void {
    if (message.type === 'text') {
      this.events.onTextMessage?.(message)
    } else {
      this.events.onControlMessage?.(message)
    }
  }

  private requirePc(): RTCPeerConnection {
    if (!this.pc) throw new Error('PeerConnection 尚未创建')
    return this.pc
  }

  private localDescription(): SessionDescription {
    const desc = this.requirePc().localDescription
    if (!desc) throw new Error('localDescription 缺失')
    return { type: desc.type, sdp: desc.sdp }
  }
}
