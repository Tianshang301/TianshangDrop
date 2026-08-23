import type { SignalingServerMessage } from '../../../shared/protocol'
import { deriveRoomKey, keyFingerprint } from '../../core/crypto/e2ee'
import type { RtcEngine, RtcEngineEvents } from '../../core/rtc/RtcEngine'
import { buildSignalingUrl, type SignalingClient } from '../../data/signaling/SignalingClient'
import type { AppStore } from '../../state/store'
import type { TextService } from '../text/TextService'
import type { TransferService } from '../transfer/TransferService'

export interface ConnectionServiceDeps {
  store: AppStore
  signaling: SignalingClient
  rtc: RtcEngine
  transfers: TransferService
  texts: TextService
}

/**
 * 连接编排：加入房间、信令消息分发、WebRTC 协商、连接状态机到 UI 状态的映射。
 */
export class ConnectionService {
  private readonly deps: ConnectionServiceDeps
  private manualHost: string | null = null
  private roomId: string | null = null

  constructor(deps: ConnectionServiceDeps) {
    this.deps = deps

    deps.rtc.events = this.createRtcEvents()
    deps.signaling.onMessage = (message) => void this.handleSignaling(message)
    deps.signaling.onClose = () => this.handleSignalingClosed()
  }

  /** 手动指定信令服务器主机（局域网 IP 自动探测失败时的降级路径） */
  setManualHost(host: string): void {
    this.manualHost = host
  }

  /**
   * 加入房间。password 非空时启用端到端加密：派生 AES-GCM 密钥并注入
   * RtcEngine（密钥不出客户端），双端必须输入相同密码才能互通。
   */
  async join(roomId: string, password?: string): Promise<boolean> {
    const trimmed = roomId.trim()
    if (!trimmed) return false

    this.roomId = trimmed
    this.deps.store.update((state) => ({
      connection: { ...state.connection, status: 'connecting', roomId: trimmed },
      statusText: '连接中...',
      statusType: 'waiting',
    }))

    // 密钥派生（PBKDF2 数十万次迭代）在连接建立前完成，避免通道就绪后仍明文
    try {
      if (password) {
        const key = await deriveRoomKey(password, trimmed)
        this.deps.rtc.setCrypto(key)
        const sas = await keyFingerprint(key)
        this.deps.store.update({ e2ee: { enabled: true, sas } })
      } else {
        this.deps.rtc.setCrypto(null)
        this.deps.store.update({ e2ee: { enabled: false, sas: null } })
      }
    } catch (err) {
      console.error('加密初始化失败:', err)
      this.deps.store.update((state) => ({
        connection: { ...state.connection, status: 'error' },
        statusText: '加密初始化失败',
        statusType: 'error',
      }))
      return false
    }

    try {
      await this.deps.signaling.connect(buildSignalingUrl(this.manualHost))
    } catch {
      this.deps.store.update((state) => ({
        connection: { ...state.connection, status: 'error' },
        statusText: '连接服务器失败',
        statusType: 'error',
      }))
      return false
    }

    this.deps.signaling.send({ type: 'join', room: trimmed })
    this.deps.store.update((state) => ({
      ui: { ...state.ui, qrVisible: true },
    }))
    return true
  }

  leave(): void {
    if (this.roomId) {
      this.deps.signaling.send({ type: 'leave' })
    }
    this.resetPeer()
    this.deps.signaling.close()
    this.deps.rtc.setCrypto(null)
    this.deps.store.update((state) => ({
      connection: { ...state.connection, status: 'disconnected', roomId: null },
      statusText: '连接已断开',
      statusType: 'error',
      ui: { ...state.ui, qrVisible: false },
      e2ee: { enabled: false, sas: null },
    }))
  }

