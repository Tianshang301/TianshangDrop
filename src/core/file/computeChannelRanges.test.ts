import { describe, expect, it } from 'vitest'
import { computeChannelRanges } from './computeChannelRanges'

describe('computeChannelRanges', () => {
  it('空文件返回单个 [0,0) 区间（保持控制流完整）', () => {
    expect(computeChannelRanges(0, 1)).toEqual([{ channelId: 0, startOffset: 0, endOffset: 0 }])
    expect(computeChannelRanges(0, 4)).toEqual([{ channelId: 0, startOffset: 0, endOffset: 0 }])
  })

  it('单通道覆盖整个文件', () => {
    expect(computeChannelRanges(1024, 1)).toEqual([
      { channelId: 0, startOffset: 0, endOffset: 1024 },
    ])
  })

  it('两通道均匀切分', () => {
    const ranges = computeChannelRanges(2048, 2)
    expect(ranges).toEqual([
      { channelId: 0, startOffset: 0, endOffset: 1024 },
      { channelId: 1, startOffset: 1024, endOffset: 2048 },
    ])
  })

  it('余数归入尾部区间且无缝无重叠', () => {
    const ranges = computeChannelRanges(10, 3) // rangeSize = ceil(10/3) = 4
    expect(ranges).toEqual([
      { channelId: 0, startOffset: 0, endOffset: 4 },
      { channelId: 1, startOffset: 4, endOffset: 8 },
      { channelId: 2, startOffset: 8, endOffset: 10 },
    ])

    // 通用性质：连续覆盖、不重叠、并集等于 [0, total)
    for (let total = 1; total <= 50; total++) {
      for (const count of [1, 2, 3, 5, 8]) {
        const rs = computeChannelRanges(total, count)
        let cursor = 0
        for (const r of rs) {
          expect(r.startOffset).toBe(cursor)
          cursor = r.endOffset
        }
        expect(cursor).toBe(total)
      }
    }
  })

  it('通道数远大于文件大小时过滤掉空区间', () => {
    const ranges = computeChannelRanges(3, 8) // rangeSize = 1 → 只有 3 个非空区间
    expect(ranges).toHaveLength(3)
    expect(ranges.map((r) => r.channelId)).toEqual([0, 1, 2])
  })

  it('channelCount 非法输入按 1 处理', () => {
    expect(computeChannelRanges(100, 0)).toEqual([{ channelId: 0, startOffset: 0, endOffset: 100 }])
    expect(computeChannelRanges(100, -3)).toEqual([
      { channelId: 0, startOffset: 0, endOffset: 100 },
    ])
  })

  it('负数或非整数 totalSize 抛出 RangeError', () => {
    expect(() => computeChannelRanges(-1, 1)).toThrow(RangeError)
    expect(() => computeChannelRanges(1.5, 1)).toThrow(RangeError)
    expect(() => computeChannelRanges(Number.NaN, 1)).toThrow(RangeError)
  })
})
