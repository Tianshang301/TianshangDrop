/**
 * TianshangDrop 协议定义（前后端共享）
 *
 * - SignalingClientMessage / SignalingServerMessage: WebSocket 信令协议
 * - DataChannelJsonMessage: WebRTC DataChannel 上的 JSON 控制消息
 *   （文件内容以二进制帧直接发送，不带头部）
 */

/** DOM 无关的 SDP 描述，与 RTCSessionDescriptionInit 结构兼容 */
export interface SessionDescription {
  type: 'offer' | 'answer' | 'pranswer' | 'rollback'
  sdp: string
}

/** DOM 无关的 ICE 候选，与 RTCIceCandidateInit 结构兼容 */
export interface IceCandidatePayload {
  candidate?: string | null
  sdpMid?: string | null
  sdpMLineIndex?: number | null
  usernameFragment?: string | null
}

/** ICE 服务器配置（/api/config 下发的契约结构） */
export interface IceServerConfig {
  urls: string | string[]
  username?: string
  credential?: string
}

// ---------------------------------------------------------------------------
// WebSocket 信令协议
// ---------------------------------------------------------------------------

export type SignalingClientMessage =
  | { type: 'join'; room: string }
  | { type: 'offer'; offer: SessionDescription }
  | { type: 'answer'; answer: SessionDescription }
  | { type: 'candidate'; candidate: IceCandidatePayload | null }
  | { type: 'leave' }

export type SignalingServerMessage =
  | { type: 'joined'; room: string; peerId: string }
  | { type: 'waiting' }
  | { type: 'peers'; peers: number }
  | { type: 'new-peer'; count: number }
  | { type: 'peer-left'; count: number }
  | { type: 'offer'; offer: SessionDescription }
  | { type: 'answer'; answer: SessionDescription }
  | { type: 'candidate'; candidate: IceCandidatePayload | null }
  | { type: 'error'; message: string }

// ---------------------------------------------------------------------------
// DataChannel JSON 控制消息（二进制分片直接作为 ArrayBuffer 发送）
// ---------------------------------------------------------------------------

export interface FileStartMessage {
  type: 'file-start'
  fileId: string
  name: string
  /** 文件夹传输时的相对路径（正斜杠分隔），单文件时省略 */
  relativePath?: string
  size: number
  mimeType: string
  /** 发送端计算的全文件 SHA-256（hex），接收端用于完整性校验 */
  sha256?: string
  /** 断点续传会话标识（内容哈希优先）；仅启用续传时携带 */
  sessionId?: string
  /**
   * 断点续传权威决定：各通道（按下标对齐 channelId）从区间起点起已有效的
   * 字节数。接收端据此截断/校验本地分段；省略表示从零开始的全新传输。
   * 发送端是唯一决策方 —— 即使接收端此前回报了更多进度，也以此为准。
   */
  resumedBytes?: number[]
  channelId: number
  channelCount: number
  startOffset: number
  endOffset: number
}

export interface FileEndMessage {
  type: 'file-end'
  fileId: string
  channelId: number
  size: number
  name: string
}

export interface FileReceivedMessage {
  type: 'file-received'
  fileId: string
}

export interface ProgressUpdateMessage {
  type: 'progress-update'
  fileId: string
  bytesReceived: number
  totalSize: number
}

/** 文本/剪贴板同步消息（独立 text 数据通道） */
export interface TextMessage {
  type: 'text'
  textId: string
  content: string
  sentAt: number
}

/** 断点续传：发送端询问接收端已有进度（通道就绪/重连后发送） */
export interface ResumeQueryMessage {
  type: 'resume-query'
  /** 跨刷新稳定的会话标识：优先全文件 SHA-256，回退 name:size:lastModified */
  sessionId: string
  name: string
  size: number
  sha256?: string
}

/** 断点续传：单通道区间的续传点（已连续接收的字节数） */
export interface ResumeSegmentState {
  channelId: number
  startOffset: number
  endOffset: number
  receivedBytes: number
}

/** 断点续传：接收端回报各区间续传点；accepted=false 表示无法续传，发送端整体重发 */
export interface ResumeStateMessage {
  type: 'resume-state'
  sessionId: string
  accepted: boolean
  segments: ResumeSegmentState[]
}

export type DataChannelJsonMessage =
  | FileStartMessage
  | FileEndMessage
  | FileReceivedMessage
  | ProgressUpdateMessage
  | TextMessage
  | ResumeQueryMessage
  | ResumeStateMessage

// ---------------------------------------------------------------------------
// 运行时校验 / 解析辅助
// ---------------------------------------------------------------------------

