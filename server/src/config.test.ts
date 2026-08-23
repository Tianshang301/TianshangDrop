import { describe, expect, it } from 'vitest'
import { DEFAULT_ICE_SERVERS, parseIceServers } from './config'

describe('parseIceServers', () => {
  it('未设置时返回默认 STUN 配置', () => {
    expect(parseIceServers(undefined)).toEqual(DEFAULT_ICE_SERVERS)
    expect(parseIceServers('')).toEqual(DEFAULT_ICE_SERVERS)
    expect(parseIceServers('   ')).toEqual(DEFAULT_ICE_SERVERS)
  })

  it('解析合法的 JSON 数组（含 TURN 凭证）', () => {
    const raw = JSON.stringify([
      { urls: 'stun:stun.example.com:19302' },
      { urls: 'turn:turn.example.com:3478', username: 'u', credential: 'p' },
    ])
    const parsed = parseIceServers(raw)
    expect(parsed).toHaveLength(2)
    expect(parsed[1]).toEqual({
      urls: 'turn:turn.example.com:3478',
      username: 'u',
      credential: 'p',
    })
  })

  it('非法 JSON 回退到默认配置', () => {
    expect(parseIceServers('{not json')).toEqual(DEFAULT_ICE_SERVERS)
  })

  it('空数组与非数组 JSON 回退到默认配置', () => {
    expect(parseIceServers('[]')).toEqual(DEFAULT_ICE_SERVERS)
    expect(parseIceServers('"stun:x"')).toEqual(DEFAULT_ICE_SERVERS)
    expect(parseIceServers('{}')).toEqual(DEFAULT_ICE_SERVERS)
  })

  it('缺少 urls 字段的条目回退到默认配置', () => {
    expect(parseIceServers('[{"username":"u"}]')).toEqual(DEFAULT_ICE_SERVERS)
  })
})
