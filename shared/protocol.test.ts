import { describe, expect, it } from 'vitest'
import {
  isResumeQueryMessage,
  isResumeStateMessage,
  isSignalingClientMessage,
  isSignalingServerMessage,
  parseDataChannelJsonMessage,
  parseSignalingClientMessage,
  parseSignalingServerMessage,
} from './protocol'

describe('isSignalingClientMessage', () => {
  it('接受合法的 join 消息', () => {
    expect(isSignalingClientMessage({ type: 'join', room: 'abc123' })).toBe(true)
  })

  it('拒绝缺少 room 的 join', () => {
    expect(isSignalingClientMessage({ type: 'join' })).toBe(false)
    expect(isSignalingClientMessage({ type: 'join', room: '' })).toBe(false)
  })

  it('拒绝 sdp 缺失的 offer', () => {
    expect(isSignalingClientMessage({ type: 'offer', offer: { type: 'offer' } })).toBe(false)
  })

  it('接受合法的 offer / answer / candidate / leave', () => {
    const offer = { type: 'offer', offer: { type: 'offer', sdp: 'v=0...' } }
    const answer = { type: 'answer', answer: { type: 'answer', sdp: 'v=0...' } }
    const candidate = { type: 'candidate', candidate: { candidate: 'candidate:1' } }
    expect(isSignalingClientMessage(offer)).toBe(true)
    expect(isSignalingClientMessage(answer)).toBe(true)
    expect(isSignalingClientMessage(candidate)).toBe(true)
    expect(isSignalingClientMessage({ type: 'leave' })).toBe(true)
  })

  it('拒绝未知类型与非对象输入', () => {
    expect(isSignalingClientMessage({ type: 'hack' })).toBe(false)
    expect(isSignalingClientMessage(null)).toBe(false)
    expect(isSignalingClientMessage('join')).toBe(false)
    expect(isSignalingClientMessage([1, 2])).toBe(false)
  })
})

describe('isSignalingServerMessage', () => {
  it('接受合法的服务端消息', () => {
    expect(isSignalingServerMessage({ type: 'waiting' })).toBe(true)
    expect(isSignalingServerMessage({ type: 'peers', peers: 1 })).toBe(true)
    expect(isSignalingServerMessage({ type: 'new-peer', count: 2 })).toBe(true)
    expect(isSignalingServerMessage({ type: 'peer-left', count: 1 })).toBe(true)
    expect(isSignalingServerMessage({ type: 'joined', room: 'r1', peerId: 'p1' })).toBe(true)
    expect(isSignalingServerMessage({ type: 'error', message: 'x' })).toBe(true)
    expect(isSignalingServerMessage({ type: 'offer', offer: { type: 'offer', sdp: 'v=0' } })).toBe(
      true,
    )
  })

  it('拒绝缺少 message 的 error', () => {
    expect(isSignalingServerMessage({ type: 'error' })).toBe(false)
  })
})

describe('parse 辅助函数', () => {
  it('parseSignalingClientMessage 解析合法 JSON', () => {
    const raw = JSON.stringify({ type: 'join', room: 'room1' })
    const parsed = parseSignalingClientMessage(raw)
    expect(parsed).toEqual({ type: 'join', room: 'room1' })
  })

  it('parseSignalingClientMessage 对非法 JSON 返回 null', () => {
    expect(parseSignalingClientMessage('{broken')).toBeNull()
    expect(parseSignalingClientMessage('"str"')).toBeNull()
  })

  it('parseSignalingServerMessage 解析并校验消息', () => {
    const parsed = parseSignalingServerMessage(JSON.stringify({ type: 'peers', peers: 3 }))
    expect(parsed).toEqual({ type: 'peers', peers: 3 })
    expect(parseSignalingServerMessage(JSON.stringify({ type: 'bogus' }))).toBeNull()
  })
})

