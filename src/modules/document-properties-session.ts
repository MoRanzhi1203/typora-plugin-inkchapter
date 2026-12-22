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
  current():DocumentProperties {
    const { generation,revision } = this.source
    if (this.last && this.last.generation === generation && this.last.revision === revision) return this.last.data.values
    try { return this.index(this.source.lease()).values } catch { return {} }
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
    return { data, preview, apply:(patch:PropertyChanges) => {
      if (this.writing || !this.source.isCurrent(lease)) throw Error('文稿已变动，请重新打开文档属性')
      const next = preview(patch)
      if (next === lease.markdown) return
      this.writing = { lease,next }
      try { this.source.commit(next,'properties',lease) }
      finally { this.writing = undefined; this.clear() }
      this.source.refreshAfterAgent()
    } }
  }
}
