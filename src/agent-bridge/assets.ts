import * as path from 'path'
import { rasterizeImageElement } from '../infrastructure/content-block-clipboard'
import { renderedImages,renderedTarget } from '../image-management/image-list-model'
import { resolveImageResource } from '../image-management/content-block-image-resource'
import { inlineImageMarkdown } from '../image-management/image-reference-rewrite'
import { boundedImageReferences } from '../image-management/image-asset-model'
import type { MarkdownImageReference } from '../image-management/image-asset-model'
import { decodeInlineImage, decodedDimensions, imageObjectName, inspect, single, validateImageData } from '../image-management/image-validation'
import type { LocalLibrary } from '../image-management/local-library'
import { pickFolderNative } from '../infrastructure/folder-picker'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import type { convertImageReferences } from '../image-management/image-inline'
import { isNumbered, numberedFormats, type Format, type NativeFormat, type Transfer } from './protocol'
import { shareRenderer } from './inline-share'
import { numberedPlan, type NumberingPorts } from './numbered-export'
import type { TaskPlan, TaskServices } from './tasks'
import { availableFormats, exportPlan } from './export'
import { documentFolder } from './document-files'
import { checkedLocal, identity, readVerified, sha } from './local-target'
import { Refusal } from './document'
import type { RemoteServices } from './remote'

