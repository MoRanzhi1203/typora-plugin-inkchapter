import { editProperties, readProperties } from '../heading-numbering/document-properties'
import type { DocumentProperties, PropertyChanges, PropertyRead } from '../heading-numbering/document-properties'
import type { SourceSession } from './source-session'
import type { SourceLease } from '../infrastructure/document-source-transaction'

/** One metadata projection per renderer. Body-only edits reuse the parsed prefix. */
export class DocumentPropertiesSession {
  private last?: { key:string; generation:number; revision:number; data:PropertyRead }
  private writing?: { lease:SourceLease; next:string }
  constructor(private readonly source:SourceSession) {}
  clear() { this.last = undefined }
  /** Typora can replace an entire metadata block on undo without changing node count.
   * Observe that block and its direct parent only, never the document subtree. */
  observe(changed:()=>void) {
    let frame = 0
    let root:Element | null = null, block:Element | null = null
    const request = () => {
      if (frame) return
      frame = requestAnimationFrame(()=>{
        frame = 0
        bind()
        if (this.source.disposed) return
        try { this.index(this.source.lease()) } catch { return }
        changed()
      })
    }
    const observer = new MutationObserver(records=>{
      if (records.some(record=>record.target!==root) || root?.querySelector(':scope > .md-meta-block') !== block) request()
    })
    const bind = () => {
      const next = document.getElementById('write')
      const node = next?.querySelector(':scope > .md-meta-block') ?? null
      if (next===root && node===block) return
      observer.disconnect()
      root = next; block = node
      if (root) observer.observe(root,{childList:true})
      if (block) observer.observe(block,{childList:true,subtree:true,characterData:true})
    }
    bind()
    this.committed = request
    return { request, dispose:()=>{
      this.committed = undefined
      cancelAnimationFrame(frame)
      observer.disconnect();this.clear()
    } }
  }
  private committed?:()=>void
  current():DocumentProperties {
    const { generation,revision } = this.source
    if (this.source.disposed) return {}
    try {
      if (this.last && this.last.generation === generation && this.last.revision === revision) {
        // Save As need not emit either an edit or file:open. Check identity without reading the body.
        const binding = this.source.binding()
        if (binding.mismatch) return {}
        if (binding.editorPath === this.last.key) return this.last.data.values
      }
      return this.index(this.source.lease()).values
    } catch { return {} }
  }
  index(lease:SourceLease) {
    const { key,generation,revision,markdown } = lease
    const prior = this.last
    const data = readProperties(markdown,prior?.key === key && prior.generation === generation ? prior.data : undefined)
    this.last = { key,generation,revision,data }
    return data
  }
  allows(before:string,after:string) {
    return !!this.writing && this.writing.lease.markdown === before && this.writing.next === after
  }
  capture() {
    const lease = this.source.lease()
    const data = this.index(lease)
    const preview = (patch:PropertyChanges) => {
      if (data.problem) throw Error(data.problem)
      return editProperties(lease.markdown,patch)
    }
    return { data, preview, key:lease.key, verifiedOpening:()=>this.source.verifiedOpening(lease), apply:(patch:PropertyChanges, write?:(next:string)=>void) => {
      if (this.writing || !this.source.isCurrent(lease)) throw Error('文稿已变动，请重新打开文档属性')
      const next = preview(patch)
      if (next === lease.markdown) return
      this.writing = { lease,next }
      try {
        if (write) write(next)
        else this.source.commit(next,'properties',lease)
      }
      finally { this.writing = undefined; this.clear() }
      if (!write) this.source.refreshAfterAgent(!!patch.typography && Object.keys(patch).length===1)
      this.committed?.()
    } }
  }
}
