import * as path from 'path'
import { identity } from './local-target'
import { Refusal } from './document'

export const directoryRoles = {
  markdownSource:'Markdown 复制来源',markdownTarget:'Markdown 复制目标',
  migrationProject:'迁移工程（扫描正文）',migrationSource:'迁移旧图库',migrationTarget:'迁移目标图库',
  packageSource:'分享包来源（导出时为稿件项目根，接收时为已解压包目录）',packageTarget:'分享包输出父目录',downloadRoot:'下载图片',sourceRoot:'图片来源（只读）',libraryRoot:'本地图库',projectRoot:'项目资源',cacheRoot:'缓存',offlineRoot:'离线副本',
  uploadStagingRoot:'上传暂存',databaseRoot:'数据库' } as const
export type DirectoryRole = keyof typeof directoryRoles
export type DirectoryChoices = Partial<Record<DirectoryRole,string>> & { webOrigins?:string; profileTargets?:string }
export type DirectoryResolver = (role:DirectoryRole) => string

/** Capture physical identities only from the local pairing dialog. No client path parsing. */
export function bindDirectories(choices:DirectoryChoices):DirectoryResolver {
  const bound = new Map<DirectoryRole,{ file:string; stamp:string }>()
  for (const role of Object.keys(directoryRoles) as DirectoryRole[]) {
    const file = choices[role]
    if (!file) continue
    if (file.length > 512 || file.trim() !== file || !path.isAbsolute(file) || path.normalize(file) !== file ||
      !path.relative(path.parse(file).root,file) || /[\x00-\x1f\x7f]/.test(file)) throw new Refusal('TARGET_UNSAFE')
    bound.set(role,{ file,stamp:identity(file,true) })
  }
  return role => {
    const item = bound.get(role)
    if (!item) throw new Refusal('PERMISSION_DENIED')
    if (identity(item.file,true) !== item.stamp) throw new Refusal('RESOURCE_CHANGED')
    return item.file
  }
}
