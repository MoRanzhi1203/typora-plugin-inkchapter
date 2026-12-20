import * as path from 'path'
import type { ImageDocumentScopeService } from './image-document-scope-service'
import type { ScopePublication } from './image-scope-store'
import { effectiveFields,safeFile } from './library-overview'
import { IMAGE_SCOPE_OVERRIDABLE_KEYS, sanitizeImageScopeOverrides, scopePathKey } from './image-scope-settings'
import type { ImageScopeKind,ImageScopeOverrides,ImageScopeOverrideKey } from './image-scope-settings'

const keys = IMAGE_SCOPE_OVERRIDABLE_KEYS

export type PolicyHost = { service:ImageDocumentScopeService; refresh():void }
export function policyEditor(service:ImageDocumentScopeService,refresh:()=>void,global?:import('./global-image-policy').GlobalPolicy) {
  return { service,review:reviewPolicy,refresh,global }
}
export type PolicyEditor = ReturnType<typeof policyEditor>
export interface PolicyReview {
  details: Record<string,unknown>
  transfer: boolean
  apply(publication:ScopePublication & { verified?(result:string):void }):Promise<void>
}
export const sensitive:ImageScopeOverrideKey[] = ['storageMode','referenceMode','uploadService','autoUpload','autoLocalizeOnInsert','defaultRemoteProfileId']
const invalid = ():never => { throw Error('INVALID_POLICY_INPUT') }
export function validDirectory(value:unknown) {
  return typeof value === 'string' && value.length <= 512 && value.normalize('NFC') === value &&
    !/[\x00-\x1f\x7f<>:"\\|?*\u202a-\u202e\u2066-\u2069]/.test(value) && !/[\uD800-\uDFFF]/u.test(value) &&
    value.split('/').every(s => s && s.length <= 160 && s.trim() === s && !/[.]$/.test(s) &&
      !/^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?: *\.|$)/i.test(s))
}

export function policyChanges(before:ImageScopeOverrides,patch:Record<string,unknown>,method:string,
  profiles:readonly { remoteProfileId:string }[]) {
  if (method !== 'patch' && method !== 'clear') invalid()
  const candidate:Record<string,unknown> = method === 'clear' ? {} : { ...before }
  if ((method === 'clear') !== (Object.keys(patch).length === 0)) invalid()
  for (const [name,value] of Object.entries(patch)) {
    if (!keys.some(k => k === name)) invalid()
    if (value === null) { delete candidate[name]; continue }
    if (name === 'documentResourceDirectory' && !validDirectory(value)) invalid()
    if (name === 'defaultRemoteProfileId') {
      candidate[name] = value === 'none' ? null : typeof value === 'number' && Number.isSafeInteger(value)
        ? profiles[value]?.remoteProfileId ?? invalid() : invalid()
    } else candidate[name] = value
  }
  const { overrides, problems } = sanitizeImageScopeOverrides(candidate)
  if (problems.length || keys.some(k => candidate[k] !== overrides[k])) invalid()
  const changed = keys.filter(k => before[k] !== overrides[k])
  return { overrides,changed }
}

/** A review binds the exact UI snapshot, not just a document version. No caller-supplied paths. */
export async function reviewPolicy(host:PolicyHost, file:string, kind:ImageScopeKind, method:string,
  patch:Record<string,unknown>, current:()=>boolean):Promise<PolicyReview> {
  const { service } = host, store = service.getStore()
  const active = () => {
    const selected = service.getActiveDocumentPath()
    return current() && !!selected && scopePathKey(selected) === scopePathKey(file)
  }
  if (!active() || !path.isAbsolute(file) || /^[/\\]{2}/.test(file) ||
    kind === 'folder' && path.dirname(file) === path.parse(file).root) throw Error('SCOPE_CHANGED')
  await safeFile(store.getFilePath())
  const context = await service.editContext(active)
  const before = (kind === 'folder' ? context.folderOverride : context.documentOverride) ?? {}
  const profiles = context.resolved.settings.remoteProfiles
  const { overrides,changed } = policyChanges(before,patch,method,profiles)
  if (!changed.length) invalid()
  const projected = context.preview(kind,overrides)
  // A document override can mask the policy a sibling would inherit. Creating
  // a nearer folder layer can also remove an ancestor's transfer restrictions.
  const layer = (value:ImageScopeOverrides) => context.preview(kind,value,kind === 'folder')
  const base = layer(before), next = layer(overrides)
  if (changed.some(k => overrides[k] !== undefined && next.settings[k] !== overrides[k])) invalid()
  const transfer = sensitive.some(k => changed.includes(k) || base.settings[k] !== next.settings[k])
  const details = { target:kind,changed,transfer,before:effectiveFields(context.resolved),after:effectiveFields(projected),
    ...(kind === 'folder' && { folderBefore:effectiveFields(base),folderAfter:effectiveFields(next) }) }
  return { details,transfer,async apply(publication) {
    if (!active()) throw Error('SCOPE_CHANGED')
    await safeFile(store.getFilePath())
    if (kind === 'folder') await service.setFolderScope(overrides,context,publication)
    else await service.setDocumentScope(overrides,context,publication)
    host.refresh()
    if (!await store.refreshForTransfer()) throw Error('SCOPE_CHANGED')
    const result = await service.editContext(active)
    const actual = kind === 'folder' ? result.folderOverride : result.documentOverride
    if (keys.some(k => actual?.[k] !== overrides[k]) || JSON.stringify(result.resolved) !== JSON.stringify(projected) ||
      kind === 'folder' && JSON.stringify(result.preview(kind,actual ?? {},true)) !== JSON.stringify(next)) throw Error('SCOPE_CHANGED')
  } }
}
