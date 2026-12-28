import * as path from 'path'
import { digest } from '../infrastructure/document-version-io'
import { applySourcePatches } from '../infrastructure/source-patches'
import { parseMarkdownImageReferences } from '../image-management/image-asset-model'
import type { MarkdownImageReference } from '../image-management/image-asset-model'
import { detachedImageToken } from '../image-management/image-reference-rewrite'
import { decodeInlineImage, imageObjectName, inspect, exceedsInlineLimit } from '../image-management/image-validation'
import { validateRemoteImageUrl } from '../image-management/image-remote-url'
import { gitBlob } from '../image-management/github-resources'
import { cancelled, checkPath, checkSize, resource } from './model'
import type { Delivery, Relation, Resource } from './model'
import { readRegular } from './local-store'
import type { GitHubStore } from './github-store'
import type { LocalStore } from './local-store'
import type { Index, Library } from './libraries'
import { address } from './libraries'

type Image = ReturnType<typeof inspect>
export interface AssetPlan {
  source:string
  rows:{ ref:MarkdownImageReference; link:Relation; image?:Image; local?:string; gallery?:boolean }[]
}
export type PublicUpload = (image:Image,signal:AbortSignal,guard:()=>void)=>Promise<string>
type Step = (step:string)=>Promise<void>
const join = path.posix.join
function assetPath(doc:string,ref:MarkdownImageReference) {
  const value = ref.resolved.decoded.replace(/\\/g,'/')
  if (ref.resolved.kind !== 'local-relative' || value.startsWith('/') || !/\.(png|jpe?g|gif|webp|bmp)$/i.test(value))
    throw Error('INVALID_PATH')
  return checkPath(join(path.posix.dirname(doc),value))
}
function references(text:string,file:string) {
  const refs = parseMarkdownImageReferences(text,file)
  if (refs.length > 512) throw Error('LIMIT_EXCEEDED')
  return refs
}
function publicUrl(url:string) {
  return /^https:\/\//i.test(url) && !/[?#]/.test(url) && validateRemoteImageUrl(url).ok
}
function linkFor(ref:MarkdownImageReference,seen:Set<string>,image?:Image):Relation {
  const { kind,decoded } = ref.resolved
  const id = 'image-'+(image?.hash ?? digest(decoded))
  const remote = kind === 'remote'
  const link:Relation = { id, reference:kind === 'data' ? 'data:'+id : ref.rawDestination,
    form:kind === 'data'?'inline':remote?'url':kind === 'local-absolute'?'absolute':'relative',
    remote:false, available:!!image, required:!remote && kind !== 'data', duplicate:seen.has(id) }
  seen.add(id)
  return link
}
export function planAssets(text:string,file:string,gallery?:string):AssetPlan {
  const seen = new Set<string>(), loaded = new Map<string,Image>()
  let total = 0
  const rows = references(text,file).map(ref => {
    const { kind,fsPath,decoded } = ref.resolved
    let image:Image|undefined, local:string|undefined, central = false
    if (kind === 'remote' && !publicUrl(decoded)) throw Error('UNSAFE_CONTENT')
    try {
      if (kind === 'data') image = decodeInlineImage(decoded)
      if (fsPath) {
        const inside = (root:string) => {
          const relative = path.relative(root,fsPath)
          return !relative.startsWith('..') && !path.isAbsolute(relative) && !!relative
        }
        central = !!gallery && inside(gallery)
        if (!central && !inside(path.dirname(file))) throw Error('INVALID_PATH')
        checkPath(path.relative(central ? gallery! : path.dirname(file),fsPath).replace(/\\/g,'/'))
        local = fsPath
        image = loaded.get(fsPath)
        if (!image) {
          const sample = readRegular(fsPath)
          if (sample) { image = inspect(sample.bytes); loaded.set(fsPath,image); total += image.bytes.length }
        }
      }
    } catch { image = undefined }
    if (total > 32 * 1024 * 1024) throw Error('LIMIT_EXCEEDED')
    return { ref,image,local,gallery:central,link:linkFor(ref,seen,image) }
  })
  return { source:text,rows }
}
async function copy(store:GitHubStore,file:string,image:Image,guard:()=>void) {
  const existing = await store.stat(file)
  if (existing) {
    if (existing.version !== gitBlob(image.bytes) || digest(await store.read(file,existing.version)) !== image.hash)
      throw Error('REMOTE_CONFLICT')
  } else await store.put(file,image.bytes,undefined,guard)
}
export async function deliver(plan:AssetPlan,strategy:Delivery,target:string,store:GitHubStore,
  signal:AbortSignal,guard:()=>void,done:Step,publish?:PublicUpload) {
  const patches = [], outputs = new Map<string,string>()
  const downloaded = new Map<string,Image>()
  let projected = Buffer.byteLength(plan.source), total = 0
  for (const row of plan.rows) {
    const { ref,local,link } = row
    cancelled(signal)
    if (strategy === 'original' || strategy === 'text' || (link.form === 'inline' && strategy === 'embedded')) continue
    if (link.form === 'url') {
      if (strategy !== 'embedded') continue
      const file = store.imagePath(ref.resolved.decoded)
      if (!file) continue
      let asset = downloaded.get(file)
      if (!asset) {
        guard()
        const meta = await store.stat(file)
        if (!meta) throw Error('ASSET_MISSING')
        total += meta.size
        if (total > 32 * 1024 * 1024) throw Error('LIMIT_EXCEEDED')
        asset = inspect(await store.read(file,meta.version))
        downloaded.set(file,asset)
      }
      row.image = asset
      link.id = 'image-'+asset.hash
      link.available = true
      link.duplicate = outputs.has(asset.hash)
    }
    const image = row.image
    if (!image || image.format === 'svg+xml') throw Error('ASSET_MISSING')
    const verify = () => {
      guard()
      if (local && readRegular(local)?.version.sha !== image.hash) throw Error('LOCAL_CONFLICT')
    }
    verify()
    let destination = outputs.get(image.hash)
    if (!destination) {
      if (strategy === 'embedded') {
        if (exceedsInlineLimit(image.bytes.length)) throw Error('LIMIT_EXCEEDED')
        destination = 'data:image/'+image.format+';base64,'+image.bytes.toString('base64')
      } else if (strategy === 'project') {
        destination = 'assets/'+imageObjectName(image)
        await copy(store,join(path.posix.dirname(target),destination),image,verify)
        await done('资源 '+image.hash)
      } else {
        if (!publish) throw Error('NOT_CONNECTED')
        destination = await publish(image,signal,verify)
        if (!publicUrl(destination)) throw Error('ACCESS_UNVERIFIED')
        await done('公开图库 '+image.hash)
      }
      outputs.set(image.hash,destination)
    }
    const indirect = ref.syntax === 'markdown-reference'
    const start = indirect ? ref.tokenStart : ref.destinationStart
    const before = plan.source.slice(start,indirect ? ref.tokenEnd : ref.destinationEnd)
    const after = indirect ? detachedImageToken(plan.source,ref,destination) : destination
    if (start < 0 || !after || (!indirect && before !== ref.rawDestination)) throw Error('STALE_PLAN')
    projected += Buffer.byteLength(after)-Buffer.byteLength(before)
    checkSize(projected)
    patches.push({ start,before,after })
  }
  return applySourcePatches(plan.source,patches)
}

