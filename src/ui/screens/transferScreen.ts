import type { TransferService } from '../../domain/transfer/TransferService'
import { buildZipBlob } from '../../domain/transfer/zipDownload'
import type { AppStore, AppState, TransferItem } from '../../state/store'
import { requireElement, triggerDownload } from '../../utils/dom'
import { escapeHtml, formatSize } from '../../utils/format'
import { readDataTransfer } from '../../core/file/directoryReader'

export interface TransferScreenDeps {
  store: AppStore
  transfers: TransferService
}

interface ItemRefs {
  root: HTMLElement
  fill: HTMLElement
  text: HTMLElement
  signature: string
}

export function createTransferScreen(deps: TransferScreenDeps): void {
  const { store, transfers } = deps

  const fileArea = requireElement('fileArea')
  const fileSelect = requireElement('fileSelect')
  const fileInput = requireElement<HTMLInputElement>('fileInput')
  const folderInput = requireElement<HTMLInputElement>('folderInput')
  const pickFileBtn = requireElement<HTMLButtonElement>('pickFileBtn')
  const pickFolderBtn = requireElement<HTMLButtonElement>('pickFolderBtn')
  const queueArea = requireElement('queueArea')
  const queueList = requireElement('queueList')
  const queueCount = requireElement('queueCount')
  const sendBtn = requireElement<HTMLButtonElement>('sendBtn')
  const sendFileList = requireElement('sendFileList')
  const receivedList = requireElement('receivedList')
  const zipBtn = requireElement<HTMLButtonElement>('zipBtn')

  const sendRefs = new Map<string, ItemRefs>()
  const receiveRefs = new Map<string, ItemRefs>()
  let zipping = false

  // ---------------------------------------------------------------------------
  // 文件选择：点击 / 拖拽（含文件夹）/ 粘贴
  // ---------------------------------------------------------------------------

  pickFileBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    fileInput.click()
  })
  pickFolderBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    folderInput.click()
  })
  fileSelect.addEventListener('click', () => fileInput.click())

  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files.length > 0) {
      transfers.enqueue(fileInput.files)
      fileInput.value = ''
    }
  })
  folderInput.addEventListener('change', () => {
    if (folderInput.files && folderInput.files.length > 0) {
      transfers.enqueue(folderInput.files) // webkitRelativePath 已带目录前缀
      folderInput.value = ''
    }
  })

  fileSelect.addEventListener('dragover', (e) => {
    e.preventDefault()
    fileSelect.classList.add('dragover')
  })
  fileSelect.addEventListener('dragleave', (e) => {
    e.preventDefault()
    fileSelect.classList.remove('dragover')
  })
  fileSelect.addEventListener('drop', (e) => {
    e.preventDefault()
    e.stopPropagation()
    fileSelect.classList.remove('dragover')
    if (!e.dataTransfer || e.dataTransfer.files.length === 0) return
    void readDataTransfer(e.dataTransfer)
      .then((items) => transfers.enqueueDropped(items))
      .catch((err) => console.error('读取拖拽内容失败:', err))
  })

  document.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items
    if (!items) return
    const files: File[] = []
    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (files.length > 0) {
      transfers.enqueue(files)
      store.update((s) =>
        s.connection.status === 'connected'
          ? {
              statusText: `已通过粘贴添加 ${files.length} 个文件`,
              statusType: 'connected' as const,
            }
          : {},
      )
    }
  })

  sendBtn.addEventListener('click', () => transfers.sendQueued())

  // 队列删除按钮（事件委托）
  queueList.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null
    const btn = target?.closest<HTMLButtonElement>('[data-remove-index]')
    if (!btn) return
    transfers.removeFromQueue(Number(btn.dataset.removeIndex))
  })

  // 接收文件重新下载（事件委托）
  receivedList.addEventListener('click', (e) => {
    const target = e.target as HTMLElement | null
    const btn = target?.closest<HTMLButtonElement>('[data-download-id]')
    if (!btn) return
    const item = store.getState().receiveTransfers.find((t) => t.id === btn.dataset.downloadId)
    if (item?.blob) downloadBlob(item.blob, item.name)
  })

  function downloadBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob)
    triggerDownload(url, filename)
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  // 打包下载：将所有已完成的内存接收文件打包为 ZIP
  zipBtn.addEventListener('click', () => {
    if (zipping) return
    const entries = store
      .getState()
      .receiveTransfers.filter((t) => t.status === 'completed' && t.blob)
      .map((t) => ({ path: t.path ?? t.name, blob: t.blob! }))
    if (entries.length < 2) return
    zipping = true
    zipBtn.textContent = '打包中…'
    buildZipBlob(entries)
      .then((blob) => downloadBlob(blob, `tianshangdrop-${Date.now()}.zip`))
      .catch((err) => console.error('打包失败:', err))
      .finally(() => {
        zipping = false
        zipBtn.textContent = '📦 打包下载 ZIP'
      })
  })

  // ---------------------------------------------------------------------------
  // 渲染
  // ---------------------------------------------------------------------------

  type QueueView = ReturnType<AppStore['getState']>['queue']

  function renderQueue(queue: QueueView): void {
    queueList.innerHTML = queue
      .map(
        (item, index) => `
      <div class="queue-item">
        <div class="queue-item-info">
          <div class="queue-item-name">${escapeHtml(item.name)}</div>
          ${
            item.path && item.path !== item.name
              ? `<div class="queue-item-path">${escapeHtml(item.path)}</div>`
              : ''
          }
          <div class="queue-item-size">${formatSize(item.size)}</div>
        </div>
        <button class="queue-item-remove" data-remove-index="${index}">删除</button>
      </div>`,
      )
      .join('')
    queueCount.textContent = `${queue.length} 个文件`
    sendBtn.disabled = queue.length === 0
    queueArea.classList.toggle('hidden', queue.length === 0)
  }

  function progressText(item: TransferItem): string {
    if (item.status === 'completed') return item.speedText ?? '发送完成'
    if (item.status === 'interrupted') return item.speedText ?? '传输中断，等待恢复…'
    if (item.status === 'failed') return item.speedText ?? '传输失败'
    const receivedMb = (item.transferred / 1024 / 1024).toFixed(1)
    const totalMb = (item.size / 1024 / 1024).toFixed(1)
    const percent =
      item.size > 0 ? Math.min((item.transferred / item.size) * 100, 100).toFixed(1) : '0.0'
    return `${receivedMb}MB / ${totalMb}MB (${percent}%)`
  }

  function ensureItem(
    refs: Map<string, ItemRefs>,
    container: HTMLElement,
    item: TransferItem,
    kind: 'send' | 'receive',
  ): ItemRefs {
    let ref = refs.get(item.id)
    const signature = `${item.status}:${item.blob !== null}:${item.verified ?? ''}`

    if (!ref) {
      const root = document.createElement('div')
      root.className = kind === 'send' ? 'file-item' : 'received-item'
      if (kind === 'receive') {
        root.style.flexDirection = 'column'
        root.style.alignItems = 'stretch'
      }
      container.appendChild(root)

      const fill = document.createElement('div')
      fill.className = 'progress-fill'

      const bar = document.createElement('div')
      bar.className = 'progress-bar'
      bar.appendChild(fill)

      const text = document.createElement('div')
      text.className = 'progress-text'

      const progressContainer = document.createElement('div')
      progressContainer.className = 'progress-container'
      progressContainer.append(bar, text)
      root.appendChild(progressContainer)

      ref = { root, fill, text, signature }
      refs.set(item.id, ref)
    }

    if (ref.signature !== signature || !ref.root.querySelector('.transfer-header')) {
      renderHeader(ref.root, item, kind)
      ref.signature = signature
    }
    return ref
  }

  function verifyBadge(item: TransferItem): string {
    if (item.verified === 'ok') return ' · ✓ SHA-256 校验通过'
    if (item.verified === 'mismatch' && item.status !== 'transferring')
      return ' · ⚠ 校验失败，内容不一致'
    return ''
  }

  function renderHeader(root: HTMLElement, item: TransferItem, kind: 'send' | 'receive'): void {
    const existing = root.querySelector('.transfer-header')
    if (existing) existing.remove()

    const header = document.createElement('div')
    header.className = 'transfer-header'
    header.style.cssText =
      'display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px'

    const info = document.createElement('div')
    const showPath = item.path && item.path !== item.name
    const sizeSuffix =
      kind === 'receive' &&
      (item.status === 'completed' || item.status === 'failed') &&
      item.verified
        ? verifyBadge(item)
        : ''
    info.innerHTML = `
      <div class="file-name">${escapeHtml(item.name)}${sizeSuffix ? `<span class="verify-badge">${escapeHtml(sizeSuffix)}</span>` : ''}</div>
      ${showPath ? `<div class="queue-item-path">${escapeHtml(item.path!)}</div>` : ''}
      <div class="file-size">${formatSize(item.size)}</div>
    `
    header.appendChild(info)

    if (kind === 'receive' && item.blob) {
      const btn = document.createElement('button')
      btn.className = 'download-btn'
      btn.dataset.downloadId = item.id
      btn.textContent = '下载'
      header.appendChild(btn)
    }

    root.insertBefore(header, root.firstChild)
  }

  function applyProgress(ref: ItemRefs, item: TransferItem): void {
    const percent = item.size > 0 ? Math.min((item.transferred / item.size) * 100, 100) : 0
    ref.fill.style.width = `${percent.toFixed(1)}%`
    if (item.direction === 'receive' && item.status === 'completed') {
      ref.text.textContent = '已接收完成'
    } else if (item.direction === 'receive' && item.status === 'transferring') {
      ref.text.textContent = `接收中: ${progressText(item)}`
    } else {
      ref.text.textContent = progressText(item)
    }
  }

  function renderTransfers(state: AppState): void {
    for (const item of state.sendTransfers) {
      const ref = ensureItem(sendRefs, sendFileList, item, 'send')
      applyProgress(ref, item)
    }
    for (const item of state.receiveTransfers) {
      const ref = ensureItem(receiveRefs, receivedList, item, 'receive')
      applyProgress(ref, item)
    }
    const zipable = state.receiveTransfers.filter((t) => t.status === 'completed' && t.blob).length
    zipBtn.classList.toggle('hidden', zipable < 2)
  }

  store.subscribe((state) => {
    fileArea.classList.toggle('active', state.connection.status === 'connected')
    renderQueue(state.queue)
    renderTransfers(state)
  })
}
