import { applySourcePatches } from '../infrastructure/document-source-transaction'
import { parseCaptionLine } from '../heading-numbering/object-number-persistence'
import { parseMarkdownImageReferences, type MarkdownImageReference } from './image-asset-model'
import { referenceTitle } from './image-reference-rewrite'

interface Change {
  alt?: string
  src?: string
  width?: string
  align?: string
  border?: boolean
}

/** Only edit a plain, numbered caption attached to a standalone image. */
export function adjacentImageCaption(source: string, ref: MarkdownImageReference) {
  const line = source.lastIndexOf('\n', ref.tokenStart - 1) + 1
  if (line && source.slice(source.lastIndexOf('\n',line-2)+1,line).trim()) return
  if (source.slice(source.lastIndexOf('\n', ref.tokenStart - 1) + 1, ref.tokenStart).trim()) return
  const match = /^[ \t]*\r?\n[ \t]*\r?\n((?:图|Figure)[ \t]*[A-Z0-9]+(?:[.-]\d+)*)([ \t]*)([^\r\n]*)(?=\r?\n(?:[ \t]*\r?\n|$)|$)/i.exec(source.slice(ref.tokenEnd))
  if (!match || (!match[2] && match[3]) || /[<>`]|!\[|\]\(|\]\[/.test(match[3]) ||
    !parseCaptionLine('figure', match[1] + match[2] + match[3])) return
  return { start: ref.tokenEnd + match[0].length - match[3].length, before: match[3], label: match[1]+match[2] }
}

export function imageAt(img: HTMLImageElement, source: string, file: string) {
  const refs = parseMarkdownImageReferences(source, file)
  const images = Array.from(document.querySelectorAll('#write .md-image img,#write .md-htmlblock img'))
  const ref = refs[images.indexOf(img)]
  const src = img.closest('.md-image')?.getAttribute('data-src') || img.getAttribute('src')
  if (!src || !ref || refs.length !== images.length || (src !== ref.resolved.decoded && src !== ref.rawDestination))
    throw Error('无法唯一确认图片，请重新选择')
  return ref
}

const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
function attribute(tag: string, name: string, value: string | null) {
  const attrs = Array.from(tag.matchAll(/\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))
    .filter(m => m[1].toLowerCase() === name)
  if (attrs.length > 1) throw Error('图片有重复属性，请先检查源码')
  const old = attrs[0]
  const replacement = value == null ? '' : ` ${name}="${escape(value)}"`
  return old ? tag.slice(0, old.index) + replacement + tag.slice(old.index! + old[0].length)
    : tag.replace(/(\s*\/?>)$/, end => replacement + end)
}

export function editImage(source: string, ref: MarkdownImageReference, patch: Change) {
  const before = source.slice(ref.tokenStart, ref.tokenEnd)
  const patches = []
  if (!Object.keys(patch).length) return source
  if (patch.alt !== undefined) {
    const caption = adjacentImageCaption(source, ref)
    if (caption) {
      const name = patch.alt.trim()
      if (/[<>`]|!\[|\]\(|\]\[/.test(name)) throw Error('请使用纯文本图片名称')
      const gap = caption.label.slice(caption.label.trimEnd().length)
      patches.push({ start: caption.start-gap.length, before: gap+caption.before, after: name ? (gap || ' ')+name : '' })
      patch = {...patch, alt:name}
    }
  }
  if (patch.src != null && (!patch.src || /[\r\n<>"]/.test(patch.src) ||
    (/^[a-z][\w+.-]*:/i.test(patch.src) && !/^(?:https?:\/\/|[a-z]:[\\/])/i.test(patch.src)))) throw Error('请指定图片路径或 HTTP(S) 链接')
  if (patch.alt != null && /[\r\n]/.test(patch.alt)) throw Error('替代文字不能换行')
  if (patch.width && !/^(?:[1-9]\d?|100)%$|^[1-9]\d{0,3}px$/.test(patch.width)) throw Error('请输入 1–100% 或 1–9999px')
  if (patch.align && !['left','center','right'].includes(patch.align)) throw Error('对齐方式无效')
  const layout = patch.width !== undefined || patch.align !== undefined || patch.border !== undefined
  let after = before
  if (ref.syntax !== 'html-img' && !layout && !patch.src) {
    if (!/^!\[(?:\\.|[^\[\]\\])*\]/.test(before)) throw Error('请在源码中编辑复杂替代文字')
    after = before.replace(/^!\[(?:\\.|[^\[\]\\])*\]/, () => `![${patch.alt!.replace(/[[\]\\]/g, '\\$&')}]`)
    if (ref.syntax === 'markdown-reference') {
      const implicit = /^!\[((?:\\.|[^\[\]\\])*)\](?:\[\])?$/.exec(before)
      if (implicit) after = (before.endsWith('][]') ? after.slice(0,-2) : after) + `[${implicit[1]}]`
    }
  } else {
    if (ref.syntax !== 'html-img') {
      const indirect = ref.syntax === 'markdown-reference'
      const title = indirect ? referenceTitle(source, ref) : ''
      if (title == null || (!indirect && !before.endsWith(ref.rawDestination + ')')))
        throw Error('请先将复杂标题图片转为直接引用')
      if (!before.startsWith('![') || /[\r\n]/.test(before)) throw Error('无法识别原始图片标记')
      after = `<img src="${escape(ref.rawDestination)}" alt="${escape(ref.altText)}"${title ? ` title="${escape(title.slice(1,-1))}"` : ''}>`
    }
    if (patch.alt !== undefined) after = attribute(after, 'alt', patch.alt)
    if (patch.src !== undefined) after = attribute(after, 'src', patch.src)
    if (layout) {
      const style = Array.from(after.matchAll(/\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g))
        .find(m => m[1].toLowerCase() === 'style')
      const raw = style?.[2] ?? style?.[3] ?? style?.[4] ?? ''
      if (/[()&]|\/\*/.test(raw)) throw Error('现有图片样式复杂，请在源码中调整')
      const rules = new Map<string, string>()
      if (patch.width !== undefined) {
        after = attribute(after, 'width', null)
        if (/\sheight\s*=/i.test(after)) throw Error('请先移除固定高度，以保持宽高比例')
        rules.set('width', patch.width)
        rules.set('height', patch.width ? 'auto' : '')
      }
      if (patch.align !== undefined) {
        rules.set('display', patch.align ? 'block' : '')
        rules.set('margin-left', !patch.align ? '' : patch.align === 'left' ? '0' : 'auto')
        rules.set('margin-right', !patch.align ? '' : patch.align === 'right' ? '0' : 'auto')
      }
      if (patch.border !== undefined) rules.set('border', patch.border ? '1px solid #888' : '')
      const parts = raw.split(';').filter(x => x.trim() && !rules.has(x.split(':')[0].trim().toLowerCase()))
      for (const [key, value] of rules) if (value) parts.push(`${key}:${value}`)
      after = attribute(after, 'style', parts.length ? parts.join(';') + ';' : null)
    }
  }
  return applySourcePatches(source, [{ start: ref.tokenStart, before, after }, ...patches])
}

