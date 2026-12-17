import { SettingTab } from '@typora-community-plugin/core'
import { generateDocumentKey } from '../infrastructure/document-key'
import { resolveDocumentBinding } from '../infrastructure/document-binding'
import { readEditorBoundFilePath, resolveActiveDocumentPath } from '../infrastructure/typora-document-path'
import { renderTocPreferences, type TocPreferences } from '../settings/toc-settings'
import type { InkChapterUiSettings } from '../settings/settings-model'
import type { PackageFeature } from './package-host'
import { activateNativeToc } from './navigation'

class NavigationPage extends SettingTab {
  get name() { return '目录与导航' }
  constructor(private prefs: Omit<TocPreferences, 'refresh'>) { super() }
  onshow() {
    this.containerEl.replaceChildren()
    renderTocPreferences(this, { ...this.prefs, refresh: () => this.onshow() }, false)
  }
}

export const activate: PackageFeature = ({ app, settings, home }, scope) => {
  const documentKey = () => {
    const binding = resolveDocumentBinding({ readEditorPath: readEditorBoundFilePath,
      readActivePath: () => resolveActiveDocumentPath(app.workspace.activeFile) })
    if (binding.mismatch || !binding.editorPath || !binding.activePath) return null
    return generateDocumentKey(binding.editorPath, app.vault?.path ?? '')
  }
  const read = () => settings.get('ui')
  activateNativeToc({ readSettings: read, documentKey, register: scope.own,
    onDocumentChange: listener => {
      for (const event of ['file:open', 'active-leaf:change']) scope.own(app.workspace.on(event as never, listener as never))
    },
    onSettingsChange: listener => scope.own(settings.onChange('ui', (_key, value) => listener(value))),
  })
  const view = new NavigationPage({ documentKey, read, patch: patch => {
    if (!scope.signal.aborted) settings.set('ui', { ...read(), ...patch } as InkChapterUiSettings)
  } })
  scope.own(home.addPage({ id: 'navigation', title: view.name, view }))
}
