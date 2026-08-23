import { TEXT_HISTORY_LIMIT } from '../../config'
import type { TextService } from '../../domain/text/TextService'
import type { AppStore, TextEntry } from '../../state/store'
import { requireElement } from '../../utils/dom'
import { escapeHtml } from '../../utils/format'
export interface TextPanelDeps {
  store: AppStore
  texts: TextService
}

function formatTime(sentAt: number): string {
  const d = new Date(sentAt)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function createTextPanel(deps: TextPanelDeps): void {
  const { store, texts } = deps

  const list = requireElement('textMessages')
  const input = requireElement<HTMLTextAreaElement>('textInput')
  const sendBtn = requireElement<HTMLButtonElement>('textSendBtn')

  function submit(): void {
    if (texts.send(input.value)) {
      input.value = ''
    }
  }

  sendBtn.addEventListener('click', submit)
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      submit()
    }
  })

  function renderMessages(messages: TextEntry[]): void {
    // 仅保留最近 N 条，避免长会话 DOM 无限增长
    const visible = messages.slice(-TEXT_HISTORY_LIMIT)
    list.innerHTML = visible
      .map((m) => {
        const dirLabel = m.direction === 'send' ? '已发送' : '已接收'
        const copyBadge =
          m.direction === 'receive'
            ? m.copied
              ? ' · 已复制到剪贴板'
              : ' · 自动复制失败（请手动复制）'
            : ''
        const cls = m.direction === 'send' ? 'text-msg send' : 'text-msg receive'
        return `<div class="${cls}">
          <div class="text-msg-content">${escapeHtml(m.content)}</div>
          <div class="text-msg-meta">${dirLabel} · ${formatTime(m.sentAt)}${escapeHtml(copyBadge)}</div>
        </div>`
      })
      .join('')
    list.scrollTop = list.scrollHeight
  }

  store.subscribe((state) => {
    renderMessages(state.textMessages)
    const offline = state.connection.status !== 'connected'
    sendBtn.disabled = offline
    input.disabled = offline
  })
}
