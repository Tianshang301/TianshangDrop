import { describe, expect, it } from 'vitest'
import { RoomManager, type RoomMember } from './roomManager'
import type { SignalingServerMessage } from '../../../shared/protocol'

function makeMember(id: string, sent: SignalingServerMessage[] = []): RoomMember {
  return {
    id,
    send(message) {
      sent.push(message)
    },
  }
}

describe('RoomManager', () => {
  it('第一个加入者收到 existingPeers = 0', () => {
    const rooms = new RoomManager()
    const result = rooms.join('r1', makeMember('a'))
    expect(result.existingPeers).toBe(0)
    expect(result.memberCount).toBe(1)
  })

  it('第二个加入者能看到已有成员数', () => {
    const rooms = new RoomManager()
    rooms.join('r1', makeMember('a'))
    const result = rooms.join('r1', makeMember('b'))
    expect(result.existingPeers).toBe(1)
    expect(result.memberCount).toBe(2)
  })

  it('broadcast 转发给除发送者外的所有成员', () => {
    const rooms = new RoomManager()
    const aSent: SignalingServerMessage[] = []
    const bSent: SignalingServerMessage[] = []
    rooms.join('r1', makeMember('a', aSent))
    rooms.join('r1', makeMember('b', bSent))

    rooms.broadcast('r1', { type: 'new-peer', count: 2 }, 'a')

    expect(aSent).toHaveLength(0)
    expect(bSent).toEqual([{ type: 'new-peer', count: 2 }])
  })

  it('broadcast 对未知房间是安全的空操作', () => {
    const rooms = new RoomManager()
    expect(() => rooms.broadcast('nope', { type: 'waiting' })).not.toThrow()
  })

  it('leave 移除成员并返回剩余人数', () => {
    const rooms = new RoomManager()
    const a = makeMember('a')
    rooms.join('r1', a)
    rooms.join('r1', makeMember('b'))

    const result = rooms.leave('r1', a)
    expect(result.removed).toBe(true)
    expect(result.remaining).toBe(1)
    expect(rooms.memberCount('r1')).toBe(1)
  })

  it('最后一个成员离开后房间被回收', () => {
    const rooms = new RoomManager()
    const a = makeMember('a')
    rooms.join('r1', a)
    rooms.leave('r1', a)
    expect(rooms.memberCount('r1')).toBe(0)
    expect(rooms.roomIds()).toHaveLength(0)
  })

  it('重复 leave 是安全的空操作', () => {
    const rooms = new RoomManager()
    const a = makeMember('a')
    rooms.join('r1', a)
    rooms.leave('r1', a)

    const again = rooms.leave('r1', a)
    expect(again.removed).toBe(false)
    expect(again.remaining).toBe(0)
  })

  it('leave 不存在的房间返回 removed=false', () => {
    const rooms = new RoomManager()
    const result = rooms.leave('ghost', makeMember('a'))
    expect(result.removed).toBe(false)
  })

  it('同一成员重复 join 只计一次（Set 语义）', () => {
    const rooms = new RoomManager()
    const a = makeMember('a')
    rooms.join('r1', a)
    const second = rooms.join('r1', a)
    expect(second.memberCount).toBe(1)
    expect(second.existingPeers).toBe(1)
  })

  it('不同房间互相隔离', () => {
    const rooms = new RoomManager()
    rooms.join('r1', makeMember('a'))
    const result = rooms.join('r2', makeMember('b'))
    expect(result.existingPeers).toBe(0)
    expect(rooms.roomIds().sort()).toEqual(['r1', 'r2'])
  })

  it('join 会覆盖旧的 roomId 归属（由调用方先 leave，此处仅验证计数）', () => {
    const rooms = new RoomManager()
    const a = makeMember('a')
    rooms.join('r1', a)
    rooms.join('r2', a)
    expect(rooms.memberCount('r1')).toBe(1) // 未 leave 前仍留在 r1
    expect(rooms.memberCount('r2')).toBe(1)
  })
})
