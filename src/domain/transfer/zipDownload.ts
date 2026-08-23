import { zip } from 'fflate'

export interface ZipEntry {
  /** zip 内路径（正斜杠） */
  path: string
  blob: Blob
}

/** 路径去重：同名时追加序号，保证 zip 内路径唯一 */
export function dedupePaths(entries: ZipEntry[]): Record<string, Blob> {
  const used = new Set<string>()
  const out: Record<string, Blob> = {}
  for (const entry of entries) {
    let path = entry.path || 'file'
    let i = 2
    while (used.has(path)) {
      const dot = path.lastIndexOf('.')
      path = dot > 0 ? `${path.slice(0, dot)} (${i})${path.slice(dot)}` : `${path} (${i})`
      i++
    }
    used.add(path)
    out[path] = entry.blob
  }
  return out
}

/** 将多个接收文件打包为单个 ZIP Blob（保留相对目录结构） */
export async function buildZipBlob(entries: ZipEntry[]): Promise<Blob> {
  const input: Record<string, Uint8Array> = {}
  for (const [path, blob] of Object.entries(dedupePaths(entries))) {
    input[path] = new Uint8Array(await blob.arrayBuffer())
  }
  const zipped = await new Promise<Uint8Array>((resolve, reject) => {
    zip(input, {}, (err, data) => (err ? reject(err) : resolve(data)))
  })
  return new Blob([new Uint8Array(zipped)], { type: 'application/zip' })
}
