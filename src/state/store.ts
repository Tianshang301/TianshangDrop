export type ConnectionStatus = 'idle' | 'connecting' | 'connected' | 'disconnected' | 'error'

export type StatusType = 'waiting' | 'connected' | 'error'

export type TransferDirection = 'send' | 'receive'

/** interrupted：连接中断，等待重连后自动续传 */
export type TransferStatus = 'pending' | 'transferring' | 'completed' | 'failed' | 'interrupted'

/** 端到端完整性校验结果 */
export type VerifyResult = 'ok' | 'mismatch'

export interface TransferItem {
  id: string
  name: string
  /** 文件夹传输时的相对路径（正斜杠），与 name 相同时省略 */
  path?: string
  size: number
  direction: TransferDirection
  status: TransferStatus
  /** 已传输字节数（发送端为接收方回报值，接收端为本地方案累计值） */
  transferred: number
  /** 接收完成后可下载/打包的 Blob（OPFS 分段懒引用或内存重组） */
  blob: Blob | null
  speedText?: string
  verified?: VerifyResult
}

/** 发送队列条目视图 */
export interface QueueItemView {
  name: string
  size: number
  path: string
}

export interface TextEntry {
  id: string
  content: string
  direction: TransferDirection
  sentAt: number
  /** 接收端是否成功自动复制到剪贴板 */
  copied?: boolean
}

export interface UiState {
  qrVisible: boolean
  ipInputVisible: boolean
  lanAddress: string | null
}

/** 房间端到端加密状态 */
export interface E2eeState {
  enabled: boolean
  /** SAS 校验码（6 位十六进制），双端一致即密码一致 */
  sas: string | null
}

export interface AppState {
  connection: {
    status: ConnectionStatus
    roomId: string | null
  }
  statusText: string
  statusType: StatusType
  queue: QueueItemView[]
  sendTransfers: TransferItem[]
  receiveTransfers: TransferItem[]
  textMessages: TextEntry[]
  ui: UiState
  e2ee: E2eeState
}

export function createInitialState(lanAddress: string | null): AppState {
  return {
    connection: { status: 'idle', roomId: null },
    statusText: lanAddress ? `局域网: http://${lanAddress}:3000` : '',
    statusType: lanAddress ? 'connected' : 'waiting',
    queue: [],
    sendTransfers: [],
    receiveTransfers: [],
    textMessages: [],
    ui: {
      qrVisible: false,
      ipInputVisible: lanAddress === null,
      lanAddress,
    },
    e2ee: { enabled: false, sas: null },
  }
}

export type Listener = (state: AppState) => void

export interface Store {
  getState(): AppState
  /** 合并部分状态并通知所有订阅者 */
  update(patch: Partial<AppState> | ((state: AppState) => Partial<AppState>)): void
  subscribe(listener: Listener): () => void
}

export type AppStore = Store

export function createStore(initial: AppState): Store {
  let state = initial
  const listeners = new Set<Listener>()

  return {
    getState: () => state,

    update(patch) {
      const resolved = typeof patch === 'function' ? patch(state) : patch
      state = { ...state, ...resolved }
      for (const listener of listeners) listener(state)
    },

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
