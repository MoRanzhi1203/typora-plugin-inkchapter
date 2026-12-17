import { TocNumberingController } from '../navigation/toc-numbering-controller'
import { startTocNavigation } from '../navigation/toc-numbering-lifecycle'
import { documentKeyReader } from './document-context'
import type { PackageHost } from './package-host'
import type { ModuleScope } from '../core/module-runtime'

const controllers = new WeakMap<PackageHost, { controller: TocNumberingController; users: number; cleanup: (() => void)[] }>()

/** Heading-only installs still project labels. Both consumers honour persisted per-document visibility. */
export function acquireToc(host: PackageHost, scope: ModuleScope, consumer: 'navigation' | 'headings') {
  let entry = controllers.get(host)
  if (!entry) {
    const controller = new TocNumberingController(() => document.getElementById('write'))
    const cleanup: (() => void)[] = []
    const { app, settings } = host
    try {
      startTocNavigation({ controller, documentKey: documentKeyReader(app),
        initialSettings: settings.get('ui'), register: fn => cleanup.push(fn),
        onDocumentChange: listener => {
          for (const name of ['file:open','active-leaf:change']) cleanup.push(app.workspace.on(name as never, listener as never))
        },
        onSettingsChange: listener => cleanup.push(settings.onChange('ui', (_k, value) => listener(value))),
      })
    } catch (e) { for (const fn of cleanup.reverse()) fn(); throw e }
    entry = { controller, cleanup, users: 0 }
    controllers.set(host, entry)
  }
  const active = entry
  active.users++
  scope.own(() => {
    if (consumer === 'headings') active.controller.sync([])
    if (!--active.users) {
      controllers.delete(host)
      for (const fn of active.cleanup.reverse()) fn()
    }
  })
  return active.controller
}
