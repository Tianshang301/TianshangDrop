import type {
  DataChannelJsonMessage,
  FileStartMessage,
  ResumeQueryMessage,
  ResumeStateMessage,
} from '../../../shared/protocol'
import {
  BUFFER_AHEAD,
  CHUNK_SIZE,
  PROGRESS_BROADCAST_INTERVAL_MS,
  RESUME_QUERY_TIMEOUT_MS,
  RESUME_RETENTION_MS,
} from '../../config'
import { computeChannelRanges, type ChannelRange } from '../../core/file/computeChannelRanges'
import { FileEngine } from '../../core/file/FileEngine'
import type { DroppedItem } from '../../core/file/directoryReader'
import { computeResumePoints, deriveSessionId, type ResumePoint } from '../../core/file/resumeMath'
import type {
  ResumeSegmentAppender,
  ResumeStore,
  StoredResumeMeta,
} from '../../core/file/resumeStore'
import { createHasher, hashFile, hashStream, type HasherInstance } from '../../core/hash/hashUtils'
import type { RtcEngine } from '../../core/rtc/RtcEngine'
import type { AppStore, TransferItem, VerifyResult } from '../../state/store'

interface QueueEntry {
  file: File
  path: string
}

interface ActiveSendRange {
  channelId: number
  channel: RTCDataChannel
  startOffset: number
  endOffset: number
  offset: number
  finished: boolean
  drainResolve: (() => void) | null
  prefetch: ArrayBuffer[]
}

/** 接收端已就绪的续传会话：分段追加流 + 各通道可信前缀 */
interface PreparedResume {
  appenders: Map<number, ResumeSegmentAppender>
  prefixes: Map<number, number>
}

interface ReceivingState {
  fileId: string
  /** 断点续传会话标识；null 表示对端为旧版本（不支持续传） */
  sessionId: string | null
  name: string
  path: string
  size: number
  mimeType: string
  /** OPFS 分段接收上下文；null 表示内存回退模式（从零开始） */
  resume: PreparedResume | null
  chunksByChannel: Map<number, { offset: number; data: ArrayBuffer }[]>
  receivedSize: number
  finishedChannels: Set<number>
  channelCount: number
  broadcastTimer: ReturnType<typeof setInterval> | null
  /** 声明的 SHA-256；null 表示发送端未提供校验 */
  declaredHash: string | null
  /** 接收端流式计算的哈希器 */
  hasher: HasherInstance | null
  /** 发生过续传 → 哈希器只覆盖新到字节，完成后需对最终产物整体重哈希 */
  needsFullRehash: boolean
}

export interface TransferServiceDeps {
  store: AppStore
  rtc: RtcEngine
  fileEngine: FileEngine
  resumeStore: ResumeStore
}

function generateFileId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
}

/**
 * 文件传输服务：发送队列、分片发送循环、接收组装、进度回传、
 * 文件夹路径透传、端到端 SHA-256 完整性校验与 OPFS 断点续传。
 * 纯领域逻辑，不直接操作 DOM；所有状态变化写入 store 由 UI 订阅。
 */
export class TransferService {
  private readonly deps: TransferServiceDeps

  private queue: QueueEntry[] = []
  private pendingFiles: QueueEntry[] = []
  private sendingActive = false
  private receiving: ReceivingState | null = null
  /** 内存接收模式下的 Blob，用于"重新下载" */
  private blobs = new Map<string, Blob>()
  /** 发送端：等待对端 resume-state 回复的挂起请求（按 sessionId） */
  private resumeWaiters = new Map<string, ((message: ResumeStateMessage | null) => void) | null>()
  /** 接收端：resume-query 协商结果与预打开的分段流（按 sessionId） */
  private resumeDecisions = new Map<string, boolean>()
  private preparedResumes = new Map<string, PreparedResume>()
  /** 入站事件串行化链：处理顺序严格等于线上到达顺序（见 handleControlMessage 注释） */
  private recvChain: Promise<void> = Promise.resolve()

