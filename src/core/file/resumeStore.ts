import {
  CHUNK_SIZE,
  RESUME_DIR_NAME,
  RESUME_META_FILENAME,
  RESUME_SEGMENT_PREFIX,
} from '../../config'

/** 会话元数据：接收端持久化的续传协商依据 */
export interface StoredResumeMeta {
  sessionId: string
  name: string
  size: number
  sha256?: string
  /** 元数据写入时间，用于残留清理 */
  createdAt: number
  /** 各通道区间的期望切分与已收前缀（receivedBytes 为上次落盘确认值） */
  segments: Array<{
    channelId: number
    startOffset: number
    endOffset: number
    receivedBytes: number
  }>
}

/** 分段追加流：从打开时的文件末尾继续顺序追加 */
export interface ResumeSegmentAppender {
  append(data: ArrayBuffer): Promise<void>
  /** 落盘并关闭（幂等，重复调用无副作用） */
  close(): Promise<void>
}

/**
 * 接收端断点续传存储抽象。
 *
 * 设计要点：
 * - 每个通道一个独立分段文件、严格顺序追加 —— 「文件大小」即该通道的
 *   连续已收前缀（DataChannel ordered:true 保证到达序），因此无需位图。
 * - 生产实现基于 OPFS（无需用户手势、页面刷新后保留）；测试用内存实现。
 * - 打开分段时以 expectedPrefix 校验既有长度：文件比声明短 → 返回 null
 *   （数据缺失，调用方必须中止而非静默错位）。
 */
export interface ResumeStore {
  /** OPFS 是否可用；false 时调用方回退内存模式（无法跨刷新续传） */
  readonly available: boolean
  /** 读取既有会话（含各分段实际落盘字节数）；不存在或损坏返回 null */
  load(sessionId: string): Promise<StoredResumeMeta | null>
  /** 创建或整体覆写会话元数据 */
  saveMeta(meta: StoredResumeMeta): Promise<void>
  /**
   * 打开（或续用）某通道分段的追加流。
   * expectedPrefix 为发送端权威决定的应保留前缀；文件更长时截断，
   * 更短时返回 null。调用方对同一通道同时只打开一个流。
   */
  openSegment(
    sessionId: string,
    channelId: number,
    expectedPrefix: number,
  ): Promise<ResumeSegmentAppender | null>
  /** 按 channelId 升序合并全部分段为 Blob；任一分段缺失返回 null */
  assemble(sessionId: string, mimeType: string): Promise<Blob | null>
  /** 删除整个会话目录（幂等） */
  remove(sessionId: string): Promise<void>
  /** 列出全部残留会话 id 与创建时间（供过期清理） */
  listSessions(): Promise<Array<{ sessionId: string; createdAt: number }>>
}

/**
 * 把已落盘字节数向下对齐到分片边界：崩溃可能留下半截尾块，
 * 只有完整分片数才可作为可信续传前缀；被舍去的尾部由发送端重发、
 * openSegment 的截断语义自愈。
 */
function alignToChunk(bytes: number, align: number): number {
  if (align <= 1) return bytes
  return Math.floor(bytes / align) * align
}

/** 轻量校验 load 读回的元数据（跨刷新后不信任磁盘内容） */
function isValidStoredMeta(value: unknown): value is StoredResumeMeta {
  if (typeof value !== 'object' || value === null) return false
  const meta = value as StoredResumeMeta
  if (typeof meta.sessionId !== 'string' || meta.sessionId.length === 0) return false
  if (typeof meta.name !== 'string') return false
  if (typeof meta.size !== 'number' || !Number.isSafeInteger(meta.size) || meta.size < 0) {
    return false
  }
  if (typeof meta.createdAt !== 'number') return false
  if (!Array.isArray(meta.segments)) return false
  return meta.segments.every(
    (seg) =>
      typeof seg.channelId === 'number' &&
      typeof seg.startOffset === 'number' &&
      typeof seg.endOffset === 'number' &&
      typeof seg.receivedBytes === 'number',
  )
}

/** 通道 i 的分段文件名 */
export function segmentFileName(channelId: number): string {
  return `${RESUME_SEGMENT_PREFIX}${channelId}`
}

// ---------------------------------------------------------------------------
// 内存实现（单元测试与非 OPFS 浏览器共用）
// ---------------------------------------------------------------------------

interface MemorySession {
  meta: StoredResumeMeta
  parts: Map<number, ArrayBuffer[]>
}

/** 内存版 ResumeStore：vitest 单测使用；alignTo 可注入小粒度便于测试 */
export class MemoryResumeStore implements ResumeStore {
  readonly available = true as const
  private readonly align: number
  private sessions = new Map<string, MemorySession>()

