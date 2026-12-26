import { unboundFigures, type FigureLookup, type FirstFigureName } from '../image-management/image-caption'
import { installedUploader } from '../image-management/uploader-access'
import { imagePlacementCandidate } from '../image-management/image-placement-candidate'
import { imageListActions } from './image-list-actions'
import { imageEditAction } from './image-actions'
import { convertImageReferences } from '../image-management/image-inline'
import * as path from 'path'
import { ImageToolbar } from '../document-utilities/image-toolbar'
import { requireSource } from './source-safety-entry'
import { beginImageEdit, bindPairedNames } from './image-selection'
import { imageClipboard } from './image-clipboard'
import { documentKeyReader } from './document-context'
import type { PackageFeature } from './package-host'
import '../document-utilities/toolbar-controls.scss'
import '../document-utilities/image-toolbar.scss'
import '../document-utilities/toolbar-motion.scss'

export const activate: PackageFeature = ({ app,pluginDir,settingsFile }, scope) => {
  const uploader = installedUploader(pluginDir,settingsFile ?? '')
  scope.provide('image.uploader',()=>uploader)
  const { session } = requireSource(scope)
  const key = documentKeyReader(app)
  const file = () => key() ? session.binding().editorPath : null
  const clipboard = imageClipboard(file)
  const bindings:FigureLookup = text => (scope.get<{bindings:FigureLookup}>('figure.captions')?.bindings ?? unboundFigures)(text)
  const toolbar = new ImageToolbar(document.body, {
    getEditorRoot: () => document.getElementById('write'), getDocumentKey: key,
    getDocumentDir: () => { const current = file(); return current ? path.dirname(current) : null },
    actions: clipboard,
    imageAssetActions: {
      captionImage: el => scope.get<{ image?(el: HTMLElement): HTMLImageElement | null }>('figure.captions')?.image?.(el) ?? null,
      begin: img => beginImageEdit(session, img, {
        firstName: (text,ref,name) => scope.get<{firstName?:FirstFigureName}>('figure.captions')?.firstName?.(text,ref,name),
        bindings, active: () => !scope.signal.aborted && !!key(),
        libraryRoot: () => scope.get<() => string | undefined>('library.folder')?.(),
      }),
    },
  })
  scope.own(() => toolbar.dispose())
  toolbar.mount()
  scope.own(bindPairedNames(session))
  const reset = () => { toolbar.resetForDocument(); toolbar.rebindEditorSurface() }
  for (const event of ['file:open','active-leaf:change']) scope.own(app.workspace.on(event as never, reset as never))
  const scroll = () => toolbar.onEditorScroll()
  const update = () => toolbar.syncGeometry()
  document.addEventListener('scroll', scroll, true)
  window.addEventListener('resize', update)
  scope.own(() => document.removeEventListener('scroll', scroll, true))
  scope.own(() => window.removeEventListener('resize', update))
  scope.own(app.features.markdownEditor.on('edit', update))
  let sourceMode = document.body.classList.contains('typora-sourceview-on')
  const monitor = new MutationObserver(() => {
    const next = document.body.classList.contains('typora-sourceview-on')
    if (sourceMode !== next) { sourceMode = next; reset() }
  })
  monitor.observe(document.body, { attributes: true, attributeFilter: ['class'] })
  scope.own(() => monitor.disconnect())
  for (const action of imageListActions(bindings)) scope.expose(action)
  scope.expose(imageEditAction('image.style'))
  scope.provide('image.placement', imagePlacementCandidate)
  scope.provide('image.convert', convertImageReferences)
}
