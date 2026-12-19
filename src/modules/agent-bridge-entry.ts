import { addAgentPage } from '../agent-bridge/page'
import type { DocumentCheck } from './check-service'
import type { PackageFeature } from './package-host'
import { requireSource } from './source-safety-entry'

export const activate: PackageFeature = ({ home }, scope) => {
  const checks = () => scope.get<DocumentCheck>('document.check')
  scope.own(addAgentPage(home, requireSource(scope).session, {
    planner: () => checks()?.planner?.(),
    refresh: () => checks()?.recheck(),
    checking: () => !!checks()?.snapshotFor,
    checked: (markdown, refresh) => checks()?.snapshotFor?.(markdown, refresh) ?? null,
  }))
}
