import { markdownColumns } from '../heading-numbering/export-table-columns'
import { scanMarkdownNumberedObjects } from '../heading-numbering/object-number-persistence'
import { editor } from 'typora'
import { bindFormulaDocxExport } from '../heading-numbering/formula-native-docx'
import { bindWordLayout, wordImagePlan } from '../infrastructure/word-layout'
import { htmlTableBindings } from '../infrastructure/word-html-table'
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
    const { markdown } = context.source()
    return { typography: undefined, title: false, columns: markdownColumns(markdown, scanMarkdownNumberedObjects(markdown)) }
  }))
  scope.own(bindFormulaDocxExport(api, () => [...context.equations()], () => {
    const { markdown } = context.source(), captured = context.capture()
    const htmlTables = /<table\b/i.test(markdown) ? htmlTableBindings(markdown, document) : []
    const imageParagraphs = markdown.match(/^ {0,3}<p(?:[ \t][^>]*)?>[^\r\n]*<img\b[^\r\n]*<\/p>[ \t]*$/gim) ?? []
    return () => {
      const plan = captured()
      return plan ? { ...plan, htmlTables, imageParagraphs } : null
    }
  }))
  scope.provide('export.docx', true)
}
