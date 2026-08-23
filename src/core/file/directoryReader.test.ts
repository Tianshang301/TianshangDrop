import { describe, expect, it } from 'vitest'
import { joinPath, normalizeRelativePath } from './directoryReader'

describe('normalizeRelativePath', () => {
  it('统一反斜杠为正斜杠', () => {
    expect(normalizeRelativePath('photos\\2026\\a.png')).toBe('photos/2026/a.png')
  })

  it('去除开头的 ./ 与 /', () => {
    expect(normalizeRelativePath('./docs/readme.md')).toBe('docs/readme.md')
    expect(normalizeRelativePath('/docs/readme.md')).toBe('docs/readme.md')
  })

  it('普通相对路径保持不变', () => {
    expect(normalizeRelativePath('folder/file.txt')).toBe('folder/file.txt')
  })
})

describe('joinPath', () => {
  it('父目录与文件名拼接', () => {
    expect(joinPath('photos', 'a.png')).toBe('photos/a.png')
  })

  it('空父目录直接返回文件名', () => {
    expect(joinPath('', 'a.png')).toBe('a.png')
  })

  it('嵌套目录递归拼接', () => {
    expect(joinPath(joinPath('root', 'sub'), 'file')).toBe('root/sub/file')
  })
})