const SIGNALING_CLIENT_TYPES: readonly string[] = ['join', 'offer', 'answer', 'candidate', 'leave']
const SIGNALING_SERVER_TYPES: readonly string[] = [
  'joined',
  'waiting',
  'peers',
  'new-peer',
  'peer-left',
  'offer',
  'answer',
  'candidate',
  'error',
]

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSessionDescription(value: unknown): value is SessionDescription {
  return (
    isPlainObject(value) &&
    typeof value.sdp === 'string' &&
    ['offer', 'answer', 'pranswer', 'rollback'].includes(value.type as string)
  )
}

export function isSignalingClientMessage(data: unknown): data is SignalingClientMessage {
  if (!isPlainObject(data) || typeof data.type !== 'string') return false
  if (!SIGNALING_CLIENT_TYPES.includes(data.type)) return false
  switch (data.type) {
    case 'join':
      return typeof data.room === 'string' && data.room.length > 0
    case 'offer':
    case 'answer':
      return isSessionDescription(data[data.type === 'offer' ? 'offer' : 'answer'])
    case 'candidate':
      return data.candidate === null || isPlainObject(data.candidate)
    default:
      return true // leave
  }
}

export function isSignalingServerMessage(data: unknown): data is SignalingServerMessage {
  if (!isPlainObject(data) || typeof data.type !== 'string') return false
  if (!SIGNALING_SERVER_TYPES.includes(data.type)) return false
  switch (data.type) {
    case 'joined':
      return typeof data.room === 'string' && typeof data.peerId === 'string'
    case 'peers':
    case 'new-peer':
    case 'peer-left':
      return typeof data.count === 'number' || typeof data.peers === 'number'
    case 'waiting':
      return true
    case 'error':
      return typeof data.message === 'string'
    case 'offer':
    case 'answer':
      return isSessionDescription(data[data.type === 'offer' ? 'offer' : 'answer'])
    default:
      return data.candidate === null || isPlainObject(data.candidate) // candidate
  }
}

export function parseSignalingClientMessage(raw: string): SignalingClientMessage | null {
  try {
    const data: unknown = JSON.parse(raw)
    return isSignalingClientMessage(data) ? data : null
  } catch {
    return null
  }
}

export function parseSignalingServerMessage(raw: string): SignalingServerMessage | null {
  try {
    const data: unknown = JSON.parse(raw)
    return isSignalingServerMessage(data) ? data : null
  } catch {
    return null
  }
}

export function parseDataChannelJsonMessage(raw: string): DataChannelJsonMessage | null {
  try {
    const data: unknown = JSON.parse(raw)
    if (!isPlainObject(data)) return null
    switch (data.type) {
      case 'file-start':
      case 'file-end':
      case 'file-received':
      case 'progress-update':
      case 'text':
        return data as unknown as DataChannelJsonMessage
      case 'resume-query':
        return isResumeQueryMessage(data) ? data : null
      case 'resume-state':
        return isResumeStateMessage(data) ? data : null
      default:
        return null
    }
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// 断点续传消息的深度守卫（segments 结构会被领域逻辑直接信任，必须校验）
// ---------------------------------------------------------------------------

function isNonNegativeSafeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function isResumeQueryMessage(data: unknown): data is ResumeQueryMessage {
  if (!isPlainObject(data) || data.type !== 'resume-query') return false
  if (typeof data.sessionId !== 'string' || data.sessionId.length === 0) return false
  if (typeof data.name !== 'string') return false
  if (!isNonNegativeSafeNumber(data.size)) return false
  return data.sha256 === undefined || typeof data.sha256 === 'string'
}

export function isResumeStateMessage(data: unknown): data is ResumeStateMessage {
  if (!isPlainObject(data) || data.type !== 'resume-state') return false
  if (typeof data.sessionId !== 'string' || data.sessionId.length === 0) return false
  if (typeof data.accepted !== 'boolean') return false
  if (!Array.isArray(data.segments)) return false
  for (const seg of data.segments) {
    if (!isPlainObject(seg)) return false
    if (!isNonNegativeSafeNumber(seg.channelId)) return false
    if (!isNonNegativeSafeNumber(seg.startOffset)) return false
    if (!isNonNegativeSafeNumber(seg.endOffset)) return false
    if (!isNonNegativeSafeNumber(seg.receivedBytes)) return false
    if (seg.endOffset < seg.startOffset) return false
    // 已收字节数不能超过该区间容量
    if (seg.receivedBytes > seg.endOffset - seg.startOffset) return false
  }
  return true
}
