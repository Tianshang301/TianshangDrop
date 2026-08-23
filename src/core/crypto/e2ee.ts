/**
 * 房间端到端加密核心（Web Crypto，无 DOM 依赖）。
 *
 * - 密钥派生：PBKDF2(HMAC-SHA-256, 密码, salt, 600000) → AES-GCM-256
 * - salt：SHA-256("tianshangdrop:" + roomId) 前 16 字节。确定性派生让两端
 *   无需额外信令协商；代价是同房间号的盐固定（预计算弱点），记录于威胁
 *   模型，阶段 4 再评估随机盐交换方案。
 * - 帧格式：[1B 版本][12B IV][密文 = 1B 载荷类型 + 载荷 + 16B GCM 标签]
 *   载荷类型：0x01 = JSON 控制文本，0x00 = 二进制分片。
 * - 密钥仅存在于客户端内存；信令服务器只转发 SDP/ICE，接触不到任何密文。
 */
export const PBKDF2_ITERATIONS = 600_000
const SALT_PREFIX = 'tianshangdrop:'
export const FRAME_VERSION = 1
const IV_LENGTH = 12
const TAG_LENGTH = 16
const HEADER_LENGTH = 1 + IV_LENGTH

/** 加密载荷类型：JSON 控制消息 / 二进制文件分片 */
export const PAYLOAD_KIND_JSON = 0x01
export const PAYLOAD_KIND_BINARY = 0x00

/** 解密失败：密钥不匹配（密码不一致）或数据损坏/被篡改 */
export class DecryptError extends Error {
  constructor(message = '解密失败（房间密码不一致或数据损坏）') {
    super(message)
    this.name = 'DecryptError'
  }
}

function requireSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle
  if (!subtle) throw new Error('当前环境不支持 Web Crypto')
  return subtle
}

function textBytes(text: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>
}

/** 房间确定性盐：SHA-256(前缀 + 房间号) 前 16 字节 */
export async function deriveSalt(roomId: string): Promise<Uint8Array<ArrayBuffer>> {
  const digest = await requireSubtle().digest('SHA-256', textBytes(SALT_PREFIX + roomId))
  return new Uint8Array(digest.slice(0, 16))
}

/**
 * 由房间密码与房间号派生 AES-GCM-256 会话密钥。
 * extractable 为 true 仅用于生成 SAS 校验码（keyFingerprint）；
 * 密钥不落盘、不出进程内存。
 */
export async function deriveRoomKey(password: string, roomId: string): Promise<CryptoKey> {
  if (!password) throw new Error('房间密码不能为空')
  const subtle = requireSubtle()
  const baseKey = await subtle.importKey('raw', textBytes(password), 'PBKDF2', false, ['deriveKey'])
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: await deriveSalt(roomId),
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  )
}

/** SAS 校验码：SHA-256(原始密钥字节) 前 6 位十六进制，供双端人工比对 */
export async function keyFingerprint(key: CryptoKey): Promise<string> {
  const raw = await requireSubtle().exportKey('raw', key)
  const digest = await requireSubtle().digest('SHA-256', raw)
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
  return hex.slice(0, 6).toUpperCase()
}

/** 将任意载荷封装为加密帧（自动生成随机 IV） */
async function sealFrame(
  key: CryptoKey,
  kind: number,
  payload: Uint8Array<ArrayBuffer>,
): Promise<ArrayBuffer> {
  const subtle = requireSubtle()
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_LENGTH))
  const body = new Uint8Array(new ArrayBuffer(1 + payload.byteLength))
  body[0] = kind
  body.set(payload, 1)
  const ciphertext = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, body))
  const frame = new Uint8Array(new ArrayBuffer(HEADER_LENGTH + ciphertext.byteLength))
  frame[0] = FRAME_VERSION
  frame.set(iv, 1)
  frame.set(ciphertext, HEADER_LENGTH)
  return frame.buffer
}

/** 解析并解密封帧；版本/长度不合法或 GCM 校验失败抛 DecryptError */
async function openFrame(
  key: CryptoKey,
  frame: ArrayBuffer,
): Promise<{ kind: number; data: Uint8Array<ArrayBuffer> }> {
  const bytes = new Uint8Array(frame)
  if (bytes.byteLength < HEADER_LENGTH + TAG_LENGTH + 1 || bytes[0] !== FRAME_VERSION) {
    throw new DecryptError('加密帧格式不合法')
  }
  const subtle = requireSubtle()
  let plain: ArrayBuffer
  try {
    plain = await subtle.decrypt(
      { name: 'AES-GCM', iv: bytes.slice(1, 1 + IV_LENGTH) },
      key,
      bytes.slice(HEADER_LENGTH),
    )
  } catch {
    throw new DecryptError()
  }
  const body = new Uint8Array(plain)
  return { kind: body[0]!, data: body.slice(1) }
}

/** 单次解密后的载荷：JSON 文本或二进制分片 */
export type OpenedPayload =
  | { kind: typeof PAYLOAD_KIND_JSON; text: string }
  | { kind: typeof PAYLOAD_KIND_BINARY; data: ArrayBuffer }

/** 解密封帧并按载荷类型分发（通道层唯一入口，避免重复解密） */
export async function openPayload(key: CryptoKey, frame: ArrayBuffer): Promise<OpenedPayload> {
  const { kind, data } = await openFrame(key, frame)
  if (kind === PAYLOAD_KIND_JSON) {
    return { kind, text: new TextDecoder().decode(data) }
  }
  if (kind === PAYLOAD_KIND_BINARY) {
    return { kind, data: data.slice().buffer }
  }
  throw new DecryptError('未知载荷类型')
}

/** 加密 JSON 控制消息（含文件名等元数据） */
export function sealJson(key: CryptoKey, message: unknown): Promise<ArrayBuffer> {
  return sealFrame(key, PAYLOAD_KIND_JSON, textBytes(JSON.stringify(message)))
}

/** 加密二进制文件分片 */
export function sealBinary(key: CryptoKey, data: ArrayBuffer): Promise<ArrayBuffer> {
  return sealFrame(key, PAYLOAD_KIND_BINARY, new Uint8Array(data))
}

/** 解密封帧中的 JSON 控制消息；非 JSON 载荷返回 null */
export async function openJson<T = unknown>(
  key: CryptoKey,
  frame: ArrayBuffer,
): Promise<{ message: T } | null> {
  const { kind, data } = await openFrame(key, frame)
  if (kind !== PAYLOAD_KIND_JSON) return null
  try {
    return { message: JSON.parse(new TextDecoder().decode(data)) as T }
  } catch {
    return null
  }
}

/** 解密封帧中的二进制分片 */
export async function openBinary(key: CryptoKey, frame: ArrayBuffer): Promise<ArrayBuffer> {
  const { kind, data } = await openFrame(key, frame)
  if (kind !== PAYLOAD_KIND_BINARY) throw new DecryptError('载荷类型不符')
  // slice 复制回独立 ArrayBuffer，避免共享底层 buffer 的偏移问题
  return data.slice().buffer
}
