/** Shared, closed schemas. No host, SDK or platform imports. */
export const protocol = '1.1'
export const connectorVersion = '1.1.0'
export const frameLimit = 65536
export const idPattern = /^[a-f0-9]{32}$/
export type Patch = { start: number; end: number; before: string; after: string }
export type Args = { docId?: string; version?: string; offset?: number; sectionId?: string; severity?: string
  proposalId?: string; changes?: Patch[]; summary?: string; code?: string }
interface Field { type: string; pattern?: string; minimum?: number; maximum?: number; enum?: string[]; maxLength?: number
  minItems?: number; maxItems?: number; items?: Shape }
interface Shape { type: 'object'; properties: Record<string, Field>; required: string[]; additionalProperties: false }
function schema(properties: Record<string, Field>, required = Object.keys(properties)): Shape {
  return { type: 'object', properties, required, additionalProperties: false }
}
const id = { type: 'string', pattern: idPattern.source }
const offset = { type: 'integer', minimum: 0, maximum: 0x7fffffff }
const ref = { docId: id, version: id }
const cursor = { ...ref, offset }
const required = ['docId', 'version']
const operation = schema({ proposalId: id })
const text = { type: 'string', maxLength: 2400 }
export const edits = {
  inkchapter_propose_edits: schema({ ...ref, summary: { type: 'string', maxLength: 160 }, changes: {
    type: 'array', minItems: 1, maxItems: 24, items: schema({ start: offset, end: offset, before: text, after: text }),
  } }, [...required, 'changes']),
  inkchapter_preview_edits: operation,
  inkchapter_propose_diagnostic_fixes: schema({ ...ref, code: { type: 'string', pattern: '^[A-Z0-9_]{1,100}$' } }, required),
  inkchapter_request_apply: operation,
  inkchapter_get_operation_status: operation,
  inkchapter_cancel_operation: operation,
}
export const definitions = {
  inkchapter_get_capabilities: schema({}),
  inkchapter_get_active_document: schema({}),
  inkchapter_read_document: schema(cursor, required),
  inkchapter_get_outline: schema(cursor, required),
  inkchapter_read_section: schema({ ...cursor, sectionId: id }, [...required, 'sectionId']),
  inkchapter_get_diagnostics: schema({ ...cursor, severity: { type: 'string', enum: ['error','warning','info'] } }, required),
  ...edits,
}
export type Tool = keyof typeof definitions
export const tools = Object.keys(definitions) as Tool[]
export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
export const exact = (v: Record<string, unknown>, keys: string[]) =>
  Object.keys(v).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(v, k))
function matches(spec: Shape, args: unknown): boolean {
  return isObject(args) && spec.required.every(k => Object.prototype.hasOwnProperty.call(args, k)) && Object.entries(args).every(([k, v]) => {
    if (!Object.prototype.hasOwnProperty.call(spec.properties, k)) return false
    const field = spec.properties[k]
    if (field.type === 'array') return Array.isArray(v) && v.length >= field.minItems! && v.length <= field.maxItems! && v.every(p => matches(field.items!, p))
    if (field.type === 'integer') return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= field.maximum!
    return typeof v === 'string' && (!field.pattern || new RegExp(field.pattern).test(v)) && (!field.enum || field.enum.includes(v)) &&
      (!field.maxLength || v.length <= field.maxLength) && !/[\uD800-\uDFFF]/u.test(v)
  })
}
export function valid(name: unknown, args: unknown): args is Args {
  return typeof name === 'string' && tools.includes(name as Tool) && matches(definitions[name as Tool], args)
}
export const messages = {
  SOURCE_DISK_CONFLICT: '磁盘基线已变或无法核实', DOCUMENT_LOCKED: '当前文档不可编辑', IME_ACTIVE: '请先完成输入法组合',
  HOST_AMBIGUOUS: '文档在另一连接中已被占用', PROTECTED_SOURCE: '修改涉及受保护的源码或结构',
  APPROVAL_REQUIRED: '需要本地预览和确认', APPROVAL_DENIED: '已拒绝本次修改', APPROVAL_EXPIRED: '提案或批准已失效',
  READBACK_FAILED: '可能已写入，回读未通过，请核对编辑器，勿重试', DISK_UNCONFIRMED: '没有确认磁盘保存',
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
