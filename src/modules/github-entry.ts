import { repositoryPreferences } from '../image-management/repository-preferences'
import { repositoryAccess } from '../image-management/repository-access'
import type { PackageFeature } from './package-host'

/** Explicit opt-in. Local-only combinations do not import the GitHub transport. */
export const activate:PackageFeature = (host,scope) => {
  scope.provide('github.profiles',repositoryPreferences(host.configuration,()=>{}))
  scope.provide('github.repositories',repositoryAccess(() => host.app.config.dataDir,() => host.settings.get('image')))
}
