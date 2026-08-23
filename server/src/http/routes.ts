import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import fastifyStatic from '@fastify/static'
import type { FastifyInstance } from 'fastify'
import { config } from '../config'

export interface LanAddress {
  address: string
  family: string
}

/** 枚举本机所有非内部 IPv4 地址（局域网访问入口） */
export function collectLanAddresses(): LanAddress[] {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((info): info is os.NetworkInterfaceInfoIPv4 => {
      return !!info && info.family === 'IPv4' && !info.internal
    })
    .map((info) => ({ address: info.address, family: 'IPv4' }))
}

export interface RouteOptions {
  /** 前端构建产物目录；默认取 STATIC_ROOT 环境变量或项目根下 dist/ */
  staticRoot?: string
}

export function resolveStaticRoot(explicit?: string): string | null {
  const root = explicit ?? process.env.STATIC_ROOT ?? path.resolve(process.cwd(), 'dist')
  return fs.existsSync(path.join(root, 'index.html')) ? root : null
}

export async function registerRoutes(
  app: FastifyInstance,
  options: RouteOptions = {},
): Promise<void> {
  app.get('/api/ip', async () => {
    return { ips: collectLanAddresses() }
  })

  app.get('/api/config', async () => {
    return { iceServers: config.iceServers }
  })

  const staticRoot = resolveStaticRoot(options.staticRoot)
  if (staticRoot) {
    await app.register(fastifyStatic, { root: staticRoot, index: 'index.html' })
  } else {
    app.log.warn('未找到前端构建产物（dist/index.html），仅提供 API 与信令服务')
  }
}