  constructor(align: number = CHUNK_SIZE) {
    this.align = align
  }

  async load(sessionId: string): Promise<StoredResumeMeta | null> {
    const session = this.sessions.get(sessionId)
    if (!session) return null
    // 与 OPFS 实现一致：分段大小以「实际存储」为准回填 receivedBytes，
    // 并向下对齐到分片边界（半截尾块不可作为续传前缀）
    const segments = session.meta.segments.map((seg) => ({
      ...seg,
      receivedBytes: alignToChunk(
        session.parts.get(seg.channelId)?.reduce((n, buf) => n + buf.byteLength, 0) ?? 0,
        this.align,
      ),
    }))
    return { ...session.meta, segments }
  }

  async saveMeta(meta: StoredResumeMeta): Promise<void> {
    const session = this.sessions.get(meta.sessionId) ?? {
      meta,
      parts: new Map<number, ArrayBuffer[]>(),
    }
    session.meta = { ...meta }
    this.sessions.set(meta.sessionId, session)
  }

  async openSegment(
    sessionId: string,
    channelId: number,
    expectedPrefix: number,
  ): Promise<ResumeSegmentAppender | null> {
    const session = this.sessions.get(sessionId)
    if (!session) return null
    const parts = session.parts.get(channelId) ?? []
    const size = parts.reduce((n, buf) => n + buf.byteLength, 0)
    if (size < expectedPrefix) return null

    // 与 OPFS 的 truncate 语义一致：保留前 expectedPrefix 字节，其余丢弃
    const kept: ArrayBuffer[] = []
    let remaining = expectedPrefix
    for (const buf of parts) {
      if (remaining <= 0) break
      if (buf.byteLength <= remaining) {
        kept.push(buf)
        remaining -= buf.byteLength
      } else {
        kept.push(buf.slice(0, remaining))
        remaining = 0
      }
    }
    session.parts.set(channelId, kept)

    let closed = false
    return {
      async append(data) {
        if (closed) throw new Error('分段流已关闭')
        kept.push(data.slice(0))
        session.parts.set(channelId, kept)
      },
      async close() {
        closed = true
      },
    }
  }

  async assemble(sessionId: string, mimeType: string): Promise<Blob | null> {
    const session = this.sessions.get(sessionId)
    if (!session) return null
    const orderedChannels = [...session.meta.segments].sort((a, b) => a.channelId - b.channelId)
    const blobs: BlobPart[] = []
    for (const seg of orderedChannels) {
      for (const part of session.parts.get(seg.channelId) ?? []) blobs.push(part)
    }
    return new Blob(blobs, { type: mimeType })
  }

  async remove(sessionId: string): Promise<void> {
    this.sessions.delete(sessionId)
  }

  async listSessions(): Promise<Array<{ sessionId: string; createdAt: number }>> {
    return [...this.sessions.values()].map((s) => ({
      sessionId: s.meta.sessionId,
      createdAt: s.meta.createdAt,
    }))
  }
}

// ---------------------------------------------------------------------------
// OPFS 实现
// ---------------------------------------------------------------------------

interface MinimalFileHandle {
  getFile(): Promise<File>
  createWritable(options?: { keepExistingData?: boolean }): Promise<{
    write(data: unknown): Promise<void>
    truncate(length: number): Promise<void>
    seek(position: number): Promise<void>
    close(): Promise<void>
  }>
}

interface MinimalDirectoryHandle {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<MinimalDirectoryHandle>
  getFileHandle(name: string, options?: { create?: boolean }): Promise<MinimalFileHandle>
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>
  keys(): AsyncIterableIterator<string>
}

/** OPFS 可用性探测：需要 storage.getDirectory 且目录句柄可获取 */
export function opfsAvailable(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    !!navigator.storage &&
    typeof navigator.storage.getDirectory === 'function'
  )
}

async function getResumeRoot(): Promise<MinimalDirectoryHandle | null> {
  try {
    const root = await navigator.storage!.getDirectory()
    return (root as unknown as MinimalDirectoryHandle).getDirectoryHandle(RESUME_DIR_NAME, {
      create: true,
    })
  } catch {
    return null
  }
}

/**
 * 基于 OPFS 的生产实现。所有方法失败时返回 null/空而不抛出，
 * 让上层平滑降级到内存接收模式（沿用 AGENTS.md 风险登记簿策略）。
 */
export class OpfsResumeStore implements ResumeStore {
  private readonly rootPromise: Promise<MinimalDirectoryHandle | null>

  constructor() {
    this.rootPromise = getResumeRoot()
  }

  get available(): boolean {
    return opfsAvailable()
  }

