import type { Preset } from './authority'
import type { Permission } from './protocol'
import type { DocumentChoice } from './task-grant'

// Only rights already included by the reviewed operation. Never infer a write,
// a new repository/target, or unattended processing from a read or a preset.
const included: Partial<Record<Permission,Permission>> = {
  lockControl:'lockRead',indentWrite:'indentRead',printManage:'printWrite',printWrite:'printRead',
  typographyManage:'typographyWrite',typographyWrite:'typographyRead',hostWrite:'hostRead',hostCheck:'hostRead',
  recoveryExport:'recoveryRead',recoveryDelete:'recoveryRead',recoveryResolve:'recoveryRead',
  runtimeClear:'runtimeRead',recordsClear:'recordsRead',configWrite:'configRead',libraryIndex:'libraryRead',
  workflowManage:'workflowRun',moduleManage:'moduleInspect',imageUpload:'repositoryList',
  repositoryShare:'repositoryList',repositoryCreate:'repositoryList',repositoryUpdate:'repositoryList',
  repositoryRead:'repositoryList',repositoryList:'repositoryCheck',
}
export function effectivePermissions(keys: readonly Permission[]) {
  const result = new Set(keys)
  for (const key of result) {
    const implied = included[key]
    if (implied) result.add(implied)
  }
  return [...result]
}
export function missingPermissions(current: readonly Permission[], requested: readonly Permission[]) {
  return [...new Set(requested)].filter(key => !current.includes(key) &&
    !requested.some(other => other !== key && effectivePermissions([other]).includes(key)))
}

export const presetNames:Record<Preset,string>={read:'只读',operate:'操作',manage:'管理',develop:'开发者'}
/** Presets suggest a ceiling, never grant a capability on their own. All risks remain opt-in. */
const read = [
  'recoveryRead','indentRead','lockRead','printRead','typographyRead','filePath','fileTransferStatus','hostRead','runtimeRead','recordsRead',
  'repositoryCheck','repositoryList','repositoryRead','libraryStats','sourceImages','copyImages','libraryRead','configRead','moduleInspect','resources','gallery',
] as const
const operate = [
  'dispatch','sendPeer','receivePeer','recoveryExport','recoveryDelete','recoveryResolve','indentWrite','closeTabs','fileReveal','documentOpen',
  'documentCreate','documentSaveAs','lockControl','runtimeClear','recordsClear','workflowExport','webDownload','webLocalize','imageLocalize',
  'imageDownload','imageUpload','repositoryCreate','repositoryUpdate','repositoryShare','imageCancel','markdownCopy','projectMigrate','projectRollback',
  'projectCleanup','packageExport','packageReceive','offlinePin','offlineRefresh','offlineCopy','imageShare','imagePlace','imageConvert','workflowImages',
  'workflowRun','documentHistory','replaceDocument','headingOwnership','captionNames','viewControl','export','transfer','migrate','remoteWrite','share',
] as const
const manage = [
  'printWrite','printManage','typographyWrite','typographyManage','hostWrite','hostCheck','imageDocument','imageFolder','imageGlobal','imageInitialize',
  'imageAdopt','imageLocations','imageAutomation','libraryIndex','profileManage','profileClear','uploaderSwitch','workflowManage','formatDelete',
  'configWrite','documentProperties','moduleManage','moduleDisconnect',
] as const
const develop = [] as const
type Item=typeof read[number]|typeof operate[number]|typeof manage[number]|typeof develop[number]
export const unclassifiedPermissions:Record<Exclude<Permission,Item>,never>={}
const levels={read,operate,manage,develop} satisfies Record<Preset,readonly Permission[]>
const order:Preset[]=['read','operate','manage','develop']
export function permitsChoice(preset:Preset,key:Permission) {
  return order.slice(0,order.indexOf(preset)+1).some(level=>(levels[level] as readonly Permission[]).includes(key))
}
export function resolvePreset(choice:DocumentChoice|'inbox',keys:readonly Permission[],selected?:Preset) {
  const possible = (level:Preset)=> (choice==='read'||choice==='inspect'||level!=='read') && keys.every(key=>permitsChoice(level,key))
  if (selected!==undefined) return order.includes(selected) && possible(selected) ? selected : undefined
  return order.find(possible)
}
