import type { ConnectionService } from '../../domain/connection/ConnectionService'
import type { AppStore } from '../../state/store'
import { requireElement } from '../../utils/dom'

/** 生成二维码指向的房间链接 */
export function buildRoomUrl(roomId: string, lanAddress: string | null): string {
  const room = encodeURIComponent(roomId)
  if (import.meta.env.DEV) {
    return `${window.location.origin}/?room=${room}`
  }
  if (lanAddress) {
    const port = window.location.port ? `:${window.location.port}` : ''
    const protocol = window.location.protocol === 'https:' ? 'https' : 'http'
    return `${protocol}://${lanAddress}${port}/?room=${room}`
  }
  return `${window.location.origin}/?room=${room}`
}

export interface ConnectScreenDeps {
  store: AppStore
  connection: ConnectionService
}

export function createConnectScreen(deps: ConnectScreenDeps): void {
  const { store, connection } = deps

  const joinArea = requireElement('joinArea')
  const roomInput = requireElement<HTMLInputElement>('roomInput')
  const roomPasswordInput = requireElement<HTMLInputElement>('roomPasswordInput')
  const joinBtn = requireElement<HTMLButtonElement>('joinBtn')
  const statusArea = requireElement('statusArea')
  const e2eeBadge = requireElement('e2eeBadge')
  const qrCodeArea = requireElement('qrCodeArea')
  const qrCodeContainer = requireElement('qrCodeContainer')
  const hideQrBtn = requireElement('hideQrBtn')
  const ipInputArea = requireElement('ipInputArea')
  const serverIpInput = requireElement<HTMLInputElement>('serverIpInput')
  const setIpBtn = requireElement<HTMLButtonElement>('setIpBtn')

  let lastRenderedRoom: string | null = null

  async function requestJoin(): Promise<void> {
    const roomId = roomInput.value.trim()
    if (!roomId) {
      alert('请输入房间号')
      return
    }
    joinBtn.disabled = true
    joinBtn.textContent = '连接中...'
    try {
      await connection.join(roomId, roomPasswordInput.value.trim() || undefined)
    } finally {
      joinBtn.disabled = false
      joinBtn.textContent = '连接'
    }
  }

  async function renderQr(roomId: string): Promise<void> {
    const { default: QRCode } = await import('qrcode')
    qrCodeContainer.innerHTML = ''
    const canvas = document.createElement('canvas')
    qrCodeContainer.appendChild(canvas)
    await QRCode.toCanvas(canvas, buildRoomUrl(roomId, store.getState().ui.lanAddress), {
      width: 200,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#333333', light: '#ffffff' },
    })
  }

  joinBtn.addEventListener('click', () => void requestJoin())
  roomInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') void requestJoin()
  })

  hideQrBtn.addEventListener('click', () => {
    store.update((s) => ({ ui: { ...s.ui, qrVisible: false } }))
  })

  setIpBtn.addEventListener('click', () => {
    const value = serverIpInput.value.trim()
    const ipRegex = /^(\d{1,3}\.){3}\d{1,3}(:\d+)?$/
    if (!value || !ipRegex.test(value)) {
      alert('请输入有效的IP地址（如 192.168.1.5 或 192.168.1.5:3000）')
      return
    }
    connection.setManualHost(value)
    ipInputArea.classList.add('hidden')
    roomInput.disabled = false
    joinBtn.disabled = false
    store.update({
      statusText: `已设置服务器: http://${value}`,
      statusType: 'connected',
    })
    if (roomInput.value.trim()) void requestJoin()
  })
  serverIpInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') setIpBtn.click()
  })

  store.subscribe((state) => {
    // 状态条
    statusArea.textContent = state.statusText
    statusArea.className = `status ${state.statusText ? state.statusType : 'waiting'}`
    statusArea.classList.toggle('hidden', !state.statusText)

    // 端到端加密徽标（含 SAS 校验码）
    e2eeBadge.classList.toggle('hidden', !state.e2ee.enabled)
    if (state.e2ee.enabled) {
      e2eeBadge.textContent = `🔒 端到端加密已启用 · 校验码 ${state.e2ee.sas ?? '------'}`
    }

    // 连接成功后隐藏加入区
    joinArea.classList.toggle('hidden', state.connection.status === 'connected')

    // 手动输入 IP 的降级 UI（自动探测失败时展示）
    ipInputArea.classList.toggle('hidden', !state.ui.ipInputVisible)

    // 二维码
    qrCodeArea.classList.toggle('hidden', !state.ui.qrVisible)
    if (
      state.ui.qrVisible &&
      state.connection.roomId &&
      state.connection.roomId !== lastRenderedRoom
    ) {
      lastRenderedRoom = state.connection.roomId
      void renderQr(state.connection.roomId).catch((err) => console.error('生成二维码失败:', err))
    }
  })

  // URL 带 room 参数时自动加入（与旧版行为一致）
  const roomParam = new URLSearchParams(window.location.search).get('room')
  if (roomParam) {
    roomInput.value = roomParam
    void requestJoin()
  }
}
