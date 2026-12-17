/** The caller supplies facts. Never infer backup, rollback or write success from an exception. */
export type Domain = 'DOC'|'SRC'|'PRT'|'NUM'|'IMG'|'LIB'|'NET'|'AUTH'|'MATH'|'CODE'|'FMT'|'EXP'|'CFG'|'HOST'|'SYS'
export interface Issue {
  domain: Domain
  stage: string
  title: string
  explanation: string
  action: string
  verified?: string
  code?: string
  scope?: 'document'|'window'|'task'|'object'|'application'
  risk?: 'warning'|'error'|'critical'
  persistent?: boolean
  retry?: () => void
}

// Only for short, product-authored feedback. Raw exceptions must go through failure().
export function feedbackText(text:string): string {
  return text.slice(0, 2048).replace(/^墨章[：:]\s*/, '')
    .replace(/(?:authorization|bearer|password|token|api[-_]?key|secret)\s*[:= ]\s*[^，；。\n]+/gi, '[认证信息]')
    .replace(/(?:https?:\/\/|data:|file:|[a-z]:[\\/]|\\\\|(?:^|\s)\/)[^，。；\n]*/gi, '[位置]')
    .replace(/[a-zA-Z0-9+_/-]{64,}={0,2}/g, '[数据]').split(/\n\s*at /)[0].trim().slice(0, 360)
}
const causes: Record<string, string> = {
  ENOENT: '找不到文件或目录，请检查是否已移动。',
  EACCES: '访问被拒绝，请检查文件和目录权限。',
  EPERM: '系统拒绝访问，请检查权限或文件占用。',
  EBUSY: '资源正被占用，请关闭占用程序后重试。',
  ENOSPC: '磁盘空间不足，请清理空间后重试。',
  ETIMEDOUT: '连接超时，请检查网络后重试。',
  ECONNREFUSED: '连接被拒绝，请检查服务是否可用。',
  CREDENTIAL_MISSING: '尚未保存图床凭据，未发起上传。',
  CREDENTIAL_UNAVAILABLE: '系统安全存储不可用，已阻止上传。',
  CREDENTIAL_READ_FAILED: '无法读取图床凭据，未发起上传。',
  SOURCE_CHANGED: '原图或文档已变化，请重新核对链接。',
  FILE_NOT_FOUND: '源图片不存在，未发起上传。',
  FILE_NOT_READABLE: '无法读取源图片，未发起上传。',
  INDEX_WRITE_FAILED: '图片索引写入失败，请检查数据目录权限。',
  PICGO_UPLOAD_FAILED: 'PicGo 未能完成本次上传。',
  REMOTE_BRANCH_UNRESOLVED: '无法确认图床分支，请检查仓库权限及分支设置。',
  SOURCE_UNBOUND: '无法确认当前文档，请重新打开后核对。',
  STALE_SOURCE: '文档内容已变化，请重新检查。',
}
export function failure(domain:Domain, stage:string, title:string, cause:unknown, action:string):Issue {
  const raw = typeof cause === 'object' && cause ? (cause as {code?:unknown}).code : cause
  const code = typeof raw === 'string' && Object.prototype.hasOwnProperty.call(causes, raw) ? raw : undefined
  return {domain, stage, title, code, explanation:code ? causes[code] : '', action, persistent:true}
}
export function diagnostic(issue:Issue):string {
  return ['IC-'+issue.domain, feedbackText(issue.stage), issue.code && Object.prototype.hasOwnProperty.call(causes,issue.code) ? issue.code : '',
    issue.risk ?? 'error', issue.scope ?? 'document'].filter(Boolean).join(' · ')
}
