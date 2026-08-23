import type { IceServerConfig } from '../../../shared/protocol'
import { DEFAULT_ICE_SERVERS } from '../../config'

export interface ClientConfig {
  iceServers: IceServerConfig[]
}

/** 获取服务端下发的 ICE 配置；失败时回退到内置 STUN 列表 */
export async function fetchClientConfig(): Promise<ClientConfig> {
  try {
    const res = await fetch('/api/config')
    if (!res.ok) return { iceServers: DEFAULT_ICE_SERVERS }
    const data = (await res.json()) as { iceServers?: IceServerConfig[] }
    return {
      iceServers:
        data.iceServers && data.iceServers.length > 0 ? data.iceServers : DEFAULT_ICE_SERVERS,
    }
  } catch {
    return { iceServers: DEFAULT_ICE_SERVERS }
  }
}

/** 获取服务器所在局域网 IPv4；失败返回 null（前端展示手动输入降级 UI） */
export async function fetchLanAddress(): Promise<string | null> {
  try {
    const res = await fetch('/api/ip')
    if (!res.ok) return null
    const data = (await res.json()) as { ips?: { address: string; family: string }[] }
    const first = data.ips?.[0]
    return first && typeof first.address === 'string' ? first.address : null
  } catch {
    return null
  }
}
