import type { PackageFeature } from './package-host'
import { acquirePrint } from './print-layout'

export const activate: PackageFeature = (host, scope) => {
  scope.provide('export.pdf', acquirePrint(host, scope, 'pdf').layout)
}
