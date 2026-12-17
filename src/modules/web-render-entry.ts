import { editor } from 'typora'
import { bindNumberedHtml } from '../heading-numbering/native-web-blocks'
import { exportContext } from './export-plan'
import { acquireTasks } from './shared-tasks'
import type { PackageFeature } from './package-host'

/** Typora builds PDF and PNG from the same detached HTML collection. */
export const activate: PackageFeature = (host, scope) => {
  const api = (editor as unknown as { export?: Parameters<typeof bindNumberedHtml>[0] }).export
  if (!api?.exportCollection || !api.exportToHTML) throw Error('当前宿主不支持网页渲染导出')
  const context = exportContext(host, scope), tasks = acquireTasks(host, scope)
  scope.own(bindNumberedHtml(api, () => context.plan(context.source()), message => tasks.error(message), () => tasks.begin('准备导出内容')))
  scope.provide('export.web', context)
}