export interface AssetPorts {
  windowImages?:import('./window-image-work').WindowImagePort
  navigationFiles?():import('../modules/navigation-files').NavigationFiles|undefined
  profiles?():import('../image-management/repository-preferences').RepositoryPreferences|undefined
  uploader?():import('../image-management/uploader-access').UploaderAccess|undefined
  project?():import('../image-management/project-access').ProjectAccess|undefined
  protectedDocument?(file:string):boolean
  repositories?():import('../image-management/repository-access').RepositoryAccess|undefined
  policy?():import('../image-management/image-policy-edit').PolicyEditor|undefined
  storage?():import('../image-management/library-overview').StorageReader|undefined
  copies?: NumberingPorts
  installed(format: NativeFormat): boolean
  placement?():typeof import('../image-management/image-placement-candidate').imagePlacementCandidate|undefined
  convert(): typeof convertImageReferences | undefined
  library(): { root: string; index: string; list: LocalLibrary['list']; open():Promise<LocalLibrary> } | undefined
  remote?(): RemoteServices | undefined
}
function references(lease: SourceLease) {
  const refs = boundedImageReferences(lease)
  if (!refs) throw new Refusal('LIMIT_EXCEEDED')
  return refs
}
export function inspectReferences(lease: SourceLease,check?:(file:string)=>void) {
  const seen = new Set<string>()
  return references(lease).map(r => {
    const { kind, fsPath, decoded } = r.resolved
    let status = 'unsupported', bytes: number | undefined
    try {
      if (fsPath) {
        check?.(fsPath)
        const stat = checkedLocal(fsPath, false, path.dirname(lease.key))
        if (stat.size <= BigInt(Number.MAX_SAFE_INTEGER)) bytes = Number(stat.size)
        status = stat.size > single ? 'oversize' : 'present'
      } else if (kind === 'data') status = /^data:image\/(png|gif|jpeg|webp|svg\+xml);base64,/i.test(decoded) ? 'inline' : 'unsupported'
      else if (kind === 'remote') status = 'remote_unchecked'
    } catch (error) { status = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'outside_or_unsafe' }
    const duplicate = seen.has(decoded); seen.add(decoded)
    return { line: r.startLine, syntax: r.syntax, kind, status, duplicate, ...(bytes !== undefined && { bytes }) }
  })
}
export function imageAt(lease: SourceLease, r: MarkdownImageReference) {
  const { fsPath, decoded, kind } = r.resolved
  if (kind === 'data') return decodeInlineImage(decoded)
  if (!fsPath) throw new Refusal('TARGET_UNSAFE')
  return inspect(readVerified(fsPath, single, path.dirname(lease.key)))
}
export async function validateReference(lease: SourceLease, index: number, line: number, signal: AbortSignal,check?:(file:string)=>void) {
  if (signal.aborted) throw new Refusal('CANCELLED')
  const ref = references(lease)[index]
  if (!ref || ref.startLine !== line) throw new Refusal('STALE_PLAN')
  try {
    if (ref.resolved.fsPath) check?.(ref.resolved.fsPath)
    const image = imageAt(lease,ref)
    const size = await decodedDimensions('data:image/' + image.format + ';base64,' + image.bytes.toString('base64'),signal)
    if (signal.aborted) throw new Refusal('CANCELLED')
    if (ref.resolved.fsPath) check?.(ref.resolved.fsPath)
    if (ref.resolved.fsPath && imageAt(lease,ref).hash !== image.hash) throw new Refusal('RESOURCE_CHANGED')
    return { ...size, bytes: image.bytes.length, format: image.format, sha256: image.hash }
  } catch (error) {
    if (signal.aborted) throw new Refusal('CANCELLED')
    throw error instanceof Refusal ? error : new Refusal('TARGET_UNSAFE')
  }
}
const titles = { save:'保存图片副本', embed: '内嵌图片', extract: '提取图片', relative: '改为相对路径', absolute: '改为绝对路径', migrate: '复制并迁移引用' }
function conversion(ports: AssetPorts, lease: SourceLease, refs: MarkdownImageReference[], action: keyof typeof titles,
  scoped:boolean, check?:(file:string)=>void): TaskPlan {
  if (check && !scoped) throw new Refusal('PERMISSION_DENIED')
  const save = action === 'save'
  if (save && !scoped) throw new Refusal('PERMISSION_DENIED')
  const copy = save || action === 'extract' || action === 'migrate'
  const target = scoped && copy ? documentFolder(lease) : undefined
  let folder = target?.folder ?? '', stamp = target?.parent ?? '', total = 0
  // Bind each source once per pass; repeated occurrences keep their own target IDs.
  const sources = new Map<string,{ ref:MarkdownImageReference; hash:string; size:number }>()
  const images = refs.map(r => {
    if (!save && (action === 'extract') !== (r.resolved.kind === 'data')) throw new Refusal('INVALID_REQUEST')
    const key = r.resolved.fsPath ?? r.resolved.decoded
    const prior = sources.get(key)
    if (prior) {
      if ((total += prior.size) > 32 * 1024 * 1024) throw new Refusal('LIMIT_EXCEEDED')
      return prior
    }
    if (r.resolved.fsPath) check?.(r.resolved.fsPath)
    const image = imageAt(lease, r)
    if (copy) check?.(path.join(folder,imageObjectName(image)))
    total += image.bytes.length
    if (total > 32 * 1024 * 1024) throw new Refusal('LIMIT_EXCEEDED')
    const source = {ref:r,hash:image.hash,size:image.bytes.length}
    sources.set(key,source)
    return source
  })
  const copied = new Map<string,string>()
  const verify = () => {
    if (copy && (!folder || identity(folder, true) !== stamp)) throw new Refusal('TARGET_UNSAFE')
    for (const {ref,hash} of sources.values()) {
      if (ref.resolved.fsPath) check?.(ref.resolved.fsPath)
      if (ref.resolved.fsPath && imageAt(lease,ref).hash !== hash) throw new Refusal('RESOURCE_CHANGED')
    }
    for (const [file,hash] of copied) {
      check?.(file)
      if (inspect(readVerified(file,single,folder)).hash !== hash) throw new Refusal('RESOURCE_CHANGED')
    }
  }
  return {
    preview: () => ({ title: titles[action], folder: copy && !scoped, canRun: !copy || !!folder, lines: [
      save ? '仅保存所选图片副本，保留原引用。' : '将更新 ' + refs.length + ' 处编辑器引用，不主动保存。' + (copy ? '按内容哈希命名；同内容复用，不覆盖，不删除来源。撤销正文不会删除副本。' : ''),
      ...(action === 'absolute' ? ['绝对路径会写入正文，可被授予正文权限的客户端读取。'] : []),
      ...(copy ? ['目标：' + (folder || '请选择目录')] : []),
      ...refs.map((r,i) => '第 ' + r.startLine + ' 行 · ' + (r.resolved.fsPath || '内嵌') + ' · ' + images[i].size + ' 字节 · ' + images[i].hash.slice(0,12)),
    ] }),
    async configure(option, index) {
      if (scoped || option !== 'directory' || !copy) return
      folder = index === 1 ? path.dirname(path.normalize(lease.key)) : await pickFolderNative({ initialDirectory: path.dirname(lease.key), description: '选择图片目标目录' }) ?? ''
      stamp = folder ? identity(folder, true) : ''
    },
    async run(ctx) {
      const convert = ports.convert()
      if (!convert) throw new Refusal('CAPABILITY_UNAVAILABLE')
      const current = () => {
        try { ctx.check(); return convert === ports.convert() && (!copy || identity(folder, true) === stamp) } catch { return false }
      }
      // Return the task receipt before a synchronous image reader can trigger decode callbacks.
      await Promise.resolve()
      ctx.check(); verify()
      const result = await convert({ markdown: lease.markdown, file: lease.key, action, targets: refs.map(r => r.referenceId),
        current, directory: folder, progress: ctx.progress, validate: validateImageData,
        ...(scoped && { readImage:(file:string)=>{
          check?.(file)
          const image = inspect(readVerified(file,single,path.dirname(lease.key)))
          const source = sources.get(file)
          if (source && source.hash !== image.hash) throw new Refusal('RESOURCE_CHANGED')
          return image
        } }),
        beforeCopy: async () => { if (ctx.beforeEffect) await ctx.beforeEffect(); ctx.effect(); return current() },
      })
      await result.verifyAssets(); verify(); ctx.check()
      for (const file of result.files) {
        check?.(file)
        const image = inspect(readVerified(file, single, folder))
        if (!images.some(i => i.hash === image.hash)) throw new Refusal('RESOURCE_CHANGED')
        copied.set(file,image.hash)
        ctx.verified({ result: 'FILE_VERIFIED', bytes: image.bytes.length, sha256: image.hash })
      }
      if (save) {
        if (result.changed || !result.files.length || result.markdown !== lease.markdown) throw new Refusal('RESOURCE_CHANGED')
        return
      }
      if (result.changed) await ctx.commit(result.markdown, verify)
      else ctx.verified({ result: 'UNCHANGED' })
    },
  }
}
/** Project tasks accept direct raster images. Reject raw embeds, remote
 * loaders, host path overrides and references that cannot be pinned. */
