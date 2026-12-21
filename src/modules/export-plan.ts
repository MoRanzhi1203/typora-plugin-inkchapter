import { exportObjectLinks } from '../heading-numbering/export-object-links'
import { markdownColumns } from '../heading-numbering/export-table-columns'
import type { ModuleScope } from '../core/module-runtime'
import type { ExportNumbers } from '../heading-numbering/export-numbers'
import { scanMarkdownNumberedObjects, visibleCaption, type ScannedNumberedObject } from '../heading-numbering/object-number-persistence'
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
  const style = () => scope.get<import('../heading-numbering/typography-control').TypographyControl>('heading.typography')?.exportStyle() ?? { typography:undefined,title:false }
  const plan = ({ key: file, markdown }: ReturnType<typeof source>): ExportNumbers => {
    // Typora exports the same source headings and TOC it is editing.
    const lines = markdown.split(/\r\n?|\n/)
    const scan = scanMarkdownNumberedObjects(markdown)
    const { objects } = scan
    // Each installed caption kind exposes the same per-host snapshot. Read it once per export.
    const captions = scope.get<CaptionReader>('figure.captions') ?? scope.get<CaptionReader>('table.captions')
      ?? scope.get<CaptionReader>('code.captions')
    const labels = captions?.(markdown)
    const binding = (obj: ScannedNumberedObject) => labels?.get(obj.kind)?.[obj.ordinal] ?? ({
      caption: obj.duplicateCaptions.length ? null : visibleCaption(obj) ?? null,
      existing: !!obj.caption, below: obj.caption?.placement === 'below',
    })
    const of = (kind: ScannedNumberedObject['kind']) => objects.filter(item => item.kind === kind)
    const fences = of('code').map(o => ({ ...binding(o), body: lines.slice(o.startLine, o.endLine - 1).join('\n') }))
    const formulas = equations().map(p => p.sourceNumberPresent ? null : p.renderedNumber)
    return { ...style(),links:exportObjectLinks(scan, formulas),headings: [], fences, formulas, columns: markdownColumns(markdown, { objects }), figures: of('figure').map(binding), tables: of('table').map(binding),
      styled: true, imageData: localImageResolver(file, markdown) }
  }
  const capture = () => {
    const start = source(), value = plan(start), appearance = JSON.stringify(style())
    return () => {
      const live = source()
      return start.generation === live.generation && start.key === live.key && start.revision === live.revision &&
        start.markdown === live.markdown && appearance === JSON.stringify(style()) ? value : null
    }
  }
  return { source, equations, plan, capture, style }
}
