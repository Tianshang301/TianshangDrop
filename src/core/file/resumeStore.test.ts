import { describe, expect, it } from 'vitest'
import { MemoryResumeStore, segmentFileName } from './resumeStore'
import type { StoredResumeMeta } from './resumeStore'

function makeMeta(overrides: Partial<StoredResumeMeta> = {}): StoredResumeMeta {
  return {
    sessionId: 'session-1',
    name: 'big.bin',
    size: 1000,
    createdAt: 1700000000000,
    segments: [
      { channelId: 0, startOffset: 0, endOffset: 500, receivedBytes: 0 },
      { channelId: 1, startOffset: 500, endOffset: 1000, receivedBytes: 0 },
    ],
    ...overrides,
  }
}

function buf(text: string): ArrayBuffer {
  return new TextEncoder().encode(text).buffer as ArrayBuffer
}

async function joined(store: MemoryResumeStore, sessionId: string): Promise<string> {
  const blob = await store.assemble(sessionId, 'application/octet-stream')
  return await (blob as Blob).text()
}

describe('MemoryResumeStore', () => {
  it('未保存过元数据时 load 返回 null', async () => {
    const store = new MemoryResumeStore(1)
    expect(await store.load('missing')).toBeNull()
  })

  it('saveMeta 后 load 返回一致内容；receivedBytes 回填实际落盘值', async () => {
    const store = new MemoryResumeStore(1)
    const meta = makeMeta({ segments: [makeMeta().segments[0]!] })
    await store.saveMeta(meta)

    const appender = await store.openSegment('session-1', 0, 0)
    expect(appender).not.toBeNull()
    await appender!.append(buf('hello'))
    await appender!.close()

    // 元数据里 receivedBytes=0，load 应以实际落盘的 5 字节回填
    expect(await store.load('session-1')).toMatchObject({
      sessionId: 'session-1',
      segments: [{ channelId: 0, startOffset: 0, endOffset: 500, receivedBytes: 5 }],
    })
  })

  it('load 的 receivedBytes 向下对齐到分片边界（半截尾块不可信）', async () => {
    const store = new MemoryResumeStore(4) // 以 4 字节模拟分片粒度
    await store.saveMeta(makeMeta({ segments: [makeMeta().segments[0]!] }))
    const appender = (await store.openSegment('session-1', 0, 0))!
    await appender!.append(buf('abcdef')) // 6 字节 → 对齐后 4
    await appender!.close()

    expect(await store.load('session-1')).toMatchObject({
      segments: [{ channelId: 0, receivedBytes: 4 }],
    })
  })

  it('openSegment 前缀校验：文件更短返回 null，相同可继续追加', async () => {
    const store = new MemoryResumeStore(1)
    await store.saveMeta(makeMeta())
    const first = (await store.openSegment('session-1', 0, 0))!
    await first.append(buf('abcde'))
    await first.close()

    // 声明的前缀超过实际落盘 → 拒绝打开
    expect(await store.openSegment('session-1', 0, 6)).toBeNull()

    // 与实际一致 → 续接追加
    const second = (await store.openSegment('session-1', 0, 5))!
    await second.append(buf('fgh'))
    await second.close()
    expect(await joined(store, 'session-1')).toBe('abcdefgh')
  })

  it('openSegment 截断语义：现有内容长于声明前缀时截断后续写', async () => {
    const store = new MemoryResumeStore(1)
    await store.saveMeta(makeMeta({ segments: [makeMeta().segments[0]!] }))
    const first = (await store.openSegment('session-1', 0, 0))!
    await first.append(buf('abcdef'))
    await first.close()

    // 发送端权威决定只保留前 4 字节 → 追加从第 4 字节开始
    const second = (await store.openSegment('session-1', 0, 4))!
    await second.append(buf('XY'))
    await second.close()
    expect(await joined(store, 'session-1')).toBe('abcdXY')
  })

  it('assemble 按 channelId 升序合并全部分段', async () => {
    const store = new MemoryResumeStore()
    await store.saveMeta(makeMeta())
    const a = (await store.openSegment('session-1', 0, 0))!
    await a.append(buf('AAAA'))
    await a.close()
    const b = (await store.openSegment('session-1', 1, 0))!
    await b.append(buf('BBBB'))
    await b.close()

    const blob = await store.assemble('session-1', 'text/plain')
    expect(blob).not.toBeNull()
    expect(blob!.type).toBe('text/plain')
    expect(await blob!.text()).toBe('AAAABBBB')
  })

  it('remove 后会话消失；listSessions 返回残留会话与时间', async () => {
    const store = new MemoryResumeStore()
    await store.saveMeta(makeMeta({ sessionId: 's-a' }))
    await store.saveMeta(makeMeta({ sessionId: 's-b', createdAt: 42 }))

    let listed = await store.listSessions()
    expect(listed.map((s) => s.sessionId).sort()).toEqual(['s-a', 's-b'])
    expect(listed.find((s) => s.sessionId === 's-b')?.createdAt).toBe(42)

    await store.remove('s-a')
    listed = await store.listSessions()
    expect(listed.map((s) => s.sessionId)).toEqual(['s-b'])
    expect(await store.load('s-a')).toBeNull()
  })

  it('关闭后 append 抛错（防静默丢失）', async () => {
    const store = new MemoryResumeStore()
    await store.saveMeta(makeMeta())
    const appender = (await store.openSegment('session-1', 0, 0))!
    await appender.close()
    await expect(appender.append(buf('x'))).rejects.toThrow('分段流已关闭')
  })

  it('segmentFileName 生成稳定命名', () => {
    expect(segmentFileName(0)).toBe('seg-0')
    expect(segmentFileName(12)).toBe('seg-12')
  })
})
