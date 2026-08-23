import type { ResumeSegmentState } from '../../../shared/protocol'
import type { ChannelRange } from './computeChannelRanges'

/** 单通道续传点：resumeOffset 为该通道应从哪个绝对偏移继续发送 */
export interface ResumePoint {
  channelId: number
  startOffset: number
  endOffset: number
  resumeOffset: number
}

/**
 * 依据接收端回报的分段长度计算各通道续传点。
 *
 * 匹配规则：每个区间必须找到 channelId、startOffset、endOffset 完全一致的
 * 分段回报 —— 边界一致才能证明两端使用相同的通道切分方案（channelCount
 * 相同）。任一区间无匹配（含切分方案变化）返回 null，调用方应整体重发。
 *
 * receivedBytes 由协议守卫保证 ∈ [0, end-start]；此处仍做钳制防御。
 */
export function computeResumePoints(
  ranges: ChannelRange[],
  segments: ResumeSegmentState[],
): ResumePoint[] | null {
  const byChannel = new Map<number, ResumeSegmentState>()
  for (const seg of segments) byChannel.set(seg.channelId, seg)

  const points: ResumePoint[] = []
  for (const range of ranges) {
    const seg = byChannel.get(range.channelId)
    if (!seg) return null
    if (seg.startOffset !== range.startOffset || seg.endOffset !== range.endOffset) return null
    const capacity = range.endOffset - range.startOffset
    const received = Math.min(Math.max(seg.receivedBytes, 0), capacity)
    points.push({
      channelId: range.channelId,
      startOffset: range.startOffset,
      endOffset: range.endOffset,
      resumeOffset: range.startOffset + received,
    })
  }
  return points
}

/** 全部通道均已到齐（无需再发任何字节）时返回 true */
export function isFullyResumed(points: ResumePoint[]): boolean {
  return points.every((p) => p.resumeOffset >= p.endOffset)
}

/**
 * 会话标识回退派生：发送端 SHA-256 计算失败时，
 * 用 文件名:大小:修改时间 构造跨刷新稳定的次级标识。
 */
export function deriveFallbackSessionId(name: string, size: number, lastModified: number): string {
  return `${name}:${size}:${lastModified}`
}

/** 会话标识：优先内容哈希（最稳），失败时回退元数据组合 */
export function deriveSessionId(
  sha256: string | undefined,
  name: string,
  size: number,
  lastModified: number,
): string {
  return sha256 ?? deriveFallbackSessionId(name, size, lastModified)
}
