import { describe, expect, it } from 'vitest'
import {
  DecryptError,
  FRAME_VERSION,
  PBKDF2_ITERATIONS,
  deriveRoomKey,
  deriveSalt,
  keyFingerprint,
  openBinary,
  openJson,
  sealBinary,
  sealJson,
} from './e2ee'

describe('deriveSalt / deriveRoomKey', () => {
  it('同一房间号派生出确定性的盐', async () => {
    const a = await deriveSalt('room1')
    const b = await deriveSalt('room1')
    expect([...a]).toEqual([...b])
    expect(a.byteLength).toBe(16)
    expect([...(await deriveSalt('room2'))]).not.toEqual([...a])
  })

  it('同房间号与密码派生出可互通的密钥，SAS 一致', async () => {
    const keyA = await deriveRoomKey('共享密码', 'room1')
    const keyB = await deriveRoomKey('共享密码', 'room1')
    expect(await keyFingerprint(keyA)).toBe(await keyFingerprint(keyB))
    expect(await keyFingerprint(keyA)).toMatch(/^[0-9A-F]{6}$/)
  })

  it('不同密码或房间号的 SAS 不同', async () => {
    const a = await keyFingerprint(await deriveRoomKey('pw1', 'room'))
    const b = await keyFingerprint(await deriveRoomKey('pw2', 'room'))
    const c = await keyFingerprint(await deriveRoomKey('pw1', 'other-room'))
    expect(a).not.toBe(b)
    expect(a).not.toBe(c)
  })

  it('空密码拒绝派生；迭代次数符合设计常量', async () => {
    await expect(deriveRoomKey('', 'room')).rejects.toThrow('房间密码不能为空')
    expect(PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(600_000)
  })
})

describe('JSON 帧加解密封装', () => {
  it('加密后解出一致的 JSON（含中文与元数据）', async () => {
    const key = await deriveRoomKey('pw', 'room')
    const message = {
      type: 'file-start',
      name: '机密文件.txt',
      size: 1024,
      sessionId: 'abc123',
    }
    const frame = await sealJson(key, message)
    // 密文中不应出现明文文件名
    expect(new TextDecoder().decode(frame)).not.toContain('机密文件')

    const opened = await openJson<typeof message>(key, frame)
    expect(opened?.message).toEqual(message)
  })

  it('错误密钥解密抛 DecryptError', async () => {
    const key = await deriveRoomKey('正确密码', 'room')
    const wrong = await deriveRoomKey('错误密码', 'room')
    const frame = await sealJson(key, { type: 'text' })
    await expect(openJson(wrong, frame)).rejects.toBeInstanceOf(DecryptError)
  })

  it('篡改密文位导致校验失败', async () => {
    const key = await deriveRoomKey('pw', 'room')
    const frame = new Uint8Array(await sealJson(key, { type: 'progress-update' }))
    frame[frame.length - 3]! ^= 0xff
    await expect(openJson(key, frame.buffer as ArrayBuffer)).rejects.toBeInstanceOf(DecryptError)
  })

  it('版本字节不合法直接拒绝', async () => {
    const key = await deriveRoomKey('pw', 'room')
    const frame = new Uint8Array(await sealJson(key, { ok: true }))
    frame[0] = FRAME_VERSION + 9
    await expect(openJson(key, frame.buffer as ArrayBuffer)).rejects.toBeInstanceOf(DecryptError)
    // 截断的帧同样拒绝
    await expect(
      openJson(key, (await sealJson(key, { ok: true })).slice(0, 10)),
    ).rejects.toBeInstanceOf(DecryptError)
  })

  it('二进制载荷走 openBinary，JSON 载荷不被误读', async () => {
    const key = await deriveRoomKey('pw', 'room')
    const raw = new Uint8Array([0, 255, 1, 254, 128, 7])
    const roundtrip = await openBinary(key, await sealBinary(key, raw.buffer as ArrayBuffer))
    expect([...new Uint8Array(roundtrip)]).toEqual([...raw])

    // 二进制帧不满足 JSON 载荷类型，返回 null 而非抛错
    const binaryFrame = await sealBinary(key, raw.buffer as ArrayBuffer)
    await expect(openJson(key, binaryFrame)).resolves.toBeNull()

    // 二进制分片解密用错载荷类型时如实报错
    await expect(openBinary(key, await sealJson(key, { type: 'text' }))).rejects.toBeInstanceOf(
      DecryptError,
    )
  })
})
