/** 通道字节区间：channelId 为区间槽位号，两端通过 channelCount 保持一致 */
export interface ChannelRange {
  channelId: number
  startOffset: number
  endOffset: number
}

/**
 * 将 [0, totalSize) 均分为 channelCount 个区间。
 * - 空文件返回单个 [0,0) 区间（保证 file-start/file-end 控制流仍然完整）
 * - 尾部区间自动截断到 totalSize，不会产生空区间
 */
export function computeChannelRanges(totalSize: number, channelCount: number): ChannelRange[] {
  if (!Number.isSafeInteger(totalSize) || totalSize < 0) {
    throw new RangeError(`totalSize 非法: ${totalSize}`)
  }
  const count = Math.max(1, Math.floor(channelCount))
  if (totalSize === 0) {
    return [{ channelId: 0, startOffset: 0, endOffset: 0 }]
  }
  const rangeSize = Math.ceil(totalSize / count)
  const ranges: ChannelRange[] = []
  for (let i = 0; i < count; i++) {
    const start = i * rangeSize
    if (start >= totalSize) break
    ranges.push({
      channelId: i,
      startOffset: start,
      endOffset: Math.min(start + rangeSize, totalSize),
    })
  }
  return ranges
}
