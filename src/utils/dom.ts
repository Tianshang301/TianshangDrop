export function isChromiumBased(): boolean {
  const ua = navigator.userAgent.toLowerCase()
  return /chrome|edg/.test(ua) && !/firefox|safari\//.test(ua)
}

export function triggerDownload(url: string, filename: string): void {
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

/** 按 id 查找元素，找不到时抛出明确错误（页面骨架必须完整） */
export function requireElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id)
  if (!el) throw new Error(`缺少必需的 DOM 元素 #${id}`)
  return el as T
}
