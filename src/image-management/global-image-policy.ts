import * as fs from 'fs'
import * as path from 'path'
import { resolveImageSettings } from './image-settings'
import type { ImageSettings } from './image-settings'
import { IMAGE_SCOPE_OVERRIDABLE_KEYS,resolveImageSettingsForDocument,scopePathKey } from './image-scope-settings'
import { resolveImageDataPaths } from './image-data-paths'
import { checkedLibrary } from './local-library'
import { IMAGE_LIBRARY_MARKER } from './image-library-inspection'
import { findImagePathConflicts } from './image-path-policy'
import { policyChanges,sensitive } from './image-policy-edit'
import type { PolicyReview,PolicyHost } from './image-policy-edit'
import { effectiveFields } from './library-overview'

export type ImageDirectory = 'libraryRoot'|'projectRoot'|'cacheRoot'|'offlineRoot'|'uploadStagingRoot'|'databaseRoot'
export interface ImagePreferences {
  get(key:'image'):ImageSettings|undefined
  configurationRevision:number
  commitImage(next:ImageSettings,check:()=>void):void
}
export type GlobalPolicy = ReturnType<typeof globalPolicy>
const invalid = ():never => { throw Error('INVALID_POLICY_INPUT') }
const roles = { libraryRoot:'globalLibrary',cacheRoot:'cache',offlineRoot:'offline',uploadStagingRoot:'uploadStaging',databaseRoot:'database' } as const
const limits = ['maxConcurrentUploads','maxConcurrentDownloads','maxTransientRetries','downloadMaxBytes'] as const
const options = ['enabled','placement','libraryMode','cacheMode','cacheMaxSizeMB','projectRoot',...Object.keys(roles),...limits,...IMAGE_SCOPE_OVERRIDABLE_KEYS]
function describe(settings:ImageSettings) {
  const fields = effectiveFields(resolveImageSettingsForDocument({ globalSettings:settings,documentPath:null,entries:[] }))
  return { enabled:settings.enabled,initialized:settings.initialized,placement:settings.placement,libraryMode:settings.globalLibrary.mode,
    cacheMode:settings.cache.mode,cacheMaxSizeMB:settings.cache.maxSizeMB,...settings.limits,
    ...Object.fromEntries(fields.map(f => [f.key,f.value])),projectRoot:!!settings.projectRoot,
    ...Object.fromEntries(Object.entries(roles).map(([k,r]) => [k,!!settings[r].root])) }
}
function marker(root:string) {
  const info = fs.lstatSync(path.join(root,IMAGE_LIBRARY_MARKER),{ bigint:true })
  if (!info.isFile() || info.nlink !== 1n || info.size > 4096n) throw Error('LIBRARY_CHANGED')
  return [info.dev,info.ino,info.ctimeNs,info.mtimeNs,info.size].join(':')
}

/** Patch only requested settings. The unfiltered store (including credentials'
 * references and extension fields) is never part of the machine response. */
export function globalPolicy(store:ImagePreferences,data:()=>string) {
  return async (host:PolicyHost,file:string,method:string,settings:Record<string,unknown>,current:()=>boolean,
    directory:(role:ImageDirectory)=>string):Promise<PolicyReview> => {
    const dir = data(), revision = store.configurationRevision, raw = store.get('image'), snapshot = JSON.stringify(raw)
    const before = resolveImageSettings(raw), requested = Object.keys(settings)
    if (!requested.length || requested.some(k => !options.includes(k) || settings[k] == null)) invalid()
    const switching = method === 'switch'
    if (switching ? settings.libraryRoot !== 'authorized' || settings.libraryMode !== 'archive' || requested.length !== 2 : method !== 'patch') invalid()
    const bound = new Map<ImageDirectory,string>()
    const root = (role:ImageDirectory) => {
      if (settings[role] === 'default') return ''
      if (settings[role] !== 'authorized') return invalid()
      const selected = directory(role)
      bound.set(role,selected)
      return selected
    }
    const patch = Object.fromEntries(IMAGE_SCOPE_OVERRIDABLE_KEYS.filter(k => Object.hasOwn(settings,k)).map(k => [k,settings[k]]))
    const fields = Object.keys(patch).length ? policyChanges({},patch,'patch',before.remoteProfiles).overrides : {}
    const draft = { ...before,...raw,...fields }
    const update = draft as unknown as Record<string,unknown>
    for (const name of ['enabled','placement']) if (Object.hasOwn(settings,name)) update[name] = settings[name]
    if ('projectRoot' in settings) draft.projectRoot = root('projectRoot')
    for (const key of Object.keys(roles) as (keyof typeof roles)[]) if (key in settings) {
      const section = roles[key]
      update[section] = { ...before[section],...raw?.[section],root:root(key) }
    }
    if ('libraryMode' in settings) update.globalLibrary = { ...before.globalLibrary,...draft.globalLibrary,mode:settings.libraryMode }
    if ('cacheMode' in settings || 'cacheMaxSizeMB' in settings) update.cache = { ...before.cache,...draft.cache,
      ...('cacheMode' in settings && { mode:settings.cacheMode }),...('cacheMaxSizeMB' in settings && { maxSizeMB:settings.cacheMaxSizeMB }) }
    for (const key of limits) if (key in settings) update.limits = { ...before.limits,...draft.limits,[key]:settings[key] }
    const next = resolveImageSettings(draft), after = describe(next), previous = describe(before)
    for (const name of requested) {
      if (name === 'projectRoot') { if (next.projectRoot !== draft.projectRoot) invalid(); continue }
      if (Object.hasOwn(roles,name)) {
        const section = roles[name as keyof typeof roles]
        if (next[section].root !== draft[section].root) invalid()
        continue
      }
      const expected = name === 'defaultRemoteProfileId' && settings[name] === 'none' ? null : settings[name]
      if (after[name as keyof typeof after] !== expected) invalid()
    }
    if (JSON.stringify(before) === JSON.stringify(next)) invalid()
    if (next.placement === 'project' && !next.projectRoot && ('projectRoot' in settings || 'placement' in settings)) invalid()
    const locations = requested.some(k => k.endsWith('Root') || k === 'libraryMode')
    if (locations && findImagePathConflicts(resolveImageDataPaths(dir,{ settings:next })).length) invalid()
    const library = ('libraryRoot' in settings || 'libraryMode' in settings) && next.globalLibrary.root
    const stamp = library ? marker(await checkedLibrary(library)) : null
    const check = () => {
      const active = host.service.getActiveDocumentPath()
      if (!current() || !active || scopePathKey(active) !== scopePathKey(file) || data() !== dir || revision !== store.configurationRevision ||
        JSON.stringify(store.get('image')) !== snapshot || library && marker(library) !== stamp) throw Error('CONFIG_CONFLICT')
      for (const [role,value] of bound) if (directory(role) !== value) throw Error('CONFIG_CONFLICT')
    }
    check()
    const transfer = requested.some(k => k === 'enabled' || sensitive.some(key => key === k))
    const details = { target:'global',method,requested,transfer,before:previous,after,authorizedDirectories:[...bound.keys()] }
    return { details,transfer,async apply(publication) {
      check()
      if (library) await checkedLibrary(library)
      await publication.prepare()
      check()
      store.commitImage(draft,() => { check(); publication.dispatch() })
      host.refresh()
      if (!current() || data() !== dir || JSON.stringify(store.get('image')) !== JSON.stringify(draft) ||
        JSON.stringify(resolveImageSettings(store.get('image'))) !== JSON.stringify(next)) throw Error('CONFIG_UNCONFIRMED')
    } }
  }
}
