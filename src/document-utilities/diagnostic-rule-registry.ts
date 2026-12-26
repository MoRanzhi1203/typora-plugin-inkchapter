import type { DocumentDiagnostic } from './diagnostics-types'

export interface RuleInput {
  readonly documentKey: string | null
  readonly sourceRevision: number
  readonly markdown: string
}
export type DiagnosticRule = (input: RuleInput) => readonly DocumentDiagnostic[]

/** Synchronous, snapshot-bound producers. No editor or write port crosses this boundary. */
export class DiagnosticRuleRegistry {
  private readonly rules = new Map<string, DiagnosticRule>()
  register(id: string, rule: DiagnosticRule) {
    if (!id.trim() || this.rules.has(id)) throw Error('重复或无效的检测规则：' + id)
    this.rules.set(id, rule)
    return () => { if (this.rules.get(id) === rule) this.rules.delete(id) }
  }
  evaluate(input: RuleInput) {
    const result: DocumentDiagnostic[] = []
    const frame = Object.freeze({ ...input })
    for (const [id, rule] of this.rules) {
      for (const item of rule(frame)) {
        if (item.documentKey !== (frame.documentKey ?? '')) throw Error('检测结果不属于当前文档：' + id)
        result.push(item)
      }
    }
    return result
  }
  get size(): number { return this.rules.size }
  clear() { this.rules.clear() }
}
