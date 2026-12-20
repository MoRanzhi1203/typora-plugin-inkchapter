import * as path from 'path'
import * as os from 'os'
import { USER_STORAGE_LAYOUT } from '../runtime/inkchapter-path-authority'
import { collectOpenDocumentSnapshot } from './image-project-migration-controller'
import { planProjectImageMigration,executeProjectImageMigration,rollbackProjectImageMigration,cleanupProjectImageSources } from './image-project-migration'

/** Supplied by the library module only. Source protection is bound by the host. */
export function projectAccess(workspace:unknown, backupDir = path.join(os.homedir(),USER_STORAGE_LAYOUT,'project-migrations')) {
  return {
    backupDir, planProjectImageMigration,executeProjectImageMigration,rollbackProjectImageMigration,cleanupProjectImageSources,
    open(file:string) {
      const snapshot = collectOpenDocumentSnapshot(workspace)
      return !snapshot.complete || snapshot.paths.some(item => !path.relative(file,item))
    },
  }
}
export type ProjectAccess = ReturnType<typeof projectAccess>
