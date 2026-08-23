import { describe, expect, it } from 'vitest'
import { channelSlotFromLabel, PROGRESS_CHANNEL_SLOT, TEXT_CHANNEL_SLOT } from './RtcEngine'

describe('channelSlotFromLabel', () => {
  it('文件通道按 label 后缀解析槽位（跨端稳定，与协商 id 无关）', () => {
    expect(channelSlotFromLabel('fileTransfer-0')).toBe(0)
    expect(channelSlotFromLabel('fileTransfer-3')).toBe(3)
  })

  it('进度/文本通道返回保留槽位号', () => {
    expect(channelSlotFromLabel('progress')).toBe(PROGRESS_CHANNEL_SLOT)
    expect(channelSlotFromLabel('text')).toBe(TEXT_CHANNEL_SLOT)
    expect(PROGRESS_CHANNEL_SLOT).not.toBe(TEXT_CHANNEL_SLOT)
  })

  it('未知标签返回 -1', () => {
    expect(channelSlotFromLabel('unknown')).toBe(-1)
    expect(channelSlotFromLabel('fileTransfer-')).toBe(-1)
    expect(channelSlotFromLabel('fileTransfer-x')).toBe(-1)
  })

  it('回归：真实浏览器可能把 fileTransfer-0 协商到 id=1，label 解析不受影响', () => {
    // 曾因用 RTCDataChannel.id 作分段键导致接收文件恒为空
    const label = 'fileTransfer-0'
    expect(label.startsWith('fileTransfer')).toBe(true)
    expect(channelSlotFromLabel(label)).toBe(0)
  })
})
