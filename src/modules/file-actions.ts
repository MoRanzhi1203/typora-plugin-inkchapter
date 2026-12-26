import { CapabilityError, type Binding } from '../core/capability-registry'
import { object } from '../core/contract-schema'
import { resolveDocumentBinding } from '../infrastructure/document-binding'
import { computeRelativeInsideRoot, looksLikeSavedFilePath, normalizeRelativeForClipboard } from '../infrastructure/document-view-path'
import type { NativeDragBridge } from '../file-transfer/native-drag-bridge'
import type { FileTreeDragAdapter } from '../file-transfer/file-tree-drag-adapter'

export interface FileFacts {
  active(): string | null
  root(): string | null
  bridge(): Pick<NativeDragBridge,'probe'> | undefined
  adapter(): Pick<FileTreeDragAdapter,'getInvariant'> | undefined
}
export function treeRoot(mount: () => string | undefined, fallback?: string | null) {
  try { return mount() || fallback || null } catch { return fallback || null }
}
/** Only the counters and public channel state may cross a window grant. */
export function transferStatus(bridge: ReturnType<FileFacts['bridge']>, adapter: ReturnType<FileFacts['adapter']>) {
  const capability = bridge?.probe(), stats = adapter?.getInvariant()
  return { nativeDragOut:capability?.nativeDragOut ?? 'UNAVAILABLE',ipc:!!capability?.ipcRendererAvailable,
    sourceCopyGuarantee:'OS_DELEGATED',adapter:!!stats,attached:!!stats?.attached,processing:!!stats?.processing,
    dropped:stats?.externalDropCount ?? 0,copied:stats?.copiedCount ?? 0,failed:stats?.failedCount ?? 0 }
}
const bool = { type:'boolean' } as const
const count = { type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER } as const
const kind = { type:'string',maxLength:8,enum:['absolute','relative'] } as const
const read = { effect:'read',editOwnership:'none',idempotency:'read-only',schemaVersion:1,preview:false,rollback:'none' } as const
export function fileActions(files?: FileFacts): Binding[] {
  return [{ contract:{ ...read,id:'file.copy-path',title:'读取本稿路径',description:'仅返回已授权稿件的完整路径，或当前文件树内的相对路径，不修改剪贴板。',
    target:'document',permissions:['document.read','file.path'],inputSchema:object({ kind }),
    outputSchema:object({ kind,text:{ type:'string',minLength:1,maxLength:8192 } }) },ready:() => !!files,
    execute(input,source) {
      const active = files?.active()
      if (!files || !active || !source?.documentKey || !looksLikeSavedFilePath(active) ||
          resolveDocumentBinding({ readEditorPath:() => source.documentKey!,readActivePath:() => active }).mismatch) {
        throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      }
      const root = files.root()
      const relative = root && looksLikeSavedFilePath(root) && computeRelativeInsideRoot(root,active)
      const text = input.kind === 'absolute' ? active : relative && normalizeRelativeForClipboard(relative)
      if (!text || files.active() !== active || input.kind === 'relative' && files.root() !== root) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      if (text.length > 8192) throw new CapabilityError('LIMIT_EXCEEDED')
      return { kind:input.kind,text }
    } },
  { contract:{ ...read,id:'file.transfer-status',title:'文件拖放能力检测',description:'检查当前窗口的原生拖出、IPC、墨章拖入适配器和累计计数。系统决定目标动作。',
    target:'window',permissions:['file.transfer-status'],inputSchema:object(),outputSchema:object({
      nativeDragOut:{ type:'string',maxLength:32,enum:['DELEGATED_TO_TYPORA','UNAVAILABLE'] },ipc:bool,
      sourceCopyGuarantee:{ type:'string',maxLength:16,enum:['OS_DELEGATED'] },adapter:bool,attached:bool,processing:bool,
      dropped:count,copied:count,failed:count }) },ready:() => !!files?.bridge(),
    execute() {
      const bridge = files?.bridge()
      if (!files || !bridge) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      return transferStatus(bridge,files.adapter())
    } }]
}
