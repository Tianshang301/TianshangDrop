import { describe, expect, it } from 'vitest'
import { sha256 } from 'js-sha256'
import type { DataChannelJsonMessage } from '../../../shared/protocol'
import type { ResumeSegmentAppender, ResumeStore } from '../../core/file/resumeStore'
import type { StoredResumeMeta } from '../../core/file/resumeStore'
import { MemoryResumeStore } from '../../core/file/resumeStore'
import { FileEngine } from '../../core/file/FileEngine'
import type { RtcEngine } from '../../core/rtc/RtcEngine'
import { createInitialState, createStore, type AppStore } from '../../state/store'
import { TransferService } from './TransferService'

function textBuf(text: string): ArrayBuffer {
  return new TextEncoder().encode(text).buffer as ArrayBuffer
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * 给存储操作注入人为延迟，模拟真实 OPFS I/O 的异步窗口：
 * file-start 处理尚未完成时，后续分片/file-end 事件已经到达。
 */
class DelayedResumeStore implements ResumeStore {
  readonly available = true as const
  constructor(
    private readonly inner: ResumeStore,
    private readonly delayMs: number,
  ) {}
  private async lag(): Promise<void> {
    await sleep(this.delayMs)
  }
  async load(sessionId: string): Promise<StoredResumeMeta | null> {
    await this.lag()
    return this.inner.load(sessionId)
  }
  async saveMeta(meta: StoredResumeMeta): Promise<void> {
    await this.lag()
    await this.inner.saveMeta(meta)
  }
  async openSegment(
    sessionId: string,
    channelId: number,
    expectedPrefix: number,
  ): Promise<ResumeSegmentAppender | null> {
    await this.lag()
    return this.inner.openSegment(sessionId, channelId, expectedPrefix)
  }
  async assemble(sessionId: string, mimeType: string): Promise<Blob | null> {
    return this.inner.assemble(sessionId, mimeType)
  }
  async remove(sessionId: string): Promise<void> {
    return this.inner.remove(sessionId)
  }
  async listSessions(): Promise<Array<{ sessionId: string; createdAt: number }>> {
    return this.inner.listSessions()
  }
}

interface Fixture {
  service: TransferService
  store: AppStore
  sentControl: DataChannelJsonMessage[]
}

function makeService(delayMs: number): Fixture {
  const store = createStore(createInitialState(null))
  const sentControl: DataChannelJsonMessage[] = []
  const rtc = {
    sendControl: (message: DataChannelJsonMessage): void => {
      sentControl.push(message)
    },
    openTransferChannels: [],
  } as unknown as RtcEngine
  const service = new TransferService({
    store,
    rtc,
    fileEngine: new FileEngine(),
    resumeStore: new DelayedResumeStore(new MemoryResumeStore(), delayMs),
  })
  return { service, store, sentControl }
}

function fileStart(
  overrides: Partial<Extract<DataChannelJsonMessage, { type: 'file-start' }>> = {},
): Extract<DataChannelJsonMessage, { type: 'file-start' }> {
  return {
    type: 'file-start',
    fileId: 'f-race',
    name: 'a.bin',
    size: 6,
    mimeType: 'application/octet-stream',
    sessionId: 's-race',
    channelId: 0,
    channelCount: 1,
    startOffset: 0,
    endOffset: 6,
    ...overrides,
  }
}

describe('入站事件串行化（下载必败竞态回归锁）', () => {
  it('file-start 处理未完成时到达的分片与 file-end 不丢失，最终校验通过可下载', async () => {
    const { service, store, sentControl } = makeService(25)

    // 模拟线上顺序：file-start 紧跟分片、分片紧跟 file-end，
    // 且不等待前一个事件处理完成（即发即忘的真实行为）
    const pending = [
      service.handleControlMessage(fileStart({ sha256: sha256('AAAABB') })),
      service.handleBinaryChunk(textBuf('AAAA'), 0),
      service.handleBinaryChunk(textBuf('BB'), 0),
      service.handleControlMessage({
        type: 'file-end',
        fileId: 'f-race',
        channelId: 0,
        size: 6,
        name: 'a.bin',
      }),
    ]
    await Promise.all(pending)

    const item = store.getState().receiveTransfers.find((t) => t.id === 'f-race')
    expect(item?.status).toBe('completed')
    expect(item?.transferred).toBe(6)
    expect(item?.verified).toBe('ok')
    expect(item?.blob).not.toBeNull()
    expect(await item!.blob!.text()).toBe('AAAABB')
    expect(sentControl.some((m) => m.type === 'file-received')).toBe(true)
  })

  it('无声明哈希时同样完整落盘并可下载', async () => {
    const { service, store } = makeService(15)

    const pending = [
      service.handleControlMessage(fileStart({ sessionId: undefined, sha256: undefined })),
      service.handleBinaryChunk(textBuf('XYZ'), 0),
      service.handleControlMessage({
        type: 'file-end',
        fileId: 'f-race',
        channelId: 0,
        size: 3,
        name: 'a.bin',
      }),
    ]
    await Promise.all(pending)

    const item = store.getState().receiveTransfers.find((t) => t.id === 'f-race')
    expect(item?.status).toBe('completed')
    expect(await item!.blob!.text()).toBe('XYZ')
  })

  it('连接断开重置串行链后仍可正常接收新文件', async () => {
    const { service, store } = makeService(5)
    service.onConnectionLost()

    const pending = [
      service.handleControlMessage(
        fileStart({ fileId: 'f-2', sessionId: 's-2', size: 2, endOffset: 2, sha256: sha256('OK') }),
      ),
      service.handleBinaryChunk(textBuf('OK'), 0),
      service.handleControlMessage({
        type: 'file-end',
        fileId: 'f-2',
        channelId: 0,
        size: 2,
        name: 'a.bin',
      }),
    ]
    await Promise.all(pending)

    const item = store.getState().receiveTransfers.find((t) => t.id === 'f-2')
    expect(item?.status).toBe('completed')
    expect(await item!.blob!.text()).toBe('OK')
  })
})
