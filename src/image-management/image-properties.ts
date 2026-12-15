import { applySourcePatches } from '../infrastructure/document-source-transaction'
import { parseCaptionLine } from '../heading-numbering/object-number-persistence'
import { parseMarkdownImageReferences, type MarkdownImageReference } from './image-asset-model'
import { referenceTitle } from './image-reference-rewrite'

interface Change {
  caption?: string
  alt?: string
  src?: string
  width?: string
  align?: string
  border?: boolean
}

/** Only edit a plain, numbered caption attached to a standalone image. */
export function adjacentImageCaption(source: string, ref: MarkdownImageReference) {
  if (source.slice(source.lastIndexOf('\n', ref.tokenStart - 1) + 1, ref.tokenStart).trim()) return
  const match = /^[ \t]*\r?\n(?:[ \t]*\r?\n)?((?:图|Figure)[ \t]*[A-Z0-9]+(?:[.-]\d+)*[ \t]+)([^\r\n]+)(?=\r?\n(?:[ \t]*\r?\n|$)|$)/i.exec(source.slice(ref.tokenEnd))
  if (!match || /[<>`*_\\[\]]/.test(match[2]) || !parseCaptionLine('figure', match[1] + match[2])) return
  return { start: ref.tokenEnd + match[0].length - match[2].length, before: match[2], label: match[1] }
}

export function imageAt(img: HTMLImageElement, source: string, file: string) {
  const refs = parseMarkdownImageReferences(source, file)
  const images = Array.from(document.querySelectorAll('#write .md-image img'))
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
  if (patch.caption !== undefined) {
    const caption = adjacentImageCaption(source, ref)
    if (!caption || !patch.caption.trim() || /[\r\n<>]/.test(patch.caption)) throw Error('请检查图名及其位置')
    patches.push({ start: caption.start, before: caption.before, after: patch.caption.trim() })
  }
  if (!Object.keys(patch).some(key => key !== 'caption')) return applySourcePatches(source, patches)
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
    if (ref.syntax === 'markdown-reference' && (before === `![${ref.altText}]` || before === `![${ref.altText}][]`))
      after = (before.endsWith('][]') ? after.slice(0,-2) : after) + `[${ref.altText}]`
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
  function hover(e: PointerEvent) {
    if (dragging || e.target === grip) return
    const target = e.target
    if (!(target instanceof HTMLImageElement) || !target.matches('#write .md-image img') ||
        !target.naturalWidth || locked() || document.querySelector('dialog[open]')) return clear()
    const rect = target.getBoundingClientRect()
    if (rect.width < 16 || rect.height < 16) return clear()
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
  document.addEventListener('pointerover', hover, true)
  document.addEventListener('scroll', clear, true)
  window.addEventListener('blur', clear)
  window.addEventListener('resize', clear)
  window.addEventListener('keydown', escape, true)
  return () => {
    document.removeEventListener('pointerover', hover, true)
    document.removeEventListener('scroll', clear, true)
    window.removeEventListener('blur', clear)
    window.removeEventListener('resize', clear)
    window.removeEventListener('keydown', escape, true)
    clear()
    grip.remove()
    ghost.remove()
  }
}

export function imageProperties(img: HTMLImageElement, ref: MarkdownImageReference, commit: (patch: Change, current: () => boolean) => Promise<void>, caption?: string) {
  const dialog = document.createElement('dialog')
  dialog.className = 'inkchapter-layout-dialog'
  dialog.innerHTML = `<form><h3>图片属性</h3>
    <label>显示宽度<input name="width" placeholder="自适应 / 600px / 70%"></label>
    <footer>${['25%', '50%', '75%', '100%', '自适应'].map(v => `<button type="button">${v}</button>`).join('')}</footer>
    <label>等比缩放<input type="range" min="1" max="100" name="scale"></label>
    <label>对齐<select name="align"><option value="">默认</option><option value="left">左</option><option value="center">居中</option><option value="right">右</option></select></label>
    <label>边框<input name="border" type="checkbox"></label>
    <label>替代文字<input name="alt"></label>
    <label>图名<input name="caption"></label>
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
  if (caption === undefined) field('caption').parentElement!.remove()
  else {
    field('caption').value = caption
    field('caption').oninput = () => { patch.caption = field('caption').value }
  }
  field('alt').value = ref.altText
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
  field('alt').oninput = () => { patch.alt = field('alt').value }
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
