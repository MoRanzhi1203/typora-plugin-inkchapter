import * as path from 'path'
import * as fs from 'fs/promises'
import { resolveImageDataPaths } from './image-data-paths'
import { resolveImageSettings,type ImageSettings } from './image-settings'
import { ImageScopeStore } from './image-scope-store'
import { ImageTransferTaskStore } from './image-transfer-task-store'
import { ImageAssetIndex } from './image-asset-index'
import { buildImageLibraryCenter } from './image-library-center'
import { IMAGE_SCOPE_OVERRIDABLE_KEYS,scopeOriginOf,type ResolvedImageScope } from './image-scope-settings'
import { findImagePathConflicts,inspectDirectoryUsage } from './image-path-policy'
import { migrationPathExists } from './migration-path-exists'
import { checkedLibrary } from './local-library'

type Source = { key:string;markdown:string }
export type OverviewMethod = 'summary'|'usage'|'effective'
export type StorageReader = (method:OverviewMethod,source:Source,signal:AbortSignal) => Promise<Record<string,unknown>>
export async function safeFile(file:string) {
  if (/^[/\\]{2}/.test(file)) throw Error('NON_LOCAL')
  if (!await migrationPathExists(file)) return
  const stat = await fs.lstat(file)
  if (stat.nlink !== 1 || stat.size > 16*1024*1024) throw Error('UNSAFE_FILE')
}
async function directory(root:string|null) {
  if (!root) return 'off'
  if (/^[/\\]{2}/.test(root)) return 'unverified'
  try { return await migrationPathExists(root,true) ? 'present' : 'missing' } catch { return 'unverified' }
}

export function effectiveFields(scope:ResolvedImageScope) {
  const { settings } = scope
  const profile = settings.remoteProfiles.findIndex(r => r.remoteProfileId === settings.defaultRemoteProfileId)
  if (settings.documentResourceDirectory.length > 512 || /[:\u0000-\u001f\u007f]/.test(settings.documentResourceDirectory)) throw Error('INVALID_RESOURCE_DIRECTORY')
  return IMAGE_SCOPE_OVERRIDABLE_KEYS.map(key => ({ key,origin:scopeOriginOf(scope,key),
    value:key === 'defaultRemoteProfileId' ? profile < 0 ? null : profile : settings[key] }))
}

/** Read the same stored records and scoped policy as the settings page. Do not
 * probe writability, contact remote profiles or serialize any UI rows. */
export function storageReader(data:()=>string,read:()=>Partial<ImageSettings>|undefined):StorageReader {
  return async (method,source,signal) => {
    const dir = data(), global = resolveImageSettings(read()), dataRoot = resolveImageDataPaths(dir,{ settings:global }).dataRoot
    const store = new ImageScopeStore({ dataRoot })
    const check = () => {
      if (signal.aborted || dir !== data() || JSON.stringify(global) !== JSON.stringify(resolveImageSettings(read()))) throw Error('STALE_SETTINGS')
    }
    const resolve = async () => {
      check()
      await safeFile(store.getFilePath())
      if (!await store.refreshForTransfer()) throw Error('SCOPE_UNAVAILABLE')
      return store.resolveCached(source.key,global)
    }
    const scope = await resolve(), { settings } = scope, paths = resolveImageDataPaths(dir,{ settings })
    let result:Record<string,unknown>
    if (method === 'summary') {
      if (source.markdown.length > 8*1024*1024) throw Error('LIMIT_EXCEEDED')
      const records = path.join(paths.dataRoot,'transfer-tasks.json')
      await safeFile(paths.assetIndexFile); await safeFile(records)
      const index = new ImageAssetIndex(paths.assetIndexFile)
      await index.load(); check()
      const tasks = await new ImageTransferTaskStore(records).list()
      const views = buildImageLibraryCenter({ documentPath:source.key,markdown:source.markdown,paths,settings,assets:index.list(),tasks,
        typoraPreferences:{ insertMode:'unknown',uploader:null } })
      result = { remote:'recorded-only',views:views.map(({ id,counts }) => ({ id,...counts })) }
    } else if (method === 'usage') {
      const roles = { library:paths.libraryRoot,cache:paths.cacheRoot,offline:paths.offlineRoot,staging:paths.stagingRoot,database:paths.databaseRoot }
      const locations = []
      for (const [role,root] of Object.entries(roles)) {
        check()
        const state = await directory(root)
        const marked = role === 'library' && root && state === 'present' ? await checkedLibrary(root).then(()=>true,()=>false) : null
        locations.push({ role,state,marked,writable:null,source:paths.sources[role as keyof typeof roles] })
      }
      const objects = await directory(paths.cacheObjectsDir)
      const usage = objects === 'present' ? await inspectDirectoryUsage(paths.cacheObjectsDir!,{ signal }) : null
      const complete = !!usage && !usage.errors.length && !usage.truncated && !usage.skippedLinks
      const maxBytes = settings.cache.maxSizeMB * 1024 * 1024
      result = { locations,conflicts:findImagePathConflicts(paths).map(({ a,b,kind }) => ({ a,b,kind })),profileCount:settings.remoteProfiles.length,
        cache:{ objects,maxBytes,complete,fileCount:usage?.fileCount ?? null,totalBytes:usage?.totalBytes ?? null,
          overLimit:complete ? usage!.totalBytes > maxBytes : null,truncated:usage?.truncated ?? false,errors:usage?.errors.length ?? 0,skippedLinks:usage?.skippedLinks ?? 0 } }
    } else {
      const fields = effectiveFields(scope)
      result = { enabled:settings.enabled,initialized:settings.initialized,placement:settings.placement,fields,
        library:settings.globalLibrary.mode,cache:settings.cache.mode,limits:settings.limits }
    }
    if (JSON.stringify(await resolve()) !== JSON.stringify(scope)) throw Error('STALE_SETTINGS')
    check()
    return result
  }
}
