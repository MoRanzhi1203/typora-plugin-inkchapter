import { createHash,randomBytes } from 'crypto'
import { CapabilityError } from '../core/capability-registry'
import { resolveParagraphIndentEligibility } from './paragraph-indent-eligibility'
import { getParagraphIndentMode,rehydrateParagraphIndentState,resolveCurrentBlockFromSelection,
  isAfterDisplayMath,resolveEffectiveParagraphIndent } from './paragraph-indent-manager'
import { collectContentParagraphs,createParagraphAnchor,loadParagraphLayout,paragraphLayoutRevision,
  resolveParagraphAnchor,saveParagraphLayout,type ParagraphIndentMode as Mode,type ParagraphIndentOverrideRecord as Row } from './paragraph-layout-store'
import type { ParagraphLayoutSettings } from './heading-types'

interface Frame {
  key:string; path:string; root:HTMLElement; settings:ParagraphLayoutSettings
  // A full editor also owns live canonical bindings. Synchronize them only after disk verification.
  validate?(element:HTMLElement,rows:Row[],previous?:Row):void
  publish?(element:HTMLElement,rows:Row[],previous?:Row,next?:Row):void
}
const stale = ():never => { throw new CapabilityError('STALE_PLAN') }
const unavailable = ():never => { throw new CapabilityError('CAPABILITY_UNAVAILABLE') }
const failed = ():never => { throw new CapabilityError('READBACK_FAILED') }
const normalize = (s:string) => s.replaceAll('\\','/').toLowerCase()
const eligible = (p:HTMLElement) => resolveParagraphIndentEligibility(p).eligible
const project = (el:HTMLElement,mode:Mode,settings:ParagraphLayoutSettings) => {
  rehydrateParagraphIndentState(el,mode,settings,{ source:'rehydrate',semanticWriterId:'paragraph-command',visualWriterId:'paragraph-command' })
  const effective = resolveEffectiveParagraphIndent(mode,settings.defaultIndent,{
    isFormulaContinuation:settings.flushAfterDisplayMath && isAfterDisplayMath(el),
  })
  if (getParagraphIndentMode(el) !== mode || !el.classList.contains('inkchapter-paragraph-effective-' + effective)) failed()
}
function read(key:string,revision:string) {
  if (revision.endsWith(':absent')) return []
  const rows = loadParagraphLayout(key)?.paragraphOverrides
  if (!rows || new Set(rows.map(r => r.id)).size !== rows.length || rows.some(r => !r.id || !['force-indent','force-flush'].includes(r.mode) ||
    !Number.isInteger(r.anchor?.lastKnownOrdinal)) || paragraphLayoutRevision(key) !== revision) return unavailable()
  return rows
}

