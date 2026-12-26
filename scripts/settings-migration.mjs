/** Installer-only settings checkpoint. No paths or data are accepted from a client. */
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { SETTINGS_SCHEMA_VERSION } from '../src/core/settings-schema.ts'
import { commitSettings } from '../src/infrastructure/settings-transaction.ts'
import { migrationProtection } from '../src/infrastructure/windows-user-protection.ts'
import { migrateIndependentControls } from '../src/settings/independent-controls.ts'
import { inspectPackage } from './module-installation.mjs'
import { canonical,regularBytes,withInstaller } from './installation-journal.mjs'

const sha = data => createHash('sha256').update(data).digest('hex')
const check = (ok,code='CONFIG_CONFLICT') => { if (!ok) throw Error(code) }
async function read(config) {
  const dir = path.join(config,'data')
  await canonical(dir)
  const bytes = await regularBytes(path.join(dir,'ranzhi.inkchapter.json'),4<<20)
  const raw = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''))
  check(raw.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings))
  return { raw,bytes,digest:sha(bytes) }
}
function migrate(original,headings) {
  const after = structuredClone(original)
  const changed = migrateIndependentControls(after.settings,headings && after.settings.moduleEnabled?.headings !== false)
  if (!changed && after.version === SETTINGS_SCHEMA_VERSION) return null
  after.version = SETTINGS_SCHEMA_VERSION
  return after
}
export async function backupMigration(config,checkpoint,expected,headings) {
  if (!expected) return null
  const original = await read(config)
  check(original.digest === expected)
  const next = migrate(original.raw,headings)
  if (!next) return null
  const payload = JSON.stringify({ scope:checkpoint.scope,headings,bytes:original.bytes.toString('base64') })
  const cipher = await migrationProtection.protect(payload)
  await writeFile(checkpoint.file,cipher,{ flag:'wx',flush:true,mode:0o600 })
  const saved = await regularBytes(checkpoint.file,12<<20)
  check(await migrationProtection.unprotect(saved.toString()) === payload,'MIGRATION_BACKUP_FAILED')
  return { cipher:sha(saved),before:original.digest,from:original.raw.version ?? null,to:next.version }
}

// Only the exact expected migration is reversible. Do not overwrite later edits,
// even if they appear unrelated or the caller retained a valid old plan.
export async function restoreMigration(config,token,offline) {
  return withInstaller(config,async journal => {
    check(!await journal.read(),'RECOVERY_REQUIRED')
    const head = await journal.head()
    check(head?.migration,'NO_MIGRATION_BACKUP')
    const verify = () => inspectPackage(path.join(config,'plugins','ranzhi.inkchapter'),head.next)
    await verify()
    const checkpoint = journal.migrationTarget(head.backup)
    const saved = await regularBytes(checkpoint.file,12<<20)
    check(sha(saved) === head.migration.cipher,'MIGRATION_BACKUP_INVALID')
    const data = JSON.parse(await migrationProtection.unprotect(saved.toString()))
    const bytes = Buffer.from(data.bytes,'base64')
    check(data.scope === checkpoint.scope && sha(bytes) === head.migration.before,'MIGRATION_BACKUP_INVALID')
    const original = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''))
    const current = await read(config)
    check(!isDeepStrictEqual(original,current.raw),'MIGRATION_NOT_APPLIED')
    check(isDeepStrictEqual(current.raw,migrate(original,data.headings)),'MIGRATION_DIVERGED')
    const plan = { digest:head.next,from:current.raw.version,to:head.migration.from,documents:'UNTOUCHED',
      token:sha(JSON.stringify([head.token,current.digest,head.migration.cipher])) }
    if (token === undefined) return plan
    check(token === plan.token,'STALE_PLAN')
    await offline(config)
    await verify()
    check((await read(config)).digest === current.digest)
    commitSettings(config,JSON.stringify(current.raw),JSON.stringify(original),() => {})
    check(isDeepStrictEqual((await read(config)).raw,original),'CONFIG_UNCONFIRMED')
    return { ...plan,state:'SETTINGS_RESTORED',restartRequired:true }
  })
}