  private createRtcEvents(): RtcEngineEvents {
    return {
      onLocalCandidate: (candidate) => {
        this.deps.signaling.send({ type: 'candidate', candidate: candidate.toJSON() })
      },
      onConnectionStateChange: (state) => this.handleRtcState(state),
      onChannelsReady: () => {
        this.markConnected()
        // 重连后通道再次就绪：自动续传中断的传输
        this.deps.transfers.onChannelsReady()
      },
      onControlMessage: (message) => void this.deps.transfers.handleControlMessage(message),
      onBinaryChunk: (data, channelId) =>
        void this.deps.transfers.handleBinaryChunk(data, channelId),
      onTextMessage: (message) => this.deps.texts.handleIncoming(message),
      onChannelError: () => this.setStatus('传输通道错误', 'error'),
      onChannelClosed: () => this.setStatus('连接已断开', 'error'),
      onDecryptFailed: () => this.setStatus('解密失败：房间密码与对端不一致', 'error'),
    }
  }

  private async handleSignaling(message: SignalingServerMessage): Promise<void> {
    switch (message.type) {
      case 'joined':
        /* 服务端已确认加入，等待对端或信令交换 */
        break
      case 'waiting':
        this.setStatus('等待其他设备加入...', 'waiting')
        break
      case 'peers':
        this.setStatus('正在建立连接...', 'waiting')
        this.deps.rtc.createConnection()
        await this.initiateOffer()
        break
      case 'new-peer':
        if (!this.deps.rtc.hasConnection) {
          this.deps.rtc.createConnection()
        }
        this.setStatus('正在建立连接...', 'waiting')
        break
      case 'offer': {
        if (!this.deps.rtc.hasConnection) {
          this.deps.rtc.createConnection()
        }
        try {
          const answer = await this.deps.rtc.acceptOffer(message.offer)
          this.deps.signaling.send({ type: 'answer', answer })
        } catch (err) {
          console.error('处理 Offer 失败:', err)
          this.setStatus('连接协商失败', 'error')
        }
        break
      }
      case 'answer':
        try {
          await this.deps.rtc.acceptAnswer(message.answer)
        } catch (err) {
          console.error('处理 Answer 失败:', err)
          this.setStatus('连接协商失败', 'error')
        }
        break
      case 'candidate':
        await this.deps.rtc.addRemoteCandidate(message.candidate)
        break
      case 'peer-left':
        // 对端离开后释放旧连接，保证下一次配对能正常协商
        this.resetPeer()
        this.deps.transfers.onConnectionLost()
        this.setStatus('对方已离开，重新等待...', 'waiting')
        break
      case 'error':
        this.setStatus(`服务器错误: ${message.message}`, 'error')
        break
    }
  }

  private async initiateOffer(): Promise<void> {
    try {
      const offer = await this.deps.rtc.createOffer()
      this.deps.signaling.send({ type: 'offer', offer })
    } catch (err) {
      console.error('创建 Offer 失败:', err)
      this.setStatus('连接协商失败', 'error')
    }
  }

  private handleRtcState(state: RTCPeerConnectionState): void {
    if (state === 'connected') {
      this.markConnected()
    } else if (state === 'disconnected' || state === 'failed' || state === 'closed') {
      this.deps.store.update((s) => ({
        connection: { ...s.connection, status: 'error' },
        statusText: '连接断开',
        statusType: 'error',
        ui: { ...s.ui, qrVisible: false },
      }))
      this.deps.transfers.onConnectionLost()
    }
  }

  private handleSignalingClosed(): void {
    this.deps.store.update((s) => ({
      connection: { ...s.connection, status: 'disconnected' },
      statusText: '连接已断开',
      statusType: 'error',
      ui: { ...s.ui, qrVisible: false },
    }))
    this.deps.transfers.onConnectionLost()
  }

  private markConnected(): void {
    this.deps.store.update((s) => ({
      connection: { ...s.connection, status: 'connected' },
      statusText: '已连接',
      statusType: 'connected',
      ui: { ...s.ui, qrVisible: false },
    }))
  }

  private resetPeer(): void {
    this.deps.rtc.close()
  }

  private setStatus(text: string, type: 'waiting' | 'connected' | 'error'): void {
    this.deps.store.update((s) => ({
      statusText: text,
      statusType: type,
      connection:
        type === 'connected'
          ? { ...s.connection, status: 'connected' }
          : type === 'error'
            ? { ...s.connection, status: 'error' }
            : s.connection,
    }))
  }
}