/** One explicit command service for the menu and remote callers. The position is scoped to a live DOM frame. */
export class ParagraphControl {
  private ids = new WeakMap<HTMLElement,string>()
  private identity(el:HTMLElement) {
    let id = this.ids.get(el)
    if (!id) this.ids.set(el,id = randomBytes(12).toString('hex'))
    return id
  }
  constructor(private frame:()=>Frame | undefined) {}
  preferences() { return this }
  lock<T>(work:()=>Promise<T>) { return navigator.locks.request('inkchapter.paragraph.indent',work) }
  private sample(file:string,generation:number) {
    const ctx = this.frame()
    if (!ctx || normalize(ctx.path) !== normalize(file) || !ctx.root.isConnected || ctx.root.ownerDocument.getElementById('write') !== ctx.root ||
        ctx.root.ownerDocument.body.classList.contains('typora-sourceview-on')) return unavailable()
    const revision = paragraphLayoutRevision(ctx.key)
    if (!revision) return unavailable()
    const all = collectContentParagraphs(ctx.root)
    const hash = createHash('sha256').update(JSON.stringify([this.identity(ctx.root),ctx.key,revision,generation,ctx.settings]))
    for (const p of all) hash.update(JSON.stringify([this.identity(p),p.textContent,getParagraphIndentMode(p)]))
    return { ctx,revision,all,configVersion:hash.digest('hex').slice(0,32) }
  }
  inspect(file:string,generation:number,offset=0,version?:string) {
    const { all,configVersion } = this.sample(file,generation)
    if ((offset || version) && version !== configVersion) return stale()
    if (offset > all.length) throw new CapabilityError('INVALID_REQUEST')
    const end = Math.min(offset+32,all.length)
    const items = all.slice(offset,end).flatMap((el,i) => eligible(el) ? [{ index:offset+i,mode:getParagraphIndentMode(el),
      preview:Array.from(el.textContent ?? '').slice(0,100).join('') }] : [])
    return { items,configVersion,nextOffset:end < all.length ? end : null }
  }
  restore() {
    const ctx = this.frame()
    if (!ctx || !ctx.root.isConnected || ctx.root.id !== 'write') return
    const revision = paragraphLayoutRevision(ctx.key)
    if (!revision || revision.endsWith(':absent')) return
    const rows = read(ctx.key,revision), all = collectContentParagraphs(ctx.root)
    const owners = new Map<HTMLElement,Row | null>()
    for (const row of rows) {
      const index = resolveParagraphAnchor(row.anchor,all)?.index
      if (index === undefined || !exact(row,index,all) || !eligible(all[index])) continue
      const el = all[index]
      owners.set(el,owners.has(el) ? null : row)
    }
    for (const [el,row] of owners) if (row) project(el,row.mode,ctx.settings)
  }
  current(mode:Mode) {
    const frame = this.frame()
    if (!frame) return false
    const el = resolveCurrentBlockFromSelection(frame.root)
    if (!el || !eligible(el)) return false
    const { configVersion,all } = this.sample(frame.path,0)
    this.commit(frame.path,0,{ method:mode,index:all.indexOf(el),configVersion },false,() => {})
    return true
  }
  commit(file:string,generation:number,cmd:{ index?:number;method?:string;configVersion?:string },_shared:boolean,guard:()=>void) {
    const { ctx,revision,all,configVersion } = this.sample(file,generation)
    if (configVersion !== cmd.configVersion) return stale()
    const index = cmd.index!, el = all[index], mode = cmd.method
    if (!el || !eligible(el) || (mode !== 'force-indent' && mode !== 'force-flush' && mode !== 'auto')) throw new CapabilityError('INVALID_REQUEST')
    const rows = read(ctx.key,revision)
    const matches = rows.filter(r => resolveParagraphAnchor(r.anchor,all)?.index === index)
    const previous = matches[0]
    if (matches.length > 1 || previous && !exact(previous,index,all) || (previous?.mode ?? 'auto') !== getParagraphIndentMode(el)) return stale()
    ctx.validate?.(el,rows,previous)
    const before = getParagraphIndentMode(el)
    guard()
    if (this.sample(file,generation).configVersion !== configVersion || !eligible(el)) return stale()
    if (before === mode) return { status:'UNCHANGED',configVersion,index,mode,before }
    const next:Row | undefined = mode === 'auto' ? undefined : { id:previous?.id ?? 'indent-ui-' + randomBytes(16).toString('hex'),
      mode,anchor:createParagraphAnchor(index,all),temporary:!el.textContent?.trim() }
    const result = rows.filter(r => r !== previous)
    if (next) result.push(next)
    if (!saveParagraphLayout(ctx.key,ctx.path,result,revision)) return stale()
    try {
      const saved = loadParagraphLayout(ctx.key)
      if (!saved || JSON.stringify(saved.paragraphOverrides) !== JSON.stringify(result)) return failed()
      guard()
      const fresh = this.sample(file,generation)
      if (fresh.ctx.key !== ctx.key || fresh.all[index] !== el || !eligible(el)) return failed()
      ctx.publish?.(el,result,previous,next)
      project(el,mode,ctx.settings)
      const after = this.sample(file,generation)
      if (after.all[index] !== el || after.revision !== fresh.revision || after.revision === revision) return failed()
      return { status:'INDENT_VERIFIED',configVersion:after.configVersion,index,mode,before }
    } catch { return failed() }
  }
}

function exact(row:Row,index:number,all:HTMLElement[]) {
  const { anchor } = row, now = createParagraphAnchor(index,all)
  return anchor.textHash ? anchor.textHash === now.textHash && (anchor.occurrence ?? 1) === now.occurrence :
    !now.textHash && anchor.lastKnownOrdinal === index && anchor.beforeHash === now.beforeHash && anchor.afterHash === now.afterHash
}
