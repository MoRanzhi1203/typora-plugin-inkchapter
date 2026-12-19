import type { PackageFeature } from './package-host'
import { acquirePrint } from './print-layout'

export const activate: PackageFeature = (host, scope) => {
  acquirePrint(host, scope, 'pdf')
  scope.provide('export.pdf', true)
}
