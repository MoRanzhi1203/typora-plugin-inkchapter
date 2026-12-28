import { SettingTab } from '@typora-community-plugin/core'
import { editor, File } from 'typora'
import { NativeDragBridge } from '../file-transfer/native-drag-bridge'
import { treeRoot } from './file-actions'
import { documentKeyReader } from './document-context'
import { renderTocPreferences, type TocPreferences } from '../settings/toc-settings'
import type { InkChapterUiSettings } from '../settings/settings-model'
import type { PackageFeature } from './package-host'
import { requireSource } from './source-safety-entry'
import { acquireToc } from './shared-toc'
import { navigationFiles } from './navigation-files'
import { navigationActions } from './navigation-actions'
import { activateOutlineFolding, insertTocCommand } from './navigation'

class NavigationPage extends SettingTab {
  get name() { return '目录与导航' }
  constructor(private prefs: Omit<TocPreferences, 'refresh'>) { super() }
  onshow() {
    this.containerEl.replaceChildren()
    renderTocPreferences(this, { ...this.prefs, refresh: () => this.onshow() }, false)
  }
}

export const activate: PackageFeature = (host, scope) => {
  const { app, settings, home } = host
  const { session } = requireSource(scope)
  const drag = new NativeDragBridge()
  scope.provide('navigation.files',navigationFiles(app.workspace,undefined,editor))
  const ready = () => !scope.signal.aborted && !session.disposed && !session.binding().mismatch &&
    !document.body.classList.contains('typora-sourceview-on')
  for (const action of navigationActions(ready,{
    active:() => app.workspace.activeFile ?? null,root:() => treeRoot(() => File.getMountFolder(),app.vault?.path),
    bridge:() => drag,adapter:() => undefined,
  })) scope.expose(action)
  const insert = insertTocCommand({
    read: () => { if (scope.signal.aborted || document.body.classList.contains('typora-sourceview-on')) throw Error('SOURCE_UNBOUND'); return session.lease() },
    commit: (lease, next) => { session.commit(next, 'insert-toc', lease) },
    info: message => session.tasks.info(message), warning: message => session.tasks.warning(message),
  })
  scope.own(app.commands.register({ ...insert, id: 'ranzhi.inkchapter:' + insert.id }))
  activateOutlineFolding(ready, {
    register: dispose => scope.own(dispose),
    onDocumentChange: listener => {
      for (const event of ['file:open', 'active-leaf:change']) {
        scope.own(app.workspace.on(event as never, listener as never))
      }
    },
  })
  const documentKey = documentKeyReader(app)
  const read = () => settings.get('ui')
  acquireToc(host, scope, 'navigation')
  const view = new NavigationPage({ documentKey, read, patch: patch => {
    if (!scope.signal.aborted) settings.set('ui', { ...read(), ...patch } as InkChapterUiSettings)
  } })
  scope.own(home.addPage({ id: 'navigation', title: view.name, view }))
}
