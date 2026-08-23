import Fastify from 'fastify'
import { createServer, type Server as HttpServer } from 'node:http'
import type { FastifyInstance } from 'fastify'
import type { WebSocketServer } from 'ws'
import { config, DEFAULT_ICE_SERVERS } from './config'
import { collectLanAddresses, registerRoutes } from './http/routes'
import { attachSignalingServer } from './signaling/server'

export interface BuiltServer {
  app: FastifyInstance
  httpServer: HttpServer
  wss: WebSocketServer
  iceServers: typeof DEFAULT_ICE_SERVERS
}

export interface BuildServerOptions {
  /** 静态资源目录；null 表示跳过静态托管（测试用） */
  staticRoot?: string | null
  logLevel?: string
}

/** 组装完整服务端（HTTP + 静态资源 + WebSocket 信令），供生产启动与集成测试共用 */
export async function buildServer(options: BuildServerOptions = {}): Promise<BuiltServer> {
  const httpServer = createServer()

  const app = Fastify({
    logger: { level: options.logLevel ?? config.logLevel },
    serverFactory: (handler) => {
      httpServer.on('request', handler)
      return httpServer
    },
  })

  await registerRoutes(
    app,
    options.staticRoot === undefined ? {} : { staticRoot: options.staticRoot ?? undefined },
  )

  const wss = attachSignalingServer(httpServer, app.log)

  return { app, httpServer, wss, iceServers: config.iceServers }
}

export function lanAddresses(): ReturnType<typeof collectLanAddresses> {
  return collectLanAddresses()
}
