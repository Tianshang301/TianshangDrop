import type { TextMessage } from '../../../shared/protocol'
import { TEXT_HISTORY_LIMIT } from '../../config'
import type { RtcEngine } from '../../core/rtc/RtcEngine'
import type { AppStore, TextEntry } from '../../state/store'

export interface TextServiceDeps {
  store: AppStore
  rtc: RtcEngine
}

function generateTextId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
}

/** 文本/剪贴板同步服务：独立 text 数据通道，接收端尽力自动复制 */
export class TextService {
  private readonly deps: TextServiceDeps

  constructor(deps: TextServiceDeps) {
    this.deps = deps
  }

  send(content: string): boolean {
    const trimmed = content.trim()
    if (!trimmed) return false
    if (this.deps.rtc.openTransferChannels.length === 0) {
      alert('连接未建立')
      return false
    }
    const message: TextMessage = {
      type: 'text',
      textId: generateTextId(),
      content: trimmed,
      sentAt: Date.now(),
    }
    this.deps.rtc.sendText(message)
    this.append({
      id: message.textId,
      content: trimmed,
      direction: 'send',
      sentAt: message.sentAt,
    })
    return true
  }

  handleIncoming(message: TextMessage): void {
    const entry: TextEntry = {
      id: message.textId,
      content: message.content,
      direction: 'receive',
      sentAt: message.sentAt,
      copied: false,
    }

    // 尽力自动复制到剪贴板（需要页面焦点/权限，失败不影响显示）
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard
        .writeText(message.content)
        .then(() => {
          this.markCopied(entry.id)
        })
        .catch(() => {
          /* 剪贴板不可用时保持 copied=false */
        })
    }

    this.append(entry)
  }

  private markCopied(id: string): void {
    this.deps.store.update((state) => ({
      textMessages: state.textMessages.map((m) => (m.id === id ? { ...m, copied: true } : m)),
    }))
  }

  private append(entry: TextEntry): void {
    this.deps.store.update((state) => {
      const next = [...state.textMessages, entry]
      return {
        textMessages: next.length > TEXT_HISTORY_LIMIT ? next.slice(-TEXT_HISTORY_LIMIT) : next,
      }
    })
  }
}
