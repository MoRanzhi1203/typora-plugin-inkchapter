import type { SourceLease } from '../infrastructure/document-source-transaction'
import * as path from 'path'
import * as fs from 'fs'
import { execFile } from 'child_process'
import { pathToFileURL } from 'url'
import { pairedImageEdit, adjacentImageCaption, editImage, imageAt, readImageLayout } from '../image-management/image-properties'
import { unboundFigures, type FigureLookup, type FirstFigureName } from '../image-management/image-caption'
import { pickImageFileNative } from '../image-management/image-file-picker'
import type { ImageEditSession } from '../document-utilities/image-edit-surface'
import type { SourceSession } from './source-session'

type Conversion = ImageEditSession['conversions'][number]
interface SelectionOptions {
  bindings?: FigureLookup
  firstName?: FirstFigureName
  active(): boolean
  libraryRoot?(): string | undefined
  conversions?(input: { inline: boolean; local: boolean; absolute: boolean; file: string }): Conversion[]
}

/** Editing one live Markdown reference is independent of asset conversion and download engines. */
export function beginImageEdit(source: SourceSession, img: HTMLImageElement, options: SelectionOptions): ImageEditSession {
  const lease = source.lease(), file = lease.key
  if (!path.isAbsolute(file) || !source.isCurrent(lease)) throw Error('请先保存当前文档')
  const ref = imageAt(img, lease.markdown, file)
  const layout = readImageLayout(lease.markdown, ref)
  const lookup = options.bindings ?? unboundFigures
  const figure = lookup(lease.markdown)(ref)
  const name = figure && !figure.blocked ? figure.name : ref.altText
  const caption = figure ? undefined : adjacentImageCaption(lease.markdown, ref)?.before
  const bound = img.closest('.md-image')
  const destination = () => bound?.getAttribute('data-src') || img.getAttribute('src')
  const original = destination()
  const current = () => options.active() && !source.disposed && img.isConnected && destination() === original &&
    lease.generation === source.generation && lease.revision === source.revision &&
    !source.binding().mismatch && source.binding().editorPath === file
  const writable = () => current() && !source.composing && !source.isSourceWriteBlocked()
  const check = () => {
    if (!current() || !source.isCurrent(lease) || imageAt(img,lease.markdown,file).referenceId !== ref.referenceId)
      throw Error('文档或图片已变化，请重新选择')
  }
  const {fsPath, remoteUrl, kind} = ref.resolved
  const inline = kind === 'data'
  const libraryRoot = () => options.libraryRoot?.()
  const conversions = (options.conversions?.({ inline, local: !!fsPath, absolute: kind === 'local-absolute', file }) ?? [])
    .map(({label,run}) => ({ label, run: () => { check(); run() } }))
  const stat = () => {
    if (fsPath) try { const st = fs.statSync(fsPath); if (st.isFile()) return st } catch { /* missing file */ }
  }
  return {
    layout, name, caption, current, writable, conversions,
    fallback: figure && !figure.blocked && figure.mode !== 'none' ? figure.fallback : undefined,
    markdown:lease.markdown.slice(ref.tokenStart,ref.tokenEnd),
    resource: () => {
      const st = stat(), root = libraryRoot()
      const relative = root && fsPath ? path.relative(root,fsPath) : ''
      const library = !!st && !!relative && !relative.startsWith('..') && !path.isAbsolute(relative)
      const raw = ref.resolved.decoded
      const data = inline ? /^data:([^;,]+);base64,/i.exec(raw) : null
      const length = data ? Math.floor((raw.length-data[0].length)*.75)-(raw.endsWith('==')?2:raw.endsWith('=')?1:0) : st?.size
      let location = fsPath || undefined
      if (remoteUrl) try { location = new URL(remoteUrl).origin } catch { /* Never echo a signed URL. */ }
      const format = data?.[1] || (fsPath ? path.extname(fsPath).slice(1).toUpperCase() : '')
      const lines = [name, inline?'Base64 内嵌':remoteUrl?'远端图片':library?'集中图库':fsPath?'本地图片':'未知来源',
        [format,img.naturalWidth ? img.naturalWidth+' × '+img.naturalHeight+' px' : ''].filter(Boolean).join(' · '),
        length != null ? length.toLocaleString()+' 字节' : fsPath?'文件不可用':''].filter(Boolean)
      return {lines,location,local:!!st,library,canPickLibrary:!!root}
    },
    reveal: () => {
      check()
      if (!fsPath || !stat()) throw Error('图片文件不存在')
      execFile('explorer.exe',['/select,',fsPath],{windowsHide:true})
    },
    pick: async library => {
      check()
      const initialDirectory = library ? libraryRoot() : path.dirname(file)
      if (!initialDirectory || !writable()) return null
      const picked = await pickImageFileNative({description:'仅替换当前图片引用',initialDirectory})
      if (!picked || !current()) return null
      const relative = path.relative(path.dirname(file),picked)
      return (path.isAbsolute(relative) ? picked : relative).replace(/\\/g,'/')
    },
    commit: async (patch,active) => {
      if (!active() || !writable()) throw Error('图片不可编辑')
      check()
      const local = patch.src && !/^https?:\/\//i.test(patch.src)
      const first = !figure && caption == null && patch.alt && Object.keys(patch).length === 1
        ? options.firstName?.(lease.markdown,ref,patch.alt) : undefined
      const next = first?.next ?? editImage(lease.markdown,ref,local ? {...patch,src:patch.src!.replace(/\\/g,'/').replace(/[%#?]/g,c=>encodeURIComponent(c))} : patch,lookup)
      if (next === lease.markdown) return
      if (patch.src) {
        const probe = new Image()
        if (/^https?:\/\//i.test(patch.src)) {
          const url = new URL(patch.src)
          if (url.username || url.password) throw Error('请使用不含登录信息的图片链接')
          probe.referrerPolicy = 'no-referrer'; probe.src = url.href
        } else {
          const location = path.resolve(path.dirname(file), patch.src)
          if (!fs.statSync(location,{throwIfNoEntry:false})?.isFile()) throw Error('替换文件不存在')
          probe.src = pathToFileURL(location).href
        }
        try { await probe.decode() } catch { throw Error('替换图片无法读取，已保留原引用') }
        if (!active() || !writable()) throw Error('图片选择已失效')
        check()
      }
      source.commit(next,'image',lease)
    },
  }
}

/** Only a trusted native edit may synchronize an already matching caption and alt text. */
export function bindPairedNames(source: SourceSession) {
  let active = true
  let pending: { lease: SourceLease; permit: () => boolean } | undefined
  const capture = (event: Event) => {
    const composing = event.type === 'compositionstart'
    if (!composing && (source.composing || (event as InputEvent).isComposing)) return
    pending = undefined
    if (!event.isTrusted || source.isSourceWriteBlocked() || !(event.target instanceof Element) ||
        !event.target.closest('#write,#typora-source')) return
    if (!composing && !/^(insertText|deleteContentBackward|deleteContentForward|insertFromPaste)$/.test((event as InputEvent).inputType)) return
    const anchor = window.getSelection()?.anchorNode
    const local = anchor instanceof Element ? anchor : anchor?.parentElement
    if (!local?.closest('.inkchapter-source-caption-figure,.md-image') && (composing || !event.target.closest('#typora-source'))) return
    const permit = source.writeControl.capture()
    if (!permit) return
    try { pending = { lease: source.lease(), permit } } catch { /* No verified document. */ }
  }
  const sync = (event: Event) => {
    if (source.composing || (event as InputEvent).isComposing) return
    const operation = pending
    pending = undefined
    if (!operation || !event.isTrusted) return
    const { lease: before, permit } = operation
    queueMicrotask(() => {
      if (!permit() || !active || source.disposed || source.composing || source.isSourceWriteBlocked()) return
      try {
        const live = source.lease()
        if (live.key !== before.key || live.generation !== before.generation || live.root !== before.root ||
            live.editor !== before.editor || live.renderer !== before.renderer) return
        const next = pairedImageEdit(before.markdown, live.markdown, live.key)
        if (next && next !== live.markdown) source.commitAutomatic(next, 'image', live, permit)
      } catch { /* Uncertain or stale pair: leave native input intact. */ }
    })
  }
  const listeners = { compositionstart: capture, compositionend: sync, beforeinput: capture, input: sync }
  for (const [type, fn] of Object.entries(listeners)) document.addEventListener(type, fn, true)
  return () => {
    active = false; pending = undefined
    for (const [type, fn] of Object.entries(listeners)) document.removeEventListener(type, fn, true)
  }
}