/** The grip and drag preview live outside #write. A pointer gesture holds the
 * original lease until release, and never mutates the editor DOM. */
export function bindImageGrip(begin: (img: HTMLImageElement) => (width: string) => void,
  locked: () => boolean, failed: (error: Error) => void) {
  const grip = document.createElement('button')
  grip.type = 'button'
  grip.className = 'inkchapter-image-grip'
  grip.title = '拖动角点等比缩放'
  grip.hidden = true
  const ghost = document.createElement('div')
  ghost.className = 'inkchapter-image-ghost'
  ghost.hidden = true
  document.body.append(grip, ghost)
  let image: HTMLImageElement | undefined
  let dragging = false
  const clear = () => {
    dragging = false
    image = undefined
    ghost.hidden = grip.hidden = true
    grip.onpointermove = grip.onpointerup = null
  }
  // A plain click selects the preview. Alt-click, links and source mode stay native.
  function select(e: PointerEvent) {
    if (dragging || e.target === grip) return
    const target = e.target
    if (e.button!==0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !(target instanceof HTMLImageElement) || target.closest('a,.md-expand') || !target.matches('#write .md-image img') ||
        !target.naturalWidth || locked() || document.querySelector('dialog[open]')) return clear()
    const rect = target.getBoundingClientRect()
    if (rect.width < 16 || rect.height < 16) return clear()
    e.preventDefault()
    image = target
    const right = target.style.marginLeft === 'auto' && target.style.marginRight !== 'auto'
    grip.style.left = `${(right ? rect.left : rect.right) - 7}px`
    grip.style.top = `${rect.bottom - 7}px`
    grip.style.cursor = right ? 'nesw-resize' : 'nwse-resize'
    grip.hidden = false
  }
  grip.onpointerdown = e => {
    const img = image
    if (!img?.isConnected || locked() || !e.isPrimary || e.button !== 0 || dragging) return
    e.preventDefault()
    const bounds = img.getBoundingClientRect()
    const parent = img.closest('p') ?? img.closest('#write')
    if (!parent || !parent.clientWidth) return
    const right = img.style.marginLeft === 'auto' && img.style.marginRight !== 'auto'
    const left = img.style.marginRight === 'auto' && img.style.marginLeft !== 'auto'
    const max = parent.clientWidth
    let commit: (width: string) => void
    try { commit = begin(img) } catch (err) { failed(err as Error); clear(); return }
    grip.setPointerCapture(e.pointerId)
    dragging = true
    let width = ''
    grip.onpointermove = move => {
      if (move.pointerId !== e.pointerId || !dragging) return
      const delta = move.clientX - e.clientX
      if (Math.abs(delta) < 2) { ghost.hidden = true; width = ''; return }
      const pixels = Math.round(Math.max(1, Math.min(max, bounds.width + delta * (right ? -1 : left ? 1 : 2))))
      width = img.style.width.endsWith('%') ? Math.max(1, Math.round(pixels * 100 / max)) + '%' : pixels + 'px'
      ghost.style.left = `${bounds.left + (bounds.width - pixels) * (right ? 1 : left ? 0 : .5)}px`
      ghost.style.top = `${bounds.top}px`
      ghost.style.width = pixels + 'px'
      ghost.style.height = `${pixels * bounds.height / bounds.width}px`
      ghost.textContent = width
      ghost.hidden = false
    }
    grip.onpointerup = up => {
      if (up.pointerId !== e.pointerId || !dragging) return
      clear()
      if (width && img.isConnected && !locked()) {
        try { commit(width) } catch (err) { failed(err as Error) }
      }
    }
  }
  grip.onpointercancel = grip.onlostpointercapture = clear
  const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') clear() }
  const previewClick = (e:MouseEvent) => {
    if (!image || e.target!==image || e.button!==0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !e.detail) return
    e.preventDefault()
    e.stopPropagation()
  }
  document.addEventListener('pointerdown', select, true)
  document.addEventListener('mousedown', previewClick, true)
  document.addEventListener('click', previewClick, true)
  document.addEventListener('scroll', clear, true)
  window.addEventListener('blur', clear)
  window.addEventListener('resize', clear)
  window.addEventListener('keydown', escape, true)
  return () => {
    document.removeEventListener('pointerdown', select, true)
    document.removeEventListener('mousedown', previewClick, true)
    document.removeEventListener('click', previewClick, true)
    document.removeEventListener('scroll', clear, true)
    window.removeEventListener('blur', clear)
    window.removeEventListener('resize', clear)
    window.removeEventListener('keydown', escape, true)
    clear()
    grip.remove()
    ghost.remove()
  }
}

