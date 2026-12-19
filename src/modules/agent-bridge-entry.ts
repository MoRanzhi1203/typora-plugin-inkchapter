import { assetServices } from '../agent-bridge/assets'
import type { AssetPorts } from '../agent-bridge/assets'
import { addAgentPage } from '../agent-bridge/page'
import type { DocumentCheck } from './check-service'
import type { PackageFeature } from './package-host'
import { requireSource } from './source-safety-entry'

export const activate: PackageFeature = ({ home, app, actions, modules }, scope) => {
  const checks = () => scope.get<DocumentCheck>('document.check')
  scope.own(addAgentPage(home, requireSource(scope).session, app.commands, {
    actions, modules,
    services: assetServices({
      installed: format => !!scope.get(format === 'html' ? 'export.web' : 'export.' + format),
      convert: () => scope.get('image.convert'),
      library: () => scope.get<AssetPorts['library']>('library.list')?.(),
    }),
    planner: () => checks()?.planner?.(),
    refresh: () => checks()?.recheck(),
    checking: () => !!checks()?.snapshotFor,
    checked: (markdown, refresh) => checks()?.snapshotFor?.(markdown, refresh) ?? null,
  }))
}
