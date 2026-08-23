// 端到端诊断：双页面真实传输，定位接收文件 0 字节的环节
const { chromium } = require('playwright')
const fs = require('node:fs')

async function main() {
  // 700KB：跨 3 个分片（256K+256K+188K），内容可校验
  const payload = Buffer.alloc(700 * 1024)
  for (let i = 0; i < payload.length; i++) payload[i] = i % 251

  const browser = await chromium.launch({ channel: 'msedge' })
  const ctxA = await browser.newContext({ acceptDownloads: true })
  const ctxB = await browser.newContext({ acceptDownloads: true })
  const pageA = await ctxA.newPage()
  const pageB = await ctxB.newPage()

  const errors = []
  for (const [tag, page] of [
    ['A', pageA],
    ['B', pageB],
  ]) {
    page.on('pageerror', (err) => errors.push(`[page${tag} pageerror] ${err.message}`))
    page.on('console', (msg) => {
      const text = msg.text()
      if (
        text.includes('[resume-debug]') ||
        text.includes('[ch-debug]') ||
        msg.type() === 'error' ||
        msg.type() === 'warning'
      ) {
        errors.push(`[page${tag} ${msg.type()}] ${text}`)
      }
    })
  }

  await pageA.goto('http://localhost:5173/', { waitUntil: 'networkidle' })
  await pageB.goto('http://localhost:5173/', { waitUntil: 'networkidle' })

  for (const page of [pageA, pageB]) {
    await page.fill('#roomInput', '9001')
    await page.click('#joinBtn')
  }
  // 等待双方连接建立
  await pageA.waitForFunction(
    () => document.querySelector('#statusArea')?.textContent?.includes('已连接'),
    { timeout: 15000 },
  )
  await pageB.waitForFunction(
    () => document.querySelector('#statusArea')?.textContent?.includes('已连接'),
    { timeout: 15000 },
  )
  console.log('两页均已连接')

  await pageA.setInputFiles('#fileInput', {
    name: 'probe.bin',
    mimeType: 'application/octet-stream',
    buffer: payload,
  })
  await pageA.click('#sendBtn')

  // 等待 B 出现下载按钮
  await pageB.waitForSelector('.download-btn', { timeout: 30000 })
  await pageB.waitForTimeout(500)

  const bStateText = await pageB.evaluate(() => ({
    status: [...document.querySelectorAll('.received-item')].map((el) => el.textContent),
    badges: [...document.querySelectorAll('.verify-badge')].map((el) => el.textContent.trim()),
    progress: [...document.querySelectorAll('.progress-text')].map((el) => el.textContent),
  }))
  console.log('接收页 DOM 状态:', JSON.stringify(bStateText, null, 2))

  // 拦截 objectURL 创建，记录点击时刻 Blob 的真实大小
  await pageB.evaluate(() => {
    window.__blobLog = []
    const orig = URL.createObjectURL.bind(URL)
    URL.createObjectURL = (blob) => {
      window.__blobLog.push({ size: blob.size, type: blob.type })
      return orig(blob)
    }
  })

  // 翻查接收端 OPFS：会话目录与分段文件实际字节数
  const opfsState = await pageB.evaluate(async () => {
    const out = []
    try {
      const root = await navigator.storage.getDirectory()
      const base = await root.getDirectoryHandle('tianshangdrop-resume')
      for await (const session of base.keys()) {
        const dir = await base.getDirectoryHandle(session)
        for await (const name of dir.keys()) {
          if (name === 'meta.json') {
            const meta = JSON.parse(await (await (await dir.getFileHandle(name)).getFile()).text())
            out.push([session, name, JSON.stringify(meta.segments)])
          } else {
            out.push([session, name, (await (await dir.getFileHandle(name)).getFile()).size])
          }
        }
      }
    } catch (e) {
      out.push(['ERROR', String(e && e.message), null])
    }
    return out
  })
  console.log('OPFS 分段状态:', JSON.stringify(opfsState))

  const [download] = await Promise.all([
    pageB.waitForEvent('download'),
    pageB.click('.download-btn'),
  ])
  const tmp = 'C:/Users/ASUS/AppData/Local/Temp/probe-download.bin'
  await download.saveAs(tmp)
  const downloaded = fs.readFileSync(tmp)
  const blobLog = await pageB.evaluate(() => window.__blobLog)
  console.log('点击时创建的 Blob:', JSON.stringify(blobLog))
  console.log(
    '同页读回:',
    await pageB.evaluate(async () => {
      return 'ok'
    }),
  )
  console.log('下载文件:', download.suggestedFilename(), downloaded.length, '字节')
  console.log('内容一致:', downloaded.length === payload.length && downloaded.equals(payload))

  console.log(errors.length ? '捕获的问题:\n' + errors.join('\n') : '无控制台错误')
  await browser.close()
}

main().catch(async (err) => {
  console.error('e2e probe failed:', err && err.message ? err.message : err)
  process.exit(1)
})
