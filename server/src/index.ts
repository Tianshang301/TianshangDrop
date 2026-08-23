import { lanAddresses, buildServer } from './app'

async function main(): Promise<void> {
  const { app } = await buildServer()

  await app.listen({ port: Number(process.env.PORT) || 3000, host: process.env.HOST || '0.0.0.0' })

  const port = app.server.address()
  const displayPort =
    typeof port === 'object' && port ? port.port : Number(process.env.PORT) || 3000

  app.log.info('──────────────────────────────────────')
  app.log.info('TianshangDrop 服务器已启动')
  app.log.info(`  本机访问:   http://localhost:${displayPort}`)
  for (const lan of lanAddresses()) {
    app.log.info(`  局域网访问: http://${lan.address}:${displayPort}`)
  }
  if (lanAddresses().length === 0) {
    app.log.warn('未检测到局域网 IPv4 地址')
  }
  app.log.info('请确保手机和电脑在同一局域网下访问')
  app.log.info('──────────────────────────────────────')

  let closing = false
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return
    closing = true
    app.log.info({ signal }, '正在关闭服务器...')
    await app.close()
    process.exit(0)
  }

  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((err) => {
  console.error('服务器启动失败:', err)
  process.exit(1)
})
