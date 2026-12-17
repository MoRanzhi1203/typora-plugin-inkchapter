import { TaskStatus } from '../document-utilities/task-status'
import type { ModuleScope } from '../core/module-runtime'
import type { PackageHost } from './package-host'
import './tasks.scss'

const areas = new WeakMap<PackageHost, { tasks: TaskStatus; users: number; off: () => void }>()
export function acquireTasks(host: PackageHost, scope: ModuleScope) {
  let entry = areas.get(host)
  if (!entry) {
    const tasks = new TaskStatus()
    const off = host.app.workspace.on('active-leaf:change', () => tasks.documentChanged())
    areas.set(host, entry = { tasks, users: 0, off })
  }
  const area = entry
  area.users++
  scope.own(() => {
    if (--area.users) return
    areas.delete(host); area.off(); area.tasks.dispose()
  })
  return area.tasks
}
