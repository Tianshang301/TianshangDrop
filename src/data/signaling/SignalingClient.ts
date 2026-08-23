import {
  parseSignalingServerMessage,
  type SignalingClientMessage,
  type SignalingServerMessage,
} from '../../../shared/protocol'

/** 信令 WebSocket 客户端：负责连接生命周期与消息编解码 */
export class SignalingClient {
  private ws: WebSocket | null = null

  onMessage: ((message: SignalingServerMessage) => void) | null = null
  onClose: (() => void) | null = null

  get isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN
  }

  connect(url: string): Promise<void> {
    this.close()
    return new Promise((resolve, reject) => {
      let settled = false
      const ws = new WebSocket(url)
      this.ws = ws

      ws.onopen = () => {
        settled = true
        resolve()
      }
      ws.onerror = () => {
        if (!settled) {
          settled = true
          reject(new Error('无法连接信令服务器'))
        }
      }
      ws.onmessage = (event) => {
        const message = parseSignalingServerMessage(String(event.data))
        if (message) this.onMessage?.(message)
      }
      ws.onclose = () => {
        if (this.ws === ws) this.ws = null
        this.onClose?.()
      }
    })
  }

  send(message: SignalingClientMessage): void {
    if (this.isConnected) {
      this.ws!.send(JSON.stringify(message))
    }
  }

  close(): void {
    const ws = this.ws
    this.ws = null
    if (ws) {
      ws.onopen = null
      ws.onerror = null
      ws.onmessage = null
      // 主动关闭不触发 onClose 回调
      ws.onclose = null
      try {
        ws.close()
      } catch {
        /* 忽略关闭异常 */
      }
    }
  }
}

/**
 * 构造信令服务器地址。
 * @param manualHost 手动指定的主机（"192.168.1.5" 或 "192.168.1.5:3000"），null 表示使用当前页面来源
 */
export function buildSignalingUrl(manualHost: string | null): string {
  if (manualHost) {
    const separator = manualHost.indexOf(':')
    const host = separator >= 0 ? manualHost.slice(0, separator) : manualHost
    const port = separator >= 0 ? manualHost.slice(separator + 1) || '3000' : '3000'
    return `ws://${host}:${port}/ws`
  }
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${scheme}//${window.location.host}/ws`
}