  private async sessionDir(sessionId: string): Promise<MinimalDirectoryHandle | null> {
    const root = await this.rootPromise
    if (!root) return null
    try {
      return await root.getDirectoryHandle(sessionId, { create: true })
    } catch {
      return null
    }
  }

  private async segmentSize(dir: MinimalDirectoryHandle, channelId: number): Promise<number> {
    try {
      const handle = await dir.getFileHandle(segmentFileName(channelId))
      const file = await handle.getFile()
      return file.size
    } catch {
      return 0
    }
  }

  async load(sessionId: string): Promise<StoredResumeMeta | null> {
    const dir = await this.sessionDir(sessionId)
    if (!dir) return null
    let raw: string
    try {
      const handle = await dir.getFileHandle(RESUME_META_FILENAME)
      raw = await (await handle.getFile()).text()
    } catch {
      return null
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return null
    }
    if (!isValidStoredMeta(parsed)) return null

    // 以实际落盘字节数回填（未干净关闭时可能小于逻辑计数），
    // 并向下对齐到分片边界
    const segments = []
    for (const seg of parsed.segments) {
      segments.push({
        ...seg,
        receivedBytes: alignToChunk(await this.segmentSize(dir, seg.channelId), CHUNK_SIZE),
      })
    }
    return { ...parsed, segments }
  }

  async saveMeta(meta: StoredResumeMeta): Promise<void> {
    const dir = await this.sessionDir(meta.sessionId)
    if (!dir) return
    try {
      const handle = await dir.getFileHandle(RESUME_META_FILENAME, { create: true })
      const writable = await handle.createWritable()
      await writable.write(JSON.stringify(meta))
      await writable.close()
    } catch {
      /* 元数据写失败只影响续传能力，不打断当前传输 */
    }
  }

  async openSegment(
    sessionId: string,
    channelId: number,
    expectedPrefix: number,
  ): Promise<ResumeSegmentAppender | null> {
    const dir = await this.sessionDir(sessionId)
    if (!dir) return null
    try {
      const handle = await dir.getFileHandle(segmentFileName(channelId), { create: true })
      const current = (await handle.getFile()).size
      if (current < expectedPrefix) return null
      const writable = await handle.createWritable({ keepExistingData: true })
      if (current > expectedPrefix) {
        await writable.truncate(expectedPrefix)
      }
      await writable.seek(Math.min(current, expectedPrefix))
      let closed = false
      return {
        async append(data) {
          if (closed) throw new Error('分段流已关闭')
          await writable.write(data)
        },
        async close() {
          if (closed) return
          closed = true
          await writable.close()
        },
      }
    } catch {
      return null
    }
  }

  async assemble(sessionId: string, mimeType: string): Promise<Blob | null> {
    const dir = await this.sessionDir(sessionId)
    if (!dir) return null
    try {
      // 先从元数据拿通道清单，保证合并顺序与区间切分一致
      const meta = await this.load(sessionId)
      if (!meta) return null
      const ordered = [...meta.segments].sort((a, b) => a.channelId - b.channelId)
      const parts: BlobPart[] = []
      for (const seg of ordered) {
        const handle = await dir.getFileHandle(segmentFileName(seg.channelId))
        const buffer = await (await handle.getFile()).arrayBuffer()
        parts.push(buffer)
      }
      // 注意：这里必须物化为内存 Blob。若直接 new Blob(opfsFiles) 返回
      // 懒引用产物，<a download> 的浏览器下载管线读不到跨存储句柄数据，
      // 用户会得到 0 字节文件（fetch/arrayBuffer 同页读取则正常）。
      return new Blob(parts, { type: mimeType })
    } catch {
      return null
    }
  }

  async remove(sessionId: string): Promise<void> {
    const root = await this.rootPromise
    if (!root) return
    try {
      await root.removeEntry(sessionId, { recursive: true })
    } catch {
      /* 目录不存在视为已删除 */
    }
  }

  async listSessions(): Promise<Array<{ sessionId: string; createdAt: number }>> {
    const root = await this.rootPromise
    if (!root) return []
    const result: Array<{ sessionId: string; createdAt: number }> = []
    try {
      for await (const name of root.keys()) {
        const meta = await this.load(name)
        if (meta) result.push({ sessionId: meta.sessionId, createdAt: meta.createdAt })
      }
    } catch {
      return result
    }
    return result
  }
}

/** 按运行环境选择实现：OPFS 可用用 OpfsResumeStore，否则内存版（不可跨刷新） */
export function createResumeStore(): ResumeStore {
  if (opfsAvailable()) return new OpfsResumeStore()
  return new MemoryResumeStore()
}
