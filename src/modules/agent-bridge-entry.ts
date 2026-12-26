import { UiConfiguration } from '../settings/ui-configuration'
import { documentKeyReader } from './document-context'
import { assetServices } from '../agent-bridge/assets'
import type { AssetPorts } from '../agent-bridge/assets'
import { addAgentPage } from '../agent-bridge/page'
import type { DocumentCheck } from './check-service'
import type { PackageFeature } from './package-host'
import { requireSource } from './source-safety-entry'

export const activate: PackageFeature = ({ home, app, actions, modules, configuration }, scope) => {
  const checks = () => scope.get<DocumentCheck>('document.check')
  scope.own(addAgentPage(home, requireSource(scope).session, app.commands, {
    actions, modules,
    documentLock: () => requireSource(scope).documentLock(),
    exportLayout: () => scope.get<import('../heading-numbering/export-layout').ExportLayout>('export.pdf') ?? scope.get('export.png'),
    paragraph: () => scope.get('paragraph.indent'),
    typography: () => scope.get('heading.typography'),
    configuration: () => new UiConfiguration({ store: configuration, generation: () => actions.generation,
      numbering: kind => scope.get(kind + '.rules'),
      moduleVersion: id => modules.catalog.find(m => m.id === id)?.version,
      enabled: id => id !== 'interface' && modules.state(id).state === 'ENABLED',
      tocKey: documentKeyReader(app), checkKey: documentKeyReader(app,id => !!configuration.get('ui')?.headingCheckOverrides?.[id]),
      refresh: () => checks()?.recheck(),
    }),
    services: assetServices({
      installed: format => !!scope.get(format === 'html' ? 'export.web' : 'export.' + format),
      copies: {
        numbering: kind => modules.state(kind === 'heading-md' ? 'headings' : 'code-caption').state === 'ENABLED'
          ? requireSource(scope).session.numberedExport(kind) : undefined,
        exportRevision: () => actions.generation + ':' + configuration.configurationRevision,
      },
      placement: () => scope.get('image.placement'),
      convert: () => scope.get('image.convert'),
      navigationFiles: () => scope.get('navigation.files'),
      profiles: () => scope.get('github.profiles'),
      uploader: () => scope.get<AssetPorts['uploader']>('image.uploader')?.(),
      project: () => scope.get('library.migration'),
      protectedDocument: file => requireSource(scope).session.protection?.hasRecovery(file) !== false,
      repositories: () => scope.get('github.repositories'),
      policy: () => scope.get('library.policy'),
      storage: () => scope.get('library.overview'),
      library: () => scope.get<AssetPorts['library']>('library.list')?.(),
    }),
    planner: () => checks()?.planner?.(),
    refresh: () => checks()?.recheck(),
    checking: () => !!checks()?.snapshotFor,
    checked: (markdown, refresh) => checks()?.snapshotFor?.(markdown, refresh) ?? null,
  }))
}