  constructor(deps: TransferServiceDeps) {
    this.deps = deps
    void this.pruneStaleSessions()
  }

  // ---------------------------------------------------------------------------
  // 发送队列
  // ---------------------------------------------------------------------------

  /** 普通文件入队（文件选择 / 粘贴），路径取 webkitRelativePath 或文件名 */
  enqueue(files: ArrayLike<File>): void {
    for (const file of Array.from(files)) {
      const relative =
        (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
      this.queue.push({ file, path: relative.replace(/\\/g, '/') })
    }
    this.syncQueue()
  }

  /** 目录拖拽入队（已递归展开并携带相对路径） */
  enqueueDropped(items: DroppedItem[]): void {
    for (const item of items) {
      this.queue.push({ file: item.file, path: item.path })
    }
    this.syncQueue()
  }

  removeFromQueue(index: number): void {
    this.queue.splice(index, 1)
    this.syncQueue()
  }

  get queueSize(): number {
    return this.queue.length
  }

  /** 开始发送队列中的全部文件 */
  sendQueued(): void {
    if (this.queue.length === 0) return
    if (this.deps.rtc.openTransferChannels.length === 0) {
      alert('连接未建立')
      return
    }
    // 始终追加：已有传输进行中不打断当前文件；中断遗留的条目也得以保留
    this.pendingFiles.push(...this.queue)
    this.queue = []
    this.syncQueue()
    if (!this.sendingActive) this.sendNext()
  }

  private syncQueue(): void {
    this.deps.store.update({
      queue: this.queue.map((entry) => ({
        name: entry.file.name,
        size: entry.file.size,
        path: entry.path,
      })),
    })
  }

  private sendNext(): void {
    const entry = this.pendingFiles.shift()
    if (!entry) return
    this.sendingActive = true
    void this.sendFile(entry)
  }

  /** 通道（重新）就绪：自动续传连接中断时遗留的待发文件 */
  onChannelsReady(): void {
    if (!this.sendingActive && this.pendingFiles.length > 0) {
      if (this.deps.rtc.openTransferChannels.length === 0) return
      this.sendNext()
    }
  }

  // ---------------------------------------------------------------------------
  // 发送实现（多通道区间 + 流水线预读 + 背压控制 + 端到端校验和 + 断点续传）
  // ---------------------------------------------------------------------------

  private async sendFile(entry: QueueEntry): Promise<void> {
    const { file, path } = entry
    const channels = this.deps.rtc.openTransferChannels
    if (channels.length === 0 || !channels.every((c) => c.readyState === 'open')) {
      alert('没有可用的数据通道')
      this.sendingActive = false
      return
    }

    const fileId = generateFileId()
    const totalSize = file.size

    this.deps.store.update((state) => ({
      sendTransfers: [
        ...state.sendTransfers,
        {
          id: fileId,
          name: file.name,
          path,
          size: totalSize,
          direction: 'send',
          status: 'transferring',
          transferred: 0,
          blob: null,
          speedText: '正在计算 SHA-256…',
        },
      ],
    }))

    try {
      await this.sendFileBody(fileId, entry, channels)
      this.sendingActive = false
      setTimeout(() => this.sendNext(), 500)
    } catch (err) {
      // 连接中断等失败：条目标记中断并放回队首，重连后自动续传
      console.warn('发送中断:', err)
      this.updateItem(fileId, 'send', {
        status: 'interrupted',
        speedText: '连接中断，重连后自动续传',
      })
      this.pendingFiles.unshift(entry)
      this.sendingActive = false
    }
  }

  private async sendFileBody(
    fileId: string,
    entry: QueueEntry,
    channels: RTCDataChannel[],
  ): Promise<void> {
    const { file, path } = entry
    const totalSize = file.size

    let sha256: string | undefined
    try {
      sha256 = await hashFile(file, (start, end) =>
        this.deps.fileEngine.readSlice(file, start, end),
      )
    } catch (err) {
      console.warn('计算 SHA-256 失败，将以无校验模式发送:', err)
    }
    const sessionId = deriveSessionId(sha256, file.name, totalSize, file.lastModified)
    this.updateItem(fileId, 'send', { speedText: '准备发送...' })

    const ranges = computeChannelRanges(totalSize, channels.length)
    const resumePoints = await this.negotiateResume(sessionId, file.name, totalSize, sha256, ranges)
    const resumedBytes = ranges.map((range, i) => {
      if (!resumePoints) return 0
      const point = resumePoints[i]!
      return Math.max(0, point.resumeOffset - range.startOffset)
    })
    const resumedTotal = resumedBytes.reduce((sum, n) => sum + n, 0)
    const anyResumed = resumedTotal > 0

    const rangesState: ActiveSendRange[] = ranges.map((range, i) => {
      const channel = channels[i]!
      const active: ActiveSendRange = {
        channelId: range.channelId,
        channel,
        startOffset: range.startOffset,
        endOffset: range.endOffset,
        // 续传时从对端已有前缀之后继续
        offset: range.startOffset + (resumePoints ? resumedBytes[i]! : 0),
        finished: false,
        drainResolve: null,
        prefetch: [],
      }
      channel.onbufferedamountlow = () => {
        const resolve = active.drainResolve
        active.drainResolve = null
        resolve?.()
      }
      return active
    })

    const startTime = performance.now()

    for (const range of rangesState) {
      const startMessage: FileStartMessage = {
        type: 'file-start',
        fileId,
        name: file.name,
        ...(path !== file.name ? { relativePath: path } : {}),
        ...(sha256 ? { sha256 } : {}),
        sessionId,
        ...(anyResumed ? { resumedBytes } : {}),
        size: totalSize,
        mimeType: file.type || 'application/octet-stream',
        channelId: range.channelId,
        channelCount: rangesState.length,
        startOffset: range.startOffset,
        endOffset: range.endOffset,
      }
      await this.deps.rtc.sendJson(range.channel, startMessage)
    }

    if (resumedTotal < totalSize) {
      await Promise.all(rangesState.map((range) => this.sendLoop(fileId, file, range)))
    }
    /* 完全续传（对端已有全部字节）：无需再发数据，仅靠 file-end 触发对端合并 */

    const elapsed = (performance.now() - startTime) / 1000
    const sentSize = Math.max(totalSize - resumedTotal, 0)
    const speed = elapsed > 0 ? (sentSize / 1024 / 1024 / elapsed).toFixed(1) : '0'
    const resumeNote = anyResumed ? `，续传 ${Math.floor((resumedTotal / totalSize) * 100)}%` : ''
    this.updateItem(fileId, 'send', {
      status: 'completed',
      transferred: totalSize,
      speedText: `发送完成 (平均速度: ${speed}MB/s${resumeNote}${sha256 ? ', 含 SHA-256 校验' : ''})`,
    })
  }

  private async sendLoop(fileId: string, file: File, range: ActiveSendRange): Promise<void> {
    const { channel } = range

    while (!range.finished && channel.readyState === 'open') {
      while (range.prefetch.length < BUFFER_AHEAD && range.offset < range.endOffset) {
        const end = Math.min(range.offset + CHUNK_SIZE, range.endOffset)
        const data = await this.deps.fileEngine.readSlice(file, range.offset, end)
        if (!data) break
        range.prefetch.push(data)
        range.offset = end
      }

      const chunk = range.prefetch[0]
      if (chunk !== undefined) {
        try {
          await this.deps.rtc.sendBinary(channel, chunk)
          range.prefetch.shift()
        } catch (err) {
          if ((err as DOMException | null)?.name === 'OperationError') {
            await this.waitForDrain(range)
          } else {
            throw err
          }
        }
      } else if (range.offset >= range.endOffset) {
        await this.deps.rtc.sendJson(channel, {
          type: 'file-end',
          fileId,
          channelId: range.channelId,
          size: range.endOffset - range.startOffset,
          name: file.name,
        })
        range.finished = true
        break
      } else {
        await this.waitForDrain(range)
      }
    }
  }

  private waitForDrain(range: ActiveSendRange): Promise<void> {
    if (range.channel.bufferedAmount <= range.channel.bufferedAmountLowThreshold) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      range.drainResolve = resolve
    })
  }

  // ---------------------------------------------------------------------------
  // 断点续传协商
  // ---------------------------------------------------------------------------

  /**
   * 发送端续传协商：询问接收端已有进度并换算为各通道续传点。
   * 任何一步不满足（对端不支持/无进度/切分方案变化/超时）都返回 null
   * —— 语义为"从零整体发送"，与旧版本对端保持兼容。
   */
  private async negotiateResume(
    sessionId: string,
    name: string,
    totalSize: number,
    sha256: string | undefined,
    ranges: ChannelRange[],
  ): Promise<ResumePoint[] | null> {
    const query: ResumeQueryMessage = {
      type: 'resume-query',
      sessionId,
      name,
      size: totalSize,
      ...(sha256 ? { sha256 } : {}),
    }
    const state = await this.requestResumeState(query)
    if (!state || !state.accepted) return null
    return computeResumePoints(ranges, state.segments)
  }

  private requestResumeState(query: ResumeQueryMessage): Promise<ResumeStateMessage | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.resumeWaiters.delete(query.sessionId)
        resolve(null)
      }, RESUME_QUERY_TIMEOUT_MS)
      this.resumeWaiters.set(query.sessionId, (message) => {
        clearTimeout(timer)
        this.resumeWaiters.delete(query.sessionId)
        resolve(message)
      })
      this.deps.rtc.sendControl(query)
    })
  }

  /** 接收端：回应发送端的续传询问（预打开分段流，保证 accepted 即可续传） */
  private async handleResumeQuery(message: ResumeQueryMessage): Promise<void> {
    const { sessionId } = message
    const store = this.deps.resumeStore

    if (!store.available) {
      this.resumeDecisions.set(sessionId, false)
      this.replyResumeState(sessionId, false, [])
      return
    }

    const meta = await store.load(sessionId)
    let usable =
      meta !== null &&
      meta.size === message.size &&
      Date.now() - meta.createdAt <= RESUME_RETENTION_MS
    if (usable && meta!.sha256 && message.sha256) {
      usable = meta!.sha256.toLowerCase() === message.sha256.toLowerCase()
    }
    if (!usable) {
      if (meta) void store.remove(sessionId)
      this.resumeDecisions.set(sessionId, false)
      this.replyResumeState(sessionId, false, [])
      return
    }

    // 预打开全部分段：任何一段打不开都整体拒绝，绝不半续传
    const appenders = new Map<number, ResumeSegmentAppender>()
    const prefixes = new Map<number, number>()
    let ok = true
    for (const seg of meta!.segments) {
      const appender = await store.openSegment(sessionId, seg.channelId, seg.receivedBytes)
      if (!appender) {
        ok = false
        break
      }
      appenders.set(seg.channelId, appender)
      prefixes.set(seg.channelId, seg.receivedBytes)
    }
    if (!ok) {
      for (const appender of appenders.values()) void appender.close()
      this.resumeDecisions.set(sessionId, false)
      this.replyResumeState(sessionId, false, [])
      return
    }

    // 覆盖旧条目前先关闭其分段流（同一会话重复协商时避免双写同一文件）
    const stale = this.preparedResumes.get(sessionId)
    if (stale) {
      for (const appender of stale.appenders.values()) void appender.close()
    }

    this.preparedResumes.set(sessionId, { appenders, prefixes })
    this.resumeDecisions.set(sessionId, true)
    this.replyResumeState(sessionId, true, meta!.segments)
  }

  private replyResumeState(
    sessionId: string,
    accepted: boolean,
    segments: StoredResumeMeta['segments'],
  ): void {
    const state: ResumeStateMessage = {
      type: 'resume-state',
      sessionId,
      accepted,
      segments: segments.map((seg) => ({ ...seg })),
    }
    this.deps.rtc.sendControl(state)
  }

  /** 启动时清理超期残留的续传会话目录 */
  private async pruneStaleSessions(): Promise<void> {
    try {
      const sessions = await this.deps.resumeStore.listSessions()
      const deadline = Date.now() - RESUME_RETENTION_MS
      for (const session of sessions) {
        if (session.createdAt < deadline) {
          await this.deps.resumeStore.remove(session.sessionId)
        }
      }
    } catch (err) {
      console.warn('清理残留续传会话失败:', err)
    }
  }

  // ---------------------------------------------------------------------------
  // 接收实现（file-start/file-end/进度广播/OPFS 分段落盘/流式校验）
  // ---------------------------------------------------------------------------

  /**
   * 入站控制消息。注意：DataChannel 有序，但事件回调即发即忘，而
   * file-start 的处理含异步 OPFS I/O —— 若不串行化，其完成前到达的
   * 分片会因 receiving 未就绪被静默丢弃（曾导致接收文件必然校验失败）。
   * 因此所有入站事件必须经过 recvChain 严格保序。
   */
  handleControlMessage(message: DataChannelJsonMessage): Promise<void> {
    return this.enqueueRecv(() => this.processControl(message))
  }

  /** 入站二进制分片，与控制消息共用同一条保序链 */
  handleBinaryChunk(data: ArrayBuffer, channelId: number): Promise<void> {
    return this.enqueueRecv(() => this.processBinary(data, channelId))
  }

  /** 前序失败不阻塞后续事件，但每个调用方的 Promise 保留自身错误 */
  private enqueueRecv<T>(task: () => Promise<T>): Promise<T> {
    const own = this.recvChain.then(task, task)
    this.recvChain = own.then(
      () => undefined,
      () => undefined,
    )
    return own
  }

  private async processControl(message: DataChannelJsonMessage): Promise<void> {
    switch (message.type) {
      case 'file-start':
        await this.startReceiving(message)
        break
      case 'file-end':
        await this.finishReceivingChannel(message.channelId)
        break
      case 'progress-update':
        this.updateItem(message.fileId, 'send', {
          transferred: Math.min(message.bytesReceived, message.totalSize),
        })
        break
      case 'file-received':
        /* 对端确认，无需处理 */
        break
      case 'text':
        /* 文本消息走 TextService */
        break
      case 'resume-query':
        await this.handleResumeQuery(message)
        break
      case 'resume-state': {
        const waiter = this.resumeWaiters.get(message.sessionId)
        if (waiter) waiter(message)
        break
      }
    }
  }

  private async processBinary(data: ArrayBuffer, channelId: number): Promise<void> {
    const receiving = this.receiving
    if (!receiving) return

    receiving.receivedSize += data.byteLength
    receiving.hasher?.update(new Uint8Array(data))

    if (receiving.resume) {
      const appender = receiving.resume.appenders.get(channelId)
      if (appender) {
        try {
          await appender.append(data)
        } catch (err) {
          // 分段写入失败无法安全回退（前缀已部分落盘），如实标记失败
          console.error('续传分段写入失败:', err)
          this.failReceiving(receiving, '本地存储写入失败')
          return
        }
      } else {
        this.pushChunk(receiving, channelId, data)
      }
    } else {
      this.pushChunk(receiving, channelId, data)
    }

    this.updateItem(receiving.fileId, 'receive', { transferred: receiving.receivedSize })
  }

  private pushChunk(receiving: ReceivingState, channelId: number, data: ArrayBuffer): void {
    let chunks = receiving.chunksByChannel.get(channelId)
    if (!chunks) {
      chunks = []
      receiving.chunksByChannel.set(channelId, chunks)
    }
    chunks.push({ offset: receiving.receivedSize - data.byteLength, data })
  }

  private async startReceiving(message: FileStartMessage): Promise<void> {
    this.stopBroadcast()

    const sessionId = message.sessionId ?? null
    const ranges = computeChannelRanges(message.size, Math.max(1, message.channelCount))

    // 消费 resume-query 阶段预打开的分段流
    let resume: PreparedResume | null = null
    if (sessionId) {
      const prepared = this.preparedResumes.get(sessionId)
      this.preparedResumes.delete(sessionId)
      if (prepared) {
        resume = prepared
      } else if (this.deps.resumeStore.available) {
        // 全新传输：覆写元数据并从零打开分段（前缀 0 会清空残留旧数据）
        const meta: StoredResumeMeta = {
          sessionId,
          name: message.name,
          size: message.size,
          ...(message.sha256 ? { sha256: message.sha256 } : {}),
          createdAt: Date.now(),
          segments: ranges.map((range) => ({
            channelId: range.channelId,
            startOffset: range.startOffset,
            endOffset: range.endOffset,
            receivedBytes: 0,
          })),
        }
        await this.deps.resumeStore.saveMeta(meta)
        const appenders = new Map<number, ResumeSegmentAppender>()
        const prefixes = new Map<number, number>()
        let ok = true
        for (const range of ranges) {
          const appender = await this.deps.resumeStore.openSegment(sessionId, range.channelId, 0)
          if (!appender) {
            ok = false
            break
          }
          appenders.set(range.channelId, appender)
          prefixes.set(range.channelId, 0)
        }
        if (ok) {
          resume = { appenders, prefixes }
        } else {
          for (const appender of appenders.values()) void appender.close()
        }
      }
    }

    const resumedBase = resume ? [...resume.prefixes.values()].reduce((sum, n) => sum + n, 0) : 0

    this.receiving = {
      fileId: message.fileId,
      sessionId,
      name: message.name,
      path: message.relativePath || message.name,
      size: message.size,
      mimeType: message.mimeType,
      resume,
      chunksByChannel: new Map(),
      receivedSize: resumedBase,
      finishedChannels: new Set(),
      channelCount: Math.max(1, message.channelCount),
      declaredHash: message.sha256 ?? null,
      hasher: message.sha256 ? createHasher() : null,
      needsFullRehash: resumedBase > 0,
      broadcastTimer: setInterval(() => this.broadcastProgress(), PROGRESS_BROADCAST_INTERVAL_MS),
    }

    this.deps.store.update((state) => ({
      receiveTransfers: [
        ...state.receiveTransfers,
        {
          id: message.fileId,
          name: message.name,
          ...(message.relativePath ? { path: message.relativePath } : {}),
          size: message.size,
          direction: 'receive',
          status: 'transferring',
          transferred: resumedBase,
          blob: null,
          verified: message.sha256 ? ('mismatch' as VerifyResult) : undefined,
        },
      ],
    }))
  }

  private broadcastProgress(): void {
    const receiving = this.receiving
    if (!receiving) return
    this.deps.rtc.sendControl({
      type: 'progress-update',
      fileId: receiving.fileId,
      bytesReceived: receiving.receivedSize,
      totalSize: receiving.size,
    })
  }

  private async finishReceivingChannel(channelId: number): Promise<void> {
    const receiving = this.receiving
    if (!receiving) return

    receiving.finishedChannels.add(channelId)
    if (receiving.finishedChannels.size < receiving.channelCount) return

    this.stopBroadcast()

    // 关闭并落盘全部分段
    if (receiving.resume) {
      for (const appender of receiving.resume.appenders.values()) {
        try {
          await appender.close()
        } catch (err) {
          console.warn('关闭续传分段失败:', err)
        }
      }
    }

    // 组装最终产物：OPFS 分段（File 懒引用，不占内存）或内存重组
    const assembled = receiving.resume
      ? await this.deps.resumeStore.assemble(receiving.sessionId!, receiving.mimeType)
      : this.deps.fileEngine.assembleChunks(
          [...receiving.chunksByChannel.values()].flat(),
          receiving.mimeType,
        )
    let blob: Blob | null = assembled

    // 完整性校验：续传过的文件哈希器只覆盖新到字节，需对最终产物整体重哈希
    let verified: VerifyResult | undefined
    if (receiving.declaredHash) {
      let actual: string | null = null
      if (receiving.needsFullRehash) {
        actual = blob && blob.size === receiving.size ? await this.hashBlob(blob) : null
      } else if (receiving.hasher) {
        actual = receiving.hasher.hex()
      }
      verified =
        actual !== null && actual.toLowerCase() === receiving.declaredHash.toLowerCase()
          ? 'ok'
          : 'mismatch'
    }

    if (verified === 'mismatch') blob = null
    else if (blob) this.blobs.set(receiving.fileId, blob)

    this.updateItem(receiving.fileId, 'receive', {
      status: verified === 'mismatch' ? 'failed' : 'completed',
      transferred: receiving.size,
      blob,
      verified,
    })

    this.deps.rtc.sendControl({ type: 'file-received', fileId: receiving.fileId })
    this.receiving = null
  }

  /** 流式计算 Blob 的 SHA-256（恒定内存） */
  private async hashBlob(blob: Blob): Promise<string | null> {
    try {
      return await hashStream(blob.size, async (start, end) => {
        const buf = await blob.slice(start, end).arrayBuffer()
        return buf
      })
    } catch (err) {
      console.warn('重哈希最终产物失败:', err)
      return null
    }
  }

  /** 接收失败（本地存储故障等）：如实标记，关闭分段流并保留数据供续传 */
  private failReceiving(receiving: ReceivingState, reason: string): void {
    this.stopBroadcast()
    for (const appender of receiving.resume?.appenders.values() ?? []) {
      void appender.close().catch(() => {})
    }
    this.updateItem(receiving.fileId, 'receive', {
      status: 'failed',
      speedText: reason,
    })
    this.receiving = null
  }

  private stopBroadcast(): void {
    if (this.receiving?.broadcastTimer) {
      clearInterval(this.receiving.broadcastTimer)
    }
  }

  /** 连接断开或对端离开时清理进行中的传输状态；续传数据保留在磁盘上 */
  onConnectionLost(): void {
    this.sendingActive = false
    this.resumeWaiters.clear()
    this.recvChain = Promise.resolve()
    this.stopBroadcast()

    // 接收中：关闭分段流（落盘已收前缀），保留会话目录供续传
    const receiving = this.receiving
    if (receiving) {
      for (const appender of receiving.resume?.appenders.values() ?? []) {
        void appender.close().catch(() => {})
      }
      this.receiving = null
    }

    // 丢弃预打开但未使用的分段流
    for (const prepared of this.preparedResumes.values()) {
      for (const appender of prepared.appenders.values()) {
        void appender.close().catch(() => {})
      }
    }
    this.preparedResumes.clear()
    this.resumeDecisions.clear()
  }

  getBlob(fileId: string): Blob | undefined {
    return this.blobs.get(fileId)
  }

  dispose(): void {
    this.stopBroadcast()
    this.blobs.clear()
    this.onConnectionLost()
  }

  // ---------------------------------------------------------------------------

  private updateItem(
    id: string,
    direction: TransferItem['direction'],
    patch: Partial<TransferItem>,
  ): void {
    this.deps.store.update((state) => {
      const apply = (items: TransferItem[]): TransferItem[] =>
        items.map((item) =>
          item.id === id && item.direction === direction ? { ...item, ...patch } : item,
        )
      return {
        sendTransfers: apply(state.sendTransfers),
        receiveTransfers: apply(state.receiveTransfers),
      }
    })
  }
}
