import 'dotenv/config'
import type { IceServerConfig } from '../../shared/protocol'

export type { IceServerConfig }

export const DEFAULT_ICE_SERVERS: IceServerConfig[] = [
  {
    urls: [
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
      'stun:stun2.l.google.com:19302',
      'stun:stun3.l.google.com:19302',
      'stun:stun4.l.google.com:19302',
    ],
  },
]

/** 解析 ICE_SERVERS 环境变量（JSON 数组），无效时回退到默认 STUN 配置 */
export function parseIceServers(raw: string | undefined): IceServerConfig[] {
  if (!raw || raw.trim() === '') return DEFAULT_ICE_SERVERS
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error('必须是包含至少一项的 JSON 数组')
    }
    for (const entry of parsed) {
      if (typeof entry !== 'object' || entry === null || !('urls' in entry)) {
        throw new Error('每项都必须包含 urls 字段')
      }
    }
    return parsed as IceServerConfig[]
  } catch (err) {
    console.warn(
      '[config] ICE_SERVERS 环境变量无效，回退到默认 STUN 配置:',
      err instanceof Error ? err.message : err,
    )
    return DEFAULT_ICE_SERVERS
  }
}

function intFromEnv(name: string, fallback: number): number {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value > 0 ? value : fallback
}

export const config = {
  port: intFromEnv('PORT', 3000),
  host: process.env.HOST || '0.0.0.0',
  logLevel: process.env.LOG_LEVEL || 'info',
  iceServers: parseIceServers(process.env.ICE_SERVERS),
  /** 信令消息体积上限（SDP/ICE 足够） */
  maxSignalingPayload: intFromEnv('MAX_SIGNALING_PAYLOAD', 64 * 1024),
  signalingPath: '/ws',
} as const

export type AppConfig = typeof config