export function imageProperties(img: HTMLImageElement, ref: MarkdownImageReference, commit: (patch: Change, current: () => boolean) => Promise<void>, caption?: ReturnType<typeof adjacentImageCaption>, bytes?: number) {
  const dialog = document.createElement('dialog')
  dialog.className = 'inkchapter-layout-dialog'
  dialog.innerHTML = `<form><h3>图片属性</h3>
    <label>显示宽度<input name="width" placeholder="自适应 / 600px / 70%"></label>
    <footer>${['25%', '50%', '75%', '100%', '自适应'].map(v => `<button type="button">${v}</button>`).join('')}</footer>
    <label>等比缩放<input type="range" min="1" max="100" name="scale"></label>
    <label>对齐<select name="align"><option value="">默认</option><option value="left">左</option><option value="center">居中</option><option value="right">右</option></select></label>
    <label>边框<input name="border" type="checkbox"></label>
    <label>图片名称<input name="alt"></label>
    <div class="image-name-preview"></div><div class="image-name-actions"></div>
    <details><summary>资源信息</summary><div style="overflow-wrap:anywhere"></div></details>
    <label>替换图片<input name="src" placeholder="新路径或 URL"></label>
    <output></output><footer><button type="reset">恢复默认排版</button><button type="button">取消</button><button type="submit">应用</button></footer></form>`
  const form = dialog.querySelector('form')!
  const field = (key: string) => form.elements.namedItem(key) as HTMLInputElement
  const patch: Change = {}
  const preview = document.createElement('img')
  preview.src = img.currentSrc || img.src
  preview.draggable = false
  preview.title = '左右拖动，等比缩放'
  preview.style.cssText = 'display:block;max-width:100%;max-height:140px;object-fit:contain;margin:auto;cursor:ew-resize;touch-action:none'
  const frame = document.createElement('div')
  frame.append(preview)
  form.querySelector('h3')!.after(frame)
  const name = field('alt')
  name.value = ref.altText
  const details = form.querySelector('details div')!
  const raw = ref.rawDestination
  const data = /^data:([^;,]+);base64,/i.exec(raw)
  const length = data ? Math.floor((raw.length-data[0].length)*.75)-(raw.endsWith('==')?2:raw.endsWith('=')?1:0) : bytes
  const info = data ? `内嵌 · ${data[1]}` : /^https?:/i.test(raw) ? '远程图片' : '本地图片'
  details.textContent = [info, `${img.naturalWidth} × ${img.naturalHeight} px`,
    img.naturalHeight ? (img.naturalWidth/img.naturalHeight).toFixed(2)+':1' : '',
    length == null ? '' : `${length} 字节`, data ? '' : raw].filter(Boolean).join(' · ')
  const actions = form.querySelector('.image-name-actions')!
  const projected = img.closest('p')?.nextElementSibling?.getAttribute('data-inkchapter-caption-label')
  const label = caption?.label.trim() || projected?.match(/^(?:图|Figure)\s*[\dA-Z.-]+/i)?.[0]
  const showName = () => {
    form.querySelector('.image-name-preview')!.textContent = label ? `${label} ${name.value.trim()}` : ''
  }
  const choice = (text:string, value:string) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = text
    button.onclick = () => { name.value = patch.alt = value; showName() }
    actions.append(button)
  }
  if (caption && caption.before.trim() !== ref.altText.trim()) {
    actions.textContent = `名称不一致。已有题注：${caption.before || '（空）'}。`
    choice('使用引用名称', ref.altText)
    choice('使用已有题注', caption.before)
  }
  choice('清除图片名称', '')
  showName()
  const attrWidth = img.getAttribute('width') ?? ''
  field('width').value = img.style.width || (/^\d+$/.test(attrWidth) ? `${attrWidth}px` : attrWidth)
  field('border').checked = !!img.style.border
  if (img.style.marginLeft || img.style.marginRight) field('align').value = img.style.marginLeft === 'auto'
    ? img.style.marginRight === 'auto' ? 'center' : 'right' : 'left'
  function paint() {
    const align = field('align').value
    preview.style.marginLeft = align === 'left' ? '0' : 'auto'
    preview.style.marginRight = align === 'right' ? '0' : 'auto'
    preview.style.border = field('border').checked ? '1px solid #888' : ''
    preview.style.width = field('width').value.trim() || 'auto'
    if (field('width').value.endsWith('%')) field('scale').value = field('width').value.slice(0, -1)
  }
  paint()
  function width(value: string) {
    field('width').value = patch.width = value
    paint()
  }
  preview.onpointerdown = e => {
    if (!e.isPrimary || e.button !== 0 || !frame.clientWidth) return
    const start = preview.offsetWidth
    const direction = field('align').value === 'right' ? -1 : 1
    preview.setPointerCapture(e.pointerId)
    preview.onpointermove = move => {
      if (move.pointerId !== e.pointerId) return
      const pct = 100 * (start + direction * (move.clientX - e.clientX)) / frame.clientWidth
      width(Math.max(1, Math.min(100, Math.round(pct))) + '%')
    }
    preview.onlostpointercapture = () => { preview.onpointermove = null }
  }
  form.querySelectorAll('footer:first-of-type button').forEach(btn => {
    btn.addEventListener('click', () => width(btn.textContent!.includes('%') ? btn.textContent! : ''))
  })
  field('width').oninput = () => { patch.width = field('width').value.trim(); paint() }
  field('scale').oninput = () => width(field('scale').value + '%')
  field('border').onchange = () => { patch.border = field('border').checked; paint() }
  field('align').onchange = () => { patch.align = field('align').value; paint() }
  field('alt').oninput = () => { patch.alt = field('alt').value; showName() }
  form.onreset = e => {
    e.preventDefault()
    width('')
    field('border').checked = patch.border = false
    field('align').value = patch.align = ''
    paint()
  }
  form.querySelector<HTMLButtonElement>('footer:last-of-type button[type=button]')!.onclick = () => dialog.close()
  form.onsubmit = async e => {
    e.preventDefault()
    const button = form.querySelector<HTMLButtonElement>('button[type=submit]')!
    if (button.disabled) return
    button.disabled = true
    try {
      const src = field('src').value.trim()
      await commit(src ? { ...patch, src } : { ...patch }, () => dialog.isConnected && dialog.open)
      dialog.close()
    } catch (err) { form.querySelector('output')!.textContent = (err as Error).message }
    finally { button.disabled = false }
  }
  dialog.onclose = () => dialog.remove()
  document.body.append(dialog)
  dialog.showModal()
  return () => dialog.remove()
}

