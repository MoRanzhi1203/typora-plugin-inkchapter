import { editor } from 'typora'
import { bindPngCapture } from '../infrastructure/png-capture'
import { bindFormulaImageExport } from '../heading-numbering/formula-native-export'
import { hashFormulaSource } from '../heading-numbering/display-formula-source'
import { acquirePrint } from './print-layout'
import { acquireTasks } from './shared-tasks'
import type { PackageFeature } from './package-host'

export const activate: PackageFeature = (host, scope) => {
  const api = (editor as unknown as { export?: Parameters<typeof bindPngCapture>[0] & Parameters<typeof bindFormulaImageExport>[0] }).export
  if (!api?.exportToImage || !api.recordLastExport || !api.onExportSuccess) throw Error('当前宿主不支持长图导出')
  const tasks = acquireTasks(host, scope), context = acquirePrint(host, scope, 'image')
  scope.own(bindPngCapture(api, context.source, text => tasks.error(text), () => tasks.begin('正在渲染长图'), undefined,
    work => scope.run(work), { undo: (editor as unknown as Pick<import('../infrastructure/export-toc-redraw').RedrawHost, 'undo'>).undo,
      onEdit: fn => host.app.features.markdownEditor.on('edit', fn) }))
  scope.own(bindFormulaImageExport(api, (cid, tex) => {
    const plan = context.equations().find(p => p.cid === cid)
    return plan && !plan.sourceNumberPresent && plan.sourceHash === hashFormulaSource(tex) ? plan.renderedNumber : null
  }))
  scope.provide('export.png', context.layout)
}
