/** No host, SDK or platform dependencies. Tool schemas also drive host validation. */
export const protocol = '1.0'
export const connectorVersion = '1.0.0'
export const frameLimit = 65536
export const idPattern = /^[a-f0-9]{32}$/
const id = { type: 'string', pattern: idPattern.source } as const
const offset = { type: 'integer', minimum: 0, maximum: 0x7fffffff } as const
const ref = { docId: id, version: id }
const cursor = { ...ref, offset }
const required = ['docId', 'version']
const schema = (properties: Record<string, typeof id | typeof offset | { type: 'string'; enum: string[] }>, required: string[] = []) =>
  ({ type: 'object' as const, properties, required, additionalProperties: false })
export const definitions = {
  inkchapter_get_capabilities: schema({}),
  inkchapter_get_active_document: schema({}),
  inkchapter_read_document: schema(cursor, required),
  inkchapter_get_outline: schema(cursor, required),
  inkchapter_read_section: schema({ ...cursor, sectionId: id }, [...required, 'sectionId']),
  inkchapter_get_diagnostics: schema({ ...cursor, severity: { type: 'string', enum: ['error','warning','info'] } }, required),
}
export type Tool = keyof typeof definitions
export type Args = { docId?: string; version?: string; offset?: number; sectionId?: string; severity?: string }
export const tools = Object.keys(definitions) as Tool[]
export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
export const exact = (v: Record<string, unknown>, keys: string[]) =>
  Object.keys(v).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(v, k))
export function valid(name: unknown, args: unknown): args is Args {
  if (typeof name !== 'string' || !tools.includes(name as Tool) || !isObject(args)) return false
  const spec = definitions[name as Tool]
  return spec.required.every(k => Object.prototype.hasOwnProperty.call(args, k)) && Object.entries(args).every(([k, v]) => {
    if (!Object.prototype.hasOwnProperty.call(spec.properties, k)) return false
    const field = spec.properties[k]
    if (field.type === 'integer') return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= field.maximum
    return typeof v === 'string' && ('enum' in field ? field.enum.includes(v) : idPattern.test(v))
  })
}
export const messages = {
  HOST_OFFLINE: '目标窗口未联通', PROTOCOL_UNSUPPORTED: '协议不兼容', AUTH_REQUIRED: '请在墨章中配对',
  PERMISSION_DENIED: '未获本次授权', DOCUMENT_UNBOUND: '当前文档身份无法确认', DOC_NOT_AUTHORIZED: '文档授权失效',
  STALE_SOURCE: '请重新获取文档版本', STALE_DIAGNOSTICS: '请等待同版本检测结果', CAPABILITY_UNAVAILABLE: '服务不可用',
  INVALID_REQUEST: '请求无效', LIMIT_EXCEEDED: '超出限制', TIMEOUT: '请求超时', CANCELLED: '已取消', INTERNAL_ERROR: '服务异常',
}
export type Code = keyof typeof messages
export function failure(requestId: string, code: Code) {
  return { ok: false as const, requestId, error: { code, message: messages[code],
    retryable: ['HOST_OFFLINE','STALE_SOURCE','STALE_DIAGNOSTICS','TIMEOUT','DOCUMENT_UNBOUND'].includes(code) } }
}
