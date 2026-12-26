import { editor } from 'typora'
import { ExportLayout } from '../heading-numbering/export-layout'
import type { ModuleScope } from '../core/module-runtime'
import type { PackageHost } from './package-host'
import type { exportContext } from './export-plan'
import '../heading-numbering/layout-dialog.scss'

const shared = new WeakMap<PackageHost, { layout: ExportLayout; formats: Set<string>; cleanup: (() => void)[] }>()
export function acquirePrint(host: PackageHost, scope: ModuleScope, format: 'pdf' | 'image') {
  const context = scope.get<ReturnType<typeof exportContext>>('export.web')
  const bridge = (editor as unknown as { localSettingBridge?: Parameters<ExportLayout['bind']>[0] }).localSettingBridge
  if (!context || !bridge?.loadExportOption) throw Error('当前宿主不支持打印版式')
  let row = shared.get(host)
  if (!row) {
    const formats = new Set<string>()
    const layout = new ExportLayout(() => {
      try { return context.source().key } catch { return '' }
    }, type => formats.has(type))
    const cleanup = [layout.bind(bridge)]
    try {
      cleanup.push(host.app.workspace.on('active-leaf:change', () => layout.reset()))
      cleanup.push(host.app.commands.register({ id: 'ranzhi.inkchapter:inkchapter.export.layout',
        title: '墨章：题注与导出版式', scope: 'editor', callback: () => layout.show() }))
    } catch (error) { for (const off of cleanup.reverse()) off(); throw error }
    shared.set(host, row = { layout, formats, cleanup })
  }
  const entry = row
  entry.layout.reset(); entry.formats.add(format)
  scope.own(() => {
    entry.layout.reset(); entry.formats.delete(format)
    if (entry.formats.size) return
    shared.delete(host)
    for (const off of entry.cleanup.reverse()) off()
  })
  return { ...context,layout:entry.layout }
}
