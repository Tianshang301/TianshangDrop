export interface ChunkEntry {
  offset: number
  data: ArrayBuffer
}

/**
 * 文件处理引擎：分片读取与内存模式分片重组。
 * 接收端持久化改由 resumeStore 的 OPFS 分段承担（支持断点续传，
 * 且无需用户手势）；此处的重组仅作为 OPFS 不可用时的回退路径。
 */
export class FileEngine {
  /** 读取文件 [start, end) 区间，失败时返回 null */
  readSlice(file: File, start: number, end: number): Promise<ArrayBuffer | null> {
    return new Promise((resolve) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result instanceof ArrayBuffer ? reader.result : null)
      reader.onerror = () => resolve(null)
      reader.readAsArrayBuffer(file.slice(start, end))
    })
  }

  /** 按偏移排序重组为 Blob */
  assembleChunks(chunks: ChunkEntry[], mimeType: string): Blob {
    const sorted = [...chunks].sort((a, b) => a.offset - b.offset)
    return new Blob(
      sorted.map((chunk) => chunk.data),
      { type: mimeType },
    )
  }
}