export function exportResources(lease:SourceLease,check:(file:string)=>void) {
  const refs = references(lease)
  if (refs.length > 128 || /<\s*[a-z!]|(?:typora-root-url|typora-copy-images-to|bibliography|include-before-body|include-after-body|header-includes|resource-path|csl|template|filters)\s*:|(?:https?|file|ftp|javascript):|\\(?:includegraphics|input|href)\b|!\s*\[\[|^\s*(?:\x60{3,}|~{3,})(?:mermaid|flow|sequence)/im.test(lease.markdown) ||
      refs.length !== (lease.markdown.match(/!\[/g) ?? []).length) throw new Refusal('TARGET_UNSAFE')
  let bytes = 0
  const snapshots = refs.map(ref => {
    if (ref.syntax !== 'markdown-inline' || (!ref.resolved.fsPath && ref.resolved.kind !== 'data')) throw new Refusal('TARGET_UNSAFE')
    if (ref.resolved.fsPath) check(ref.resolved.fsPath)
    const image = imageAt(lease,ref)
    if (image.format === 'svg+xml' || (bytes += image.bytes.length) > 32 * 1024 * 1024) throw new Refusal('TARGET_UNSAFE')
    return {ref,hash:image.hash}
  })
  return (output:string) => {
    check(output)
    for (const {ref,hash} of snapshots) if (ref.resolved.fsPath) {
      check(ref.resolved.fsPath)
      if (imageAt(lease,ref).hash !== hash) throw new Refusal('RESOURCE_CHANGED')
    }
  }
}

export function assetServices(ports: AssetPorts): TaskServices {
  const formats = (): Format[] => [...availableFormats(ports.installed), ...numberedFormats.filter(f => ports.copies?.numbering(f))]
  return {
    async renderedImage(lease,index) {
      const refs = references(lease), ref = refs[index], img = renderedTarget(refs,index,renderedImages())
      if (!img || !img.isConnected || !lease.root?.contains(img) || !img.complete || !img.naturalWidth || !img.naturalHeight)
        throw new Refusal('CAPABILITY_UNAVAILABLE')
      const src = img.currentSrc || img.src, baseDir = path.dirname(lease.key)
      const resource = resolveImageResource({ src,dataSrc:null,baseDir })
      if (ref.resolved.fsPath) {
        checkedLocal(ref.resolved.fsPath,false,baseDir)
        if (!resource?.absolutePath || path.relative(resource.absolutePath,ref.resolved.fsPath)) throw new Refusal('TARGET_UNSAFE')
      } else if (ref.resolved.remoteUrl) {
        if (resource?.kind !== 'http' || new URL(src).href !== new URL(ref.resolved.remoteUrl).href) throw new Refusal('TARGET_UNSAFE')
      } else if (resource?.kind !== 'data' || src !== ref.resolved.decoded) throw new Refusal('TARGET_UNSAFE')
      let png:string
      try { png = await rasterizeImageElement(img) } catch { throw new Refusal('ACCESS_UNVERIFIED') }
      if (!img.isConnected || !lease.root.contains(img) || (img.currentSrc || img.src) !== src || renderedTarget(refs,index,renderedImages()) !== img)
        throw new Refusal('RESOURCE_CHANGED')
      return decodeInlineImage(png)
    },
    imageInfo(lease,index) {
      const ref = references(lease)[index]
      if (!ref) throw new Refusal('STALE_PLAN')
      const url = ref.resolved.remoteUrl
      let origin:string|undefined
      if (url) try { const remote = new URL(url); if (/^https?:$/.test(remote.protocol)) origin = remote.origin } catch { /* unavailable */ }
      return { column:ref.startColumn,alt:Array.from(ref.altText).slice(0,240).join(''),...(origin && { origin }) }
    },
    async inlineMarkdown(lease,index,signal) {
      const ref = references(lease)[index]
      if (!ref) throw new Refusal('STALE_PLAN')
      const original = imageAt(lease,ref)
      const uri = 'data:image/'+original.format+';base64,'+original.bytes.toString('base64')
      await decodedDimensions(uri,signal)
      if (signal.aborted || imageAt(lease,ref).hash !== original.hash) throw new Refusal('RESOURCE_CHANGED')
      const bytes = Buffer.from(inlineImageMarkdown(ref.altText,uri),'utf8')
      return { bytes,hash:sha(new Uint8Array(bytes)),format:'text/markdown;charset=utf-8' }
    },
    uploadImage(lease,index) {
      const ref = references(lease)[index]
      if (!ref) throw new Refusal('STALE_PLAN')
      return imageAt(lease,ref)
    },
    navigationFiles:ports.navigationFiles,profiles:ports.profiles,uploader:ports.uploader,project:ports.project,protectedDocument:ports.protectedDocument,
    windowImages:ports.windowImages,inlineShare:()=>shareRenderer(ports),placement:ports.placement, repositories:ports.repositories, policy:ports.policy, storage:ports.storage,
    formats, inspect: inspectReferences, validateImage: validateReference, library:() => ports.library(),
    actions() {
      const result = ports.convert() ? Object.keys(titles) as Transfer[] : []
      const remote = ports.remote?.()
      if (remote?.upload) result.push('upload')
      if (remote?.download) result.push('download')
      return result
    },
    gallery: () => [...(ports.library() ? ['library'] : []), ...(ports.remote?.() ? ['github'] : [])],
    share: () => !!ports.remote?.(),
    plan(args, lease, indices, check) {
      if (isNumbered(args.format)) {
        if (check) throw new Refusal('PERMISSION_DENIED')
        if (!ports.copies) throw new Refusal('CAPABILITY_UNAVAILABLE')
        return numberedPlan(args.format,lease,ports.copies)
      }
      if (args.format) return exportPlan(args.format,lease.key,() => formats().includes(args.format!),check && exportResources(lease,check))
      if (args.scope === 'library') {
        const location = ports.library()
        if (!location) throw new Refusal('CAPABILITY_UNAVAILABLE')
        return {
          preview: () => ({ title: '查询本机图库', lines: [location.root, '只返回类型、大小和收录状态，不返回文件名、目录或图片内容。'], canRun: true }),
          async run(ctx) {
            const check = () => {
              ctx.check()
              if (JSON.stringify(ports.library()) !== JSON.stringify(location)) throw new Refusal('RESOURCE_CHANGED')
            }
            check(); checkedLocal(location.root, true)
            const list = await location.list(ctx.signal)
            check()
            if (list.length > 4096) throw new Refusal('LIMIT_EXCEEDED')
            const items = list.map(r => ({ kind: 'image', bytes: r.bytes, state: r.indexed ? 'indexed' : 'unindexed' }))
            ctx.verified({ result: 'LIST_VERIFIED' }); return { items }
          },
        }
      }
      const all = indices.length ? references(lease) : []
      const refs = indices.map(i => all[i])
      if (refs.some(r => !r)) throw new Refusal('RESOURCE_CHANGED')
      if (args.action && args.action !== 'download' && args.action !== 'upload')
        return conversion(ports,lease,refs,args.action,args.target === 'document-directory',check)
      const remote = ports.remote?.()
      if (!remote) throw new Refusal('CAPABILITY_UNAVAILABLE')
      return remote.plan(args, lease, refs, r => imageAt(lease, r))
    },
  }
}
