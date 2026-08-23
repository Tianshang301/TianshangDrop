import { WebSocketServer, WebSocket, type RawData } from 'ws'
import type { Server as HttpServer } from 'node:http'
import { parseSignalingClientMessage, type SignalingServerMessage } from '../../../shared/protocol'
import { RoomManager, type LeaveResult, type RoomMember } from './roomManager'
import { config } from '../config'

/** 结构化的最小日志接口（兼容 pino / Fastify logger） */
export interface SignalingLogger {
  info(obj: unknown, msg?: string): void
  warn(obj: unknown, msg?: string): void
  error(obj: unknown, msg?: string): void
}

export interface SignalingServerOptions {
  path?: string
  maxPayload?: number
}

let peerSeq = 0

/**
 * 将信令逻辑挂载到 HTTP 服务器上。
 * 仅转发 SDP/ICE 等连接元数据，不记录、不存储任何内容。
 */
export function attachSignalingServer(
  httpServer: HttpServer,
  logger: SignalingLogger,
  options: SignalingServerOptions = {},
): WebSocketServer {
  const wss = new WebSocketServer({
    server: httpServer,
    path: options.path ?? config.signalingPath,
    maxPayload: options.maxPayload ?? config.maxSignalingPayload,
  })

  const rooms = new RoomManager()

  wss.on('connection', (socket: WebSocket) => {
    const peerId = `peer_${Date.now().toString(36)}_${++peerSeq}`
    let roomId: string | null = null

    const member: RoomMember = {
      id: peerId,
      send(message) {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify(message))
        }
      },
    }

    socket.on('message', (raw: RawData) => handleRawMessage(raw))

    socket.on('close', () => {
      if (roomId) notifyLeave(rooms.leave(roomId, member))
      logger.info({ peerId }, '客户端断开连接')
    })

    socket.on('error', (err: Error) => {
      logger.warn({ peerId, err: err.message }, 'WebSocket 错误')
    })

    logger.info({ peerId, ip: extractIp(socket) }, '客户端已连接')

    function handleRawMessage(raw: RawData): void {
      const message = parseSignalingClientMessage(raw.toString())
      if (!message) {
        member.send({ type: 'error', message: '无效的消息格式' })
        return
      }

      switch (message.type) {
        case 'join': {
          if (roomId) notifyLeave(rooms.leave(roomId, member))
          roomId = message.room
          const result = rooms.join(roomId, member)
          member.send({ type: 'joined', room: roomId, peerId })
          if (result.existingPeers > 0) {
            member.send({ type: 'peers', peers: result.existingPeers })
            rooms.broadcast(roomId, { type: 'new-peer', count: result.memberCount }, peerId)
          } else {
            member.send({ type: 'waiting' })
          }
          break
        }
        case 'offer':
        case 'answer':
        case 'candidate': {
          if (roomId) rooms.broadcast(roomId, message as SignalingServerMessage, peerId)
          break
        }
        case 'leave': {
          if (roomId) notifyLeave(rooms.leave(roomId, member))
          roomId = null
          break
        }
      }
    }

    function notifyLeave(result: LeaveResult): void {
      if (result.removed && result.remaining > 0 && roomId) {
        rooms.broadcast(roomId, { type: 'peer-left', count: result.remaining })
      }
    }
  })

  wss.on('error', (err: Error) => {
    logger.error({ err: err.message }, '信令服务器错误')
  })

  return wss
}

function extractIp(socket: WebSocket): string | undefined {
  const req = socket as unknown as { _socket?: { remoteAddress?: string } }
  return req._socket?.remoteAddress
}
