import type { DocumentDiagnostic, DocumentDiagnosticsSnapshot } from '../document-utilities/diagnostics-types'
import type { DiagnosticRule } from '../document-utilities/diagnostic-rule-registry'

export interface RepairActions {
  plan?: typeof import('../document-utilities/agent-fix-plan').planAgentFixes
  available(item: DocumentDiagnostic, batch?: boolean): boolean
  one(id: string): void
  all(): void
  cancel(): void
}

/** Public read-only snapshot and optional panel integration. No edit port here. */
export interface DocumentCheck {
  planner?(): RepairActions['plan']
  snapshotFor?(markdown: string, refresh?: boolean): DocumentDiagnosticsSnapshot | null
  snapshot(): DocumentDiagnosticsSnapshot | null
  register(id: string, rule: DiagnosticRule): () => void
  attach(actions: RepairActions): () => void
  recheck(): void
  preview(panel: HTMLElement | null): void
  message(text: string): void
}
