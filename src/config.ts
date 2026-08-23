import type { IceServerConfig } from '../shared/protocol'

/** 单个数据通道分片大小（字节） */
export const CHUNK_SIZE = 256 * 1024

/** 发送前预读的分片数量（流水线深度） */
export const BUFFER_AHEAD = 32

/** 并行文件传输数据通道数 */
export const PARALLEL_CHANNELS = 1

/** 控制通道数：进度回传通道 + 文本同步通道 */
export const CONTROL_CHANNELS = 2

/** 进度回传专用通道标签 */
export const PROGRESS_CHANNEL_LABEL = 'progress'

/** 文本/剪贴板同步通道标签 */
export const TEXT_CHANNEL_LABEL = 'text'

/** 文本消息历史上限 */
export const TEXT_HISTORY_LIMIT = 200

/** DataChannel 缓冲区低水位线 */
export const BUFFER_LOW_THRESHOLD = 512 * 1024

/** 接收端向发送端广播进度的间隔（毫秒） */
export const PROGRESS_BROADCAST_INTERVAL_MS = 200

// ---------------------------------------------------------------------------
// 断点续传（OPFS 持久化）
// ---------------------------------------------------------------------------

/** OPFS 中续传数据的根目录名 */
export const RESUME_DIR_NAME = 'tianshangdrop-resume'

/** 会话目录内元数据文件名 */
export const RESUME_META_FILENAME = 'meta.json'

/** 通道分段文件名前缀（完整名 seg-<channelId>） */
export const RESUME_SEGMENT_PREFIX = 'seg-'

/** 残留续传会话的保留时长（超期在启动时清理） */
export const RESUME_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/** 发送端等待接收端 resume-state 回复的超时（毫秒），超时按整体重发处理 */
export const RESUME_QUERY_TIMEOUT_MS = 3000

/**
 * 内置 ICE 配置：/api/config 不可达时的兜底（与旧版硬编码一致）。
 * 跨网络（TURN）支持将在阶段 2 通过服务端配置下发实现。
 */
export const DEFAULT_ICE_SERVERS: IceServerConfig[] = [
  {
    urls: [
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
      'stun:stun2.l.google.com:19302',
      'stun:stun3.l.google.com:19302',
      'stun:stun4.l.google.com:19302',
    ],
  },
]
