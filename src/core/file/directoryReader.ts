/** 拖拽目录递归读取得到的条目：file + 相对路径（正斜杠分隔） */
export interface DroppedItem {
  file: File
  path: string
}

interface FsEntry {
  isFile: boolean
  isDirectory: boolean
  name: string
  fullPath: string
  file?: (cb: (file: File) => void, err?: (e: unknown) => void) => void
  createReader?: () => {
    readEntries: (cb: (entries: FsEntry[]) => void, err?: (e: unknown) => void) => void
  }
}

/** 规范化相对路径：统一正斜杠、去除开头 ./ 与 / */
export function normalizeRelativePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.?\//, '')
}

/** 连接父目录与子项名 */
export function joinPath(parent: string, name: string): string {
  const p = normalizeRelativePath(parent)
  return p ? `${p}/${name}` : name
}

/**
 * 解析 DataTransfer：优先走 webkitGetAsEntry 递归读取目录树，
 * 不支持时回退到 dt.files（仅平铺文件）。
 * 注意：DataTransferItemList 必须在首个 await 前同步收集。
 */
export async function readDataTransfer(dt: DataTransfer): Promise<DroppedItem[]> {
  const entries: FsEntry[] = []
  if (dt.items) {
    for (const item of Array.from(dt.items)) {
      const getter = (
        item as unknown as {
          webkitGetAsEntry?: () => FsEntry | null
        }
      ).webkitGetAsEntry
      const entry = typeof getter === 'function' ? getter.call(item) : null
      if (entry) entries.push(entry)
    }
  }

  if (entries.length === 0) {
    return Array.from(dt.files).map((file) => ({ file, path: normalizeRelativePath(file.name) }))
  }

  const items: DroppedItem[] = []
  for (const entry of entries) {
    await collectEntry(entry, '', items)
  }
  return items
}

async function collectEntry(entry: FsEntry, parentPath: string, out: DroppedItem[]): Promise<void> {
  if (entry.isFile && entry.file) {
    const file = await entryToFile(entry)
    // fullPath 以 "/" 开头（如 /photos/a.png），去掉根斜杠即为相对路径
    const path = normalizeRelativePath(entry.fullPath || joinPath(parentPath, entry.name))
    out.push({ file, path })
  } else if (entry.isDirectory && entry.createReader) {
    const dirPath = joinPath(parentPath, entry.name)
    const children = await readAllEntries(entry)
    for (const child of children) {
      await collectEntry(child, dirPath, out)
    }
  }
}

function entryToFile(entry: FsEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file?.(resolve, reject)
  })
}

/** readEntries 每次最多返回 100 条，需循环读空 */
async function readAllEntries(dir: FsEntry): Promise<FsEntry[]> {
  const reader = dir.createReader?.()
  if (!reader) return []
  const all: FsEntry[] = []
  for (;;) {
    const batch = await new Promise<FsEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject)
    })
    if (batch.length === 0) break
    all.push(...batch)
  }
  return all
}
