import { ParagraphControl } from '../heading-numbering/paragraph-control'
import { injectProductionVaultRoot } from '../heading-numbering/paragraph-layout-store'
import { releaseParagraphProjection } from '../heading-numbering/paragraph-indent-manager'
import { resolveParagraphLayoutSettings } from '../heading-numbering/heading-numbering-scope-store'
import { generateDocumentKey } from '../infrastructure/document-key'
import { resolveActiveDocumentPath } from '../infrastructure/typora-document-path'
import { readHeadingStore } from './heading-scope'
import { requireSource } from './source-safety-entry'
import type { PackageFeature } from './package-host'
import '../heading-numbering/paragraph-projection.scss'

export const activate:PackageFeature = ({ app,settings },scope) => {
  const { session } = requireSource(scope)
  const vault = app.vault?.path
  if (!vault) throw Error('Missing paragraph storage root')
  injectProductionVaultRoot(vault)
  const control = new ParagraphControl(() => {
    const path = resolveActiveDocumentPath(app.workspace.activeFile), binding = session.binding()
    const root = document.getElementById('write')
    if (scope.signal.aborted || session.disposed || session.composing || !root || !path || binding.mismatch ||
      binding.activePath !== binding.editorPath || document.body.classList.contains('typora-sourceview-on')) return
    const key = generateDocumentKey(path,vault)
    return { key,path,root,settings:resolveParagraphLayoutSettings(readHeadingStore(settings),key) }
  })
  scope.provide('paragraph.indent',control)
  const invoke = (mode:'auto'|'force-indent'|'force-flush') => {
    try { if (!session.isSourceWriteBlocked() && control.current(mode)) return } catch { /* no fallback writes */ }
    session.tasks.warning('当前段落或记录已变化，请重新选择正文段落。')
  }
  scope.own(app.commands.register({ id:'ranzhi.inkchapter:inkchapter.paragraph.force-indent-current',title:'墨章：强制首行缩进当前段落',scope:'editor',callback:() => invoke('force-indent') }))
  scope.own(app.commands.register({ id:'ranzhi.inkchapter:inkchapter.paragraph.force-flush-current',title:'墨章：强制顶格当前段落',scope:'editor',callback:() => invoke('force-flush') }))
  scope.own(app.commands.register({ id:'ranzhi.inkchapter:inkchapter.paragraph.auto-indent-current',title:'墨章：恢复当前段落自动缩进',scope:'editor',callback:() => invoke('auto') }))
  let timer:number | undefined
  const restore = () => {
    clearTimeout(timer)
    timer = window.setTimeout(() => {
      if (!scope.signal.aborted && !session.isSourceWriteBlocked() && !session.composing) {
        try { control.restore() } catch { session.tasks.warning('无法核对段落记录，已暂停恢复缩进。') }
      }
    },180)
  }
  scope.own(app.workspace.on('file:open',restore))
  scope.own(app.workspace.on('active-leaf:change',restore))
  scope.own(() => { clearTimeout(timer); releaseParagraphProjection(document.getElementById('write')) })
  restore()
}
