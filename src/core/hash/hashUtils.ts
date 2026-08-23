import { sha256 } from 'js-sha256'

/** 分块读取函数：返回 [start, end) 区间数据，失败返回 null */
export type SliceReader = (start: number, end: number) => Promise<ArrayBuffer | null>

const HASH_CHUNK_SIZE = 4 * 1024 * 1024

export type HasherInstance = ReturnType<typeof sha256.create>

export function createHasher(): HasherInstance {
  return sha256.create()
}

/**
 * 流式计算 SHA-256（hex），内存占用恒定为单个分片大小，
 * 支持 GB 级文件且不改变接收端逐块处理逻辑。
 */
export async function hashStream(size: number, reader: SliceReader): Promise<string> {
  const hasher = createHasher()
  let offset = 0
  while (offset < size) {
    const end = Math.min(offset + HASH_CHUNK_SIZE, size)
    const data = await reader(offset, end)
    if (!data) throw new Error(`读取分片失败 (offset=${offset})`)
    hasher.update(new Uint8Array(data))
    offset = end
  }
  return hasher.hex()
}

/** 便捷封装：直接对 File 对象做流式 SHA-256 */
export function hashFile(
  file: Pick<File, 'size' | 'slice'>,
  reader: (start: number, end: number) => Promise<ArrayBuffer | null>,
): Promise<string> {
  return hashStream(file.size, (start, end) => reader(start, end))
}
