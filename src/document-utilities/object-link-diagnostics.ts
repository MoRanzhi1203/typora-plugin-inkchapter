import type { ObjectLinkIssue } from '../heading-numbering/object-links'

/** Same code, severity and guidance for the source producer, drawer and inline hints. */
function issue(code: string, title: string, description: string, suggestion: string, severity: 'error' | 'warning' = 'error') {
  return { code, title, description, suggestion, severity }
}
export const objectLinkIssues = {
  invalid: issue('OBJECT_METADATA_INVALID', '对象链接格式异常', '对象链接缺少可识别的类型、标识或文字。', '检查题名链接格式，或重新插入引用。'),
  type: issue('OBJECT_LINK_TYPE_MISMATCH', '对象类型不匹配', '链接标识与目标对象的类型不同。', '核对图、表、代码或公式类型，再选择目标。'),
  competing: issue('OBJECT_CAPTION_COMPETING', '题名归属不明', '相邻题名可能指向同一对象。', '将题名移到对应对象旁边，再逐项核对。'),
  orphan: issue('OBJECT_CAPTION_ORPHAN', '题名缺少对象', '题名旁没有匹配的独立对象。', '检查对象是否已移动、删除或位于其他容器。'),
  duplicate: issue('OBJECT_ID_DUPLICATE', '对象标识重复', '多个对象使用了同一标识。', '先核对引用归属，再为副本设置独立标识。'),
  missing: issue('OBJECT_REFERENCE_MISSING', '引用目标缺失', '目标已删除或题名已脱离对象。', '恢复原对象，或重新选择引用目标。'),
  ambiguous: issue('OBJECT_REFERENCE_AMBIGUOUS', '引用目标不唯一', '多个对象与此引用匹配，已暂停更新。', '先解决标识冲突，再检查引用目标。'),
  unavailable: issue('OBJECT_REFERENCE_UNAVAILABLE', '引用内容不可用', '目标没有可供此引用使用的名称或编号。', '补齐名称或编号，或改用其他引用形式。'),
  stale: issue('OBJECT_REFERENCE_STALE', '引用文字已过期', '引用文字与目标的当前名称或编号不一致。', '核对目标，预览并同步引用文字。', 'warning'),
  'number-conflict': issue('OBJECT_FIXED_NUMBER_CONFLICT', '固定编号冲突', '固定编号与同类对象的编号重复。', '检查同类对象的编号，调整固定编号或改用自动编号。'),
} satisfies Record<ObjectLinkIssue['code'], ReturnType<typeof issue>>

export const linkRules = Object.values(objectLinkIssues)
export const linkHints = Object.fromEntries(linkRules.map(r => [r.code, r.title]))
export const linkSeverity = new Map(linkRules.map(r => [r.code, r.severity]))
