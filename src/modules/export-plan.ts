import { markdownColumns } from '../heading-numbering/export-table-columns'
import type { ModuleScope } from '../core/module-runtime'
import type { HeadingNumberPersistenceFacts } from '../heading-numbering/heading-number-persistence'
import type { ExportNumbers } from '../heading-numbering/export-numbers'
import { planHeadingNumberPersistence } from '../heading-numbering/heading-number-persistence'
import { exportHeadingPrefixes } from '../heading-numbering/export-heading-prefixes'
import { scanMarkdownNumberedObjects, type ScannedNumberedObject } from '../heading-numbering/object-number-persistence'
import { localImageResolver } from '../infrastructure/export-local-image'
import { documentBinding, documentKeyReader } from './document-context'
import type { CaptionReader } from './caption-runtime'
import type { PackageHost } from './package-host'
import { editor } from 'typora'

export interface ExportEquation {
  cid: string | null
  sourceHash: string
  sourceNumberPresent: boolean
  renderedNumber: string
}
export type FormulaReader = () => readonly ExportEquation[]

export function exportContext(host: PackageHost, scope: ModuleScope) {
  const key = documentKeyReader(host.app)
  let generation = 0, revision = 0
  const switchFile = () => { generation++; revision = 0 }
  for (const event of ['file:open','active-leaf:change']) scope.own(host.app.workspace.on(event as never, switchFile as never))
  scope.own(host.app.features.markdownEditor.on('edit', () => { revision++ }))
  const source = () => {
    const bound = documentBinding(host.app)
    if (scope.signal.aborted || bound.mismatch || !bound.editorPath || !key() || document.body.classList.contains('typora-sourceview-on')) {
      throw Error('当前文档尚未就绪，请返回编辑模式再导出')
    }
    return { key: bound.editorPath, markdown: editor.getMarkdown(), generation, revision }
  }
  const equations = () => scope.get<FormulaReader>('formula.facts')?.() ?? []
  const plan = ({ key: file, markdown }: ReturnType<typeof source>): ExportNumbers => {
    const facts = scope.get<() => HeadingNumberPersistenceFacts | null>('heading.facts')?.()
    const headings = facts?.enabled ? exportHeadingPrefixes(planHeadingNumberPersistence(markdown, facts.settings, {
      mode: 'export', policy: 'preserve', ownership: facts.ownership, overrideEntries: facts.overrideEntries,
      counterPolicy: facts.counterPolicy, adaptiveDocumentStyle: facts.adaptiveDocumentStyle,
    })) : []
    const lines = markdown.split(/\r\n?|\n/)
    const { objects } = scanMarkdownNumberedObjects(markdown)
    // Each installed caption kind exposes the same per-host snapshot. Read it once per export.
    const captions = scope.get<CaptionReader>('figure.captions') ?? scope.get<CaptionReader>('table.captions')
      ?? scope.get<CaptionReader>('code.captions')
    const labels = captions?.(markdown)
    const binding = (obj: ScannedNumberedObject) => labels?.get(obj.kind)?.[obj.ordinal] ?? ({
      caption: obj.duplicateCaptions.length ? null : obj.caption?.raw ?? null,
      existing: !!obj.caption, below: obj.caption?.placement === 'below',
    })
    const of = (kind: ScannedNumberedObject['kind']) => objects.filter(item => item.kind === kind)
    const fences = of('code').map(o => ({ ...binding(o), body: lines.slice(o.startLine, o.endLine - 1).join('\n') }))
    const formulas = equations().map(p => p.sourceNumberPresent ? null : p.renderedNumber)
    return { headings, fences, formulas, columns: markdownColumns(markdown, { objects }), figures: of('figure').map(binding), tables: of('table').map(binding),
      styled: true, imageData: localImageResolver(file, markdown) }
  }
  const capture = () => {
    const start = source(), value = plan(start)
    return () => {
      const live = source()
      return start.generation === live.generation && start.key === live.key && start.revision === live.revision &&
        start.markdown === live.markdown ? value : null
    }
  }
  return { source, equations, plan, capture }
}
