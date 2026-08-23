import { describe, expect, it } from 'vitest'
import { computeChannelRanges } from './computeChannelRanges'
import {
  computeResumePoints,
  deriveFallbackSessionId,
  deriveSessionId,
  isFullyResumed,
} from './resumeMath'

describe('computeResumePoints', () => {
  it('全部区间匹配时返回各通道续传点', () => {
    const ranges = computeChannelRanges(1000, 2)
    const points = computeResumePoints(ranges, [
      { channelId: 0, startOffset: 0, endOffset: 500, receivedBytes: 256 },
      { channelId: 1, startOffset: 500, endOffset: 1000, receivedBytes: 0 },
    ])
    expect(points).toEqual([
      { channelId: 0, startOffset: 0, endOffset: 500, resumeOffset: 256 },
      { channelId: 1, startOffset: 500, endOffset: 1000, resumeOffset: 500 },
    ])
  })

  it('区间边界不一致（切分方案变化）返回 null', () => {
    const ranges = computeChannelRanges(1000, 2)
    // 接收端按 4 通道切分，边界对不上
    const points = computeResumePoints(ranges, [
      { channelId: 0, startOffset: 0, endOffset: 250, receivedBytes: 250 },
    ])
    expect(points).toBeNull()
  })

  it('缺少任一区间的回报返回 null', () => {
    const ranges = computeChannelRanges(1000, 2)
    const points = computeResumePoints(ranges, [
      { channelId: 1, startOffset: 500, endOffset: 1000, receivedBytes: 10 },
    ])
    expect(points).toBeNull()
  })

  it('receivedBytes 超容量时钳制到区间末端', () => {
    const ranges = computeChannelRanges(100, 1)
    const points = computeResumePoints(ranges, [
      { channelId: 0, startOffset: 0, endOffset: 100, receivedBytes: 999 },
    ])
    expect(points![0]!.resumeOffset).toBe(100)
  })

  it('空文件的单个零区间可正常匹配', () => {
    const ranges = computeChannelRanges(0, 1)
    const points = computeResumePoints(ranges, [
      { channelId: 0, startOffset: 0, endOffset: 0, receivedBytes: 0 },
    ])
    expect(points).toEqual([{ channelId: 0, startOffset: 0, endOffset: 0, resumeOffset: 0 }])
    expect(isFullyResumed(points!)).toBe(true)
  })
})

describe('isFullyResumed', () => {
  it('所有通道到齐返回 true，否则 false', () => {
    expect(
      isFullyResumed([
        { channelId: 0, startOffset: 0, endOffset: 100, resumeOffset: 100 },
        { channelId: 1, startOffset: 100, endOffset: 200, resumeOffset: 200 },
      ]),
    ).toBe(true)
    expect(
      isFullyResumed([{ channelId: 0, startOffset: 0, endOffset: 100, resumeOffset: 64 }]),
    ).toBe(false)
  })
})

describe('deriveSessionId', () => {
  it('优先使用内容哈希', () => {
    expect(deriveSessionId('deadbeef', 'a.bin', 10, 123)).toBe('deadbeef')
  })

  it('无哈希时回退 name:size:lastModified', () => {
    expect(deriveSessionId(undefined, 'a.bin', 10, 123)).toBe('a.bin:10:123')
    expect(deriveFallbackSessionId('a.bin', 10, 123)).toBe('a.bin:10:123')
  })
})
