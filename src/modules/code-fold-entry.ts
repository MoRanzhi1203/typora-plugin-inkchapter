import { foldActions, foldCommand } from './code-fold-actions'
import { editor } from 'typora'
import { SettingTab } from '@typora-community-plugin/core'
import { CodeFenceToolbar } from '../document-utilities/code-fence-toolbar'
import { readCodeSourceFromCodeMirror, writePlainText, readClipboardHost } from '../infrastructure/text-clipboard'
import { renderCodeFoldSettings } from '../settings/code-fold-settings'
import type { InkChapterUiSettings } from '../settings/settings-model'
import { documentKeyReader, finishFenceLanguageEdit } from './document-context'
import type { PackageFeature } from './package-host'
import '../document-utilities/toolbar-controls.scss'
import '../document-utilities/toolbar-motion.scss'
import '../document-utilities/code-fence-toolbar.scss'

export const activate: PackageFeature = ({ app, settings, home, actions }, scope) => {
  const key = documentKeyReader(app)
  const read = () => settings.get('ui')
  const preview = () => read()?.codeBlockPreviewLines === 5 ? 5 : 10
  const expand = () => read()?.codeBlockAutoExpandOnEdit !== false
  let pending: number | undefined
  const schedule = () => {
    if (scope.signal.aborted || pending !== undefined) return
    pending = requestAnimationFrame(() => {
      pending = undefined
      toolbar.syncGeometry()
    })
  }
  const toolbar = new CodeFenceToolbar(document.body, {
    getEditorRoot: () => document.getElementById('write'),
    getMarkdown: () => key() ? editor.getMarkdown() : null,
    getDocumentKey: key, getPreviewLines: preview, getAutoExpandOnEdit: expand,
    actions: {
      readCodeSource: fence => readCodeSourceFromCodeMirror(fence, editor),
      copyText: text => writePlainText(text, { getEditor: () => editor, getElectron: readClipboardHost }),
    },
    onLayoutInvalidated: schedule,
  })
  scope.own(() => { if (pending !== undefined) cancelAnimationFrame(pending); toolbar.dispose() })
  // This feature can run without source-safety. A previously blurred field is a no-op.
  scope.own(app.workspace.on('file:will-open', () => finishFenceLanguageEdit(app)))
  toolbar.mount()
  for (const action of foldActions(() => toolbar)) scope.expose(action)
  const rebind = () => {
    toolbar.resetForDocument('FILE_OPEN')
    toolbar.rebindEditorSurface()
    schedule()
  }
  for (const event of ['file:open','active-leaf:change']) scope.own(app.workspace.on(event as never, rebind as never))
  scope.own(settings.onChange('ui', schedule))
  window.addEventListener('resize', schedule)
  scope.own(() => window.removeEventListener('resize', schedule))
  for (const folded of [true, false]) {
    scope.own(app.commands.register({
      id: 'ranzhi.inkchapter:inkchapter.code-block.' + (folded ? 'fold-all' : 'unfold-all'),
      title: folded ? '墨章：折叠全部代码块' : '墨章：展开全部代码块',
      scope: 'editor', callback: () => { if (!scope.signal.aborted) foldCommand(actions,folded) },
    }))
  }
  class CodePage extends SettingTab {
    get name() { return '代码块折叠' }
    onshow() {
      this.containerEl.replaceChildren()
      renderCodeFoldSettings(this, { codeBlockPreviewLines: preview(), codeBlockAutoExpandOnEdit: expand() },
        patch => { if (!scope.signal.aborted) settings.set('ui', { ...read(), ...patch } as InkChapterUiSettings) })
    }
  }
  const view = new CodePage()
  scope.own(home.addPage({ id: 'code-fold', title: view.name, view }))
  schedule()
}