/** Restore only regular image blobs inside the approved root. Never fetch an arbitrary document URL. */
export async function materialize(text:string,doc:string,store:GitHubStore,signal:AbortSignal,done:Step,
  output:{ local:LocalStore; prefix:string; working?:string } | { remote:GitHubStore; file:string },index:Index) {
  const seen = new Set<string>(), loaded = new Map<string,Image>()
  const rows:AssetPlan['rows'] = []
  let total = 0
  const localName = (source:string,ref:MarkdownImageReference) => {
    if (!('local' in output)) throw Error('INVALID_PATH')
    // A remote rename need not move an open editor's folder on disk.
    return join(output.prefix,output.working ? assetPath(output.working,ref) : source)
  }
  for (const ref of references(text,doc)) {
    cancelled(signal)
    const { kind,decoded } = ref.resolved
    let image:Image|undefined, local:string|undefined
    if (kind === 'data') image = decodeInlineImage(decoded)
    else if (kind === 'remote') {
      if (!publicUrl(decoded)) throw Error('UNSAFE_CONTENT')
    } else {
      const source = assetPath(doc,ref)
      image = loaded.get(source)
      if (!image) {
        const meta = await store.stat(source)
        if (!meta) throw Error('ASSET_MISSING')
        const key = 'asset/'+meta.version
        const bytes = await index.cached(key,meta.version) ?? await store.read(source,meta.version)
        image = inspect(bytes)
        if (image.format === 'svg+xml' || gitBlob(bytes) !== meta.version) throw Error('UNSUPPORTED_IMAGE')
        total += bytes.length
        if (total > 64 * 1024 * 1024) throw Error('LIMIT_EXCEEDED')
        await index.cache(key,meta.version,bytes)
        loaded.set(source,image)
        if ('local' in output) {
          const file = localName(source,ref)
          if (output.prefix && process.platform === 'win32' && output.local.resolve(file).length >= 260)
            throw Error('HOST_PATH_LIMIT')
          const existing = await output.local.stat(file)
          if (existing && existing.version !== image.hash) throw Error('LOCAL_CONFLICT')
          if (!existing) await output.local.put(file,bytes)
        } else await copy(output.remote,assetPath(output.file,ref),image,() => cancelled(signal))
        await done('图片 '+image.hash)
      }
      if ('local' in output) local = output.local.resolve(localName(source,ref))
    }
    const link = linkFor(ref,seen,image)
    link.remote = kind === 'local-relative'
    rows.push({ ref,image,link,local })
  }
  return { source:text,rows }
}

