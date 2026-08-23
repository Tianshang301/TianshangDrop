import type { SignalingServerMessage } from '../../../shared/protocol'

/** 信令房间成员抽象：由 WebSocket 适配层实现 */
export interface RoomMember {
  readonly id: string
  send(message: SignalingServerMessage): void
}

export interface JoinResult {
  /** 加入前房间内已有的其他成员数（0 表示第一个进入，客户端应显示等待） */
  existingPeers: number
  /** 加入后房间总人数 */
  memberCount: number
}

export interface LeaveResult {
  removed: boolean
  remaining: number
}

/**
 * 房间注册表：纯逻辑、无 I/O，便于单元测试。
 *
 * 行为约定与旧版 server.js 保持一致：
 * - 第一个加入者收到 waiting，后续加入者收到 peers 并向既有成员广播 new-peer
 * - offer/answer/candidate 转发给房间内其他成员
 * - 成员离开后向剩余成员广播 peer-left
 */
export class RoomManager {
  private rooms = new Map<string, Set<RoomMember>>()

  join(roomId: string, member: RoomMember): JoinResult {
    let room = this.rooms.get(roomId)
    if (!room) {
      room = new Set()
      this.rooms.set(roomId, room)
    }
    const existingPeers = room.size
    room.add(member)
    return { existingPeers, memberCount: room.size }
  }

  leave(roomId: string, member: RoomMember): LeaveResult {
    const room = this.rooms.get(roomId)
    if (!room || !room.has(member)) {
      return { removed: false, remaining: room?.size ?? 0 }
    }
    room.delete(member)
    if (room.size === 0) {
      this.rooms.delete(roomId)
      return { removed: true, remaining: 0 }
    }
    return { removed: true, remaining: room.size }
  }

  /** 向房间内除 excludeId 外的所有成员广播消息 */
  broadcast(roomId: string, message: SignalingServerMessage, excludeId?: string): void {
    const room = this.rooms.get(roomId)
    if (!room) return
    for (const member of room) {
      if (member.id === excludeId) continue
      member.send(message)
    }
  }

  memberCount(roomId: string): number {
    return this.rooms.get(roomId)?.size ?? 0
  }

  roomIds(): string[] {
    return [...this.rooms.keys()]
  }
}