describe('parseDataChannelJsonMessage', () => {
  it('识别全部五种控制消息', () => {
    expect(
      parseDataChannelJsonMessage(
        JSON.stringify({
          type: 'file-start',
          fileId: 'f1',
          name: 'a.txt',
          relativePath: 'docs/a.txt',
          sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
          size: 1,
          mimeType: 'text/plain',
          channelId: 0,
          channelCount: 1,
          startOffset: 0,
          endOffset: 1,
        }),
      )?.type,
    ).toBe('file-start')
    expect(
      parseDataChannelJsonMessage(
        JSON.stringify({ type: 'file-end', fileId: 'f1', channelId: 0, size: 1, name: 'a.txt' }),
      )?.type,
    ).toBe('file-end')
    expect(
      parseDataChannelJsonMessage(JSON.stringify({ type: 'file-received', fileId: 'f1' }))?.type,
    ).toBe('file-received')
    expect(
      parseDataChannelJsonMessage(
        JSON.stringify({ type: 'progress-update', fileId: 'f1', bytesReceived: 1, totalSize: 2 }),
      )?.type,
    ).toBe('progress-update')
    expect(
      parseDataChannelJsonMessage(
        JSON.stringify({ type: 'text', textId: 't1', content: '你好', sentAt: 123 }),
      ),
    ).toEqual({ type: 'text', textId: 't1', content: '你好', sentAt: 123 })
  })

  it('识别续传控制消息并做深度校验', () => {
    const query = JSON.stringify({
      type: 'resume-query',
      sessionId: 'abc123',
      name: 'big.bin',
      size: 1024,
      sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    })
    expect(parseDataChannelJsonMessage(query)?.type).toBe('resume-query')

    const state = JSON.stringify({
      type: 'resume-state',
      sessionId: 'abc123',
      accepted: true,
      segments: [{ channelId: 0, startOffset: 0, endOffset: 1024, receivedBytes: 512 }],
    })
    expect(parseDataChannelJsonMessage(state)?.type).toBe('resume-state')

    // receivedBytes 超过区间容量 → 深度校验失败返回 null
    const badState = JSON.stringify({
      type: 'resume-state',
      sessionId: 'abc123',
      accepted: true,
      segments: [{ channelId: 0, startOffset: 0, endOffset: 100, receivedBytes: 200 }],
    })
    expect(parseDataChannelJsonMessage(badState)).toBeNull()

    // 缺少 sessionId → 校验失败
    const noSession = JSON.stringify({ type: 'resume-query', name: 'x', size: 1 })
    expect(parseDataChannelJsonMessage(noSession)).toBeNull()
  })

  it('拒绝未知类型与非法 JSON', () => {
    expect(parseDataChannelJsonMessage(JSON.stringify({ type: 'nope' }))).toBeNull()
    expect(parseDataChannelJsonMessage('not json')).toBeNull()
  })
})

describe('isResumeQueryMessage / isResumeStateMessage', () => {
  it('接受合法的 resume-query（sha256 可省略）', () => {
    expect(
      isResumeQueryMessage({ type: 'resume-query', sessionId: 's1', name: 'a', size: 0 }),
    ).toBe(true)
    expect(
      isResumeQueryMessage({
        type: 'resume-query',
        sessionId: 's1',
        name: 'a',
        size: 5,
        sha256: 'x',
      }),
    ).toBe(true)
  })

  it('拒绝字段缺失或类型非法的 resume-query', () => {
    expect(isResumeQueryMessage({ type: 'resume-query', name: 'a', size: 1 })).toBe(false)
    expect(isResumeQueryMessage({ type: 'resume-query', sessionId: '', name: 'a', size: 1 })).toBe(
      false,
    )
    expect(
      isResumeQueryMessage({ type: 'resume-query', sessionId: 's', name: 'a', size: -1 }),
    ).toBe(false)
    expect(isResumeQueryMessage(null)).toBe(false)
  })

  it('接受合法的 resume-state', () => {
    expect(
      isResumeStateMessage({
        type: 'resume-state',
        sessionId: 's1',
        accepted: false,
        segments: [],
      }),
    ).toBe(true)
    expect(
      isResumeStateMessage({
        type: 'resume-state',
        sessionId: 's1',
        accepted: true,
        segments: [
          { channelId: 0, startOffset: 0, endOffset: 512, receivedBytes: 512 },
          { channelId: 1, startOffset: 512, endOffset: 1024, receivedBytes: 0 },
        ],
      }),
    ).toBe(true)
  })

  it('拒绝结构损坏的 resume-state', () => {
    expect(isResumeStateMessage({ type: 'resume-state', sessionId: 's', accepted: 'yes' })).toBe(
      false,
    )
    expect(isResumeStateMessage({ type: 'resume-state', sessionId: 's', accepted: true })).toBe(
      false,
    )
    expect(
      isResumeStateMessage({
        type: 'resume-state',
        sessionId: 's',
        accepted: true,
        segments: [{ channelId: 0, startOffset: 10, endOffset: 5, receivedBytes: 0 }],
      }),
    ).toBe(false)
    expect(
      isResumeStateMessage({
        type: 'resume-state',
        sessionId: 's',
        accepted: true,
        segments: [{ channelId: 0, startOffset: 0, endOffset: 5 }],
      }),
    ).toBe(false)
  })
})