/** Only a single native edit of an already consistent pair can determine direction. */
export function pairedImageEdit(before:string, after:string, file:string) {
  if (before===after || !before.includes('图') && !before.includes('Figure')) return
  let at=0
  while (at<before.length && before[at]===after[at]) at++
  const previous=parseMarkdownImageReferences(before,file)
  const current=parseMarkdownImageReferences(after,file)
  if (previous.length!==current.length) return
  for (const [i,ref] of previous.entries()) {
    if (ref.tokenStart>at) return
    const old=adjacentImageCaption(before,ref)
    if (!old || at>old.start+old.before.length || old.before!==ref.altText) continue
    const next=current[i]
    const cap=adjacentImageCaption(after,next)
    if (!cap || next.tokenStart!==ref.tokenStart || next.rawDestination!==ref.rawDestination || next.syntax!==ref.syntax ||
        cap.label.trim()!==old.label.trim()) return
    if (cap.before===next.altText) return
    if (old.before===cap.before && next.altText!==ref.altText) {
      const expected=editImage(before,ref,{alt:next.altText})
      if (before.slice(ref.tokenEnd)===after.slice(next.tokenEnd) && expected.startsWith(after.slice(0,next.tokenEnd))) return expected
    } else if (next.altText===ref.altText && before.slice(0,old.start)===after.slice(0,cap.start) &&
        before.slice(old.start+old.before.length)===after.slice(cap.start+cap.before.length)) {
      return editImage(after,next,{alt:cap.before})
    }
    return
  }
}
