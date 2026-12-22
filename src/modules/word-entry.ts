import { editor } from 'typora'
import { bindFormulaDocxExport } from '../heading-numbering/formula-native-docx'
import { bindWordLayout, wordImagePlan } from '../infrastructure/word-layout'
import { wordHtmlBlocks } from '../infrastructure/word-html-table'
import { exportContext } from './export-plan'
import { acquireTasks } from './shared-tasks'
import type { PackageFeature } from './package-host'

export const activate: PackageFeature = (host, scope) => {
  const api = (editor as unknown as { export?: Parameters<typeof bindWordLayout>[0] & Parameters<typeof bindFormulaDocxExport>[0] }).export
  if (!api?.exportToNative || !api.recordLastExport || !api.onExportSuccess) throw Error('当前宿主不支持原生 Word 导出')
  const context = exportContext(host, scope), tasks = acquireTasks(host, scope)
  scope.own(bindWordLayout(api, text => tasks.error(text), () => {
    const { markdown, key } = context.source()
    return wordImagePlan(markdown, key)
  }, () => {
    const { typography, title, columns, links, page } = context.plan(context.source())
    return { typography, title:!!title, columns, links, page }
  }))
  scope.own(bindFormulaDocxExport(api, () => [...context.equations()], () => {
    const start = context.source(), captured = context.capture(start)
    const blocks = wordHtmlBlocks(start.markdown)
    return () => {
      const plan = captured()
      return plan ? { ...plan, ...blocks } : null
    }
  }))
  scope.provide('export.docx', true)
}