export async function associate(index:Index,id:string,lib:Library,doc:string,plan:AssetPlan,delivery:Delivery) {
  await index.change(({ resources }) => {
    const entry = resources.find(x => x.id === id)
    if (!entry) throw Error('STALE_PLAN')
    entry.relations = plan.rows.map(row => row.link)
    for (const { link,image,local,gallery,ref } of plan.rows) {
      let asset = resources.find(x => x.id === link.id)
      if (!asset) { asset = resource('image',link.id); resources.push(asset) }
      if (!image) continue
      asset.hash = image.hash
      const add = (rep:Resource['replicas'][number]) => {
        if (!asset!.replicas.some(x => x.path === rep.path && x.scope === rep.scope && x.branch === rep.branch))
          asset!.replicas.push(rep)
      }
      if (local) add({ provider:gallery?'library':'project',scope:'local',path:local,hash:image.hash,available:true })
      if (delivery === 'project' || link.remote) {
        const target = delivery === 'project' ? join(path.posix.dirname(doc),'assets',imageObjectName(image)) : assetPath(doc,ref)
        add({ provider:'github',scope:lib.scope,branch:lib.branch,path:address(lib,target),blob:gitBlob(image.bytes),
          hash:image.hash,available:true })
        link.remote = true
      }
    }
  })
}

/** Metadata inspection of remote Markdown must never resolve against the renderer's current directory. */
export async function inspectRemote(text:string,doc:string,store:GitHubStore,signal:AbortSignal) {
  const seen = new Set<string>(), rows:AssetPlan['rows'] = []
  const verified = new Map<string,Image>()
  let total = 0
  for (const ref of references(text,doc)) {
    cancelled(signal)
    let image:Image | undefined
    if (ref.resolved.kind === 'data') {
      try { image = decodeInlineImage(ref.resolved.decoded) } catch { /* expose as unavailable */ }
    } else if (ref.resolved.kind === 'local-relative') {
      let file:string | undefined
      try { file = assetPath(doc,ref) } catch { /* unsafe path, no IO */ }
      if (file) {
        image = verified.get(file)
        if (!image) {
          const meta = await store.stat(file)
          if (meta) {
            total += meta.size
            if (total > 64 * 1024 * 1024) throw Error('LIMIT_EXCEEDED')
            const bytes = await store.read(file,meta.version)
            try { image = inspect(bytes); verified.set(file,image) } catch { /* invalid image */ }
          }
        }
      }
    }
    const link = linkFor(ref,seen,image)
    link.remote = !!image && link.form === 'relative'
    rows.push({ ref,image,link })
  }
  return { source:text,rows }
}
