import * as path from 'path'
import { realpathSync } from 'fs'
import { applyTyporaUploaderRuntime,buildInkChapterUploaderCommand,decodeTyporaProfileData,defaultTyporaProfilePath,
  encodeTyporaProfileData,findNodeExecutable,readTyporaUploaderState,restoredUploaderProfile,
  restoreTyporaUploaderFromLatestBackup,switchTyporaUploaderToInkChapter } from './typora-uploader-switch'

declare const INKCHAPTER_UPLOAD_CLI_SHA256:string
export function uploaderAccess(paths:{profilePath:string;cliPath:string;settingsFile:string;nodeExecutable:string},
  hash:string,locks:Pick<LockManager,'request'>,runtime?:{option?:Record<string,unknown>}) {
  return { ...paths,hash,decodeTyporaProfileData,encodeTyporaProfileData,readTyporaUploaderState,restoredUploaderProfile,
    switchTyporaUploaderToInkChapter,restoreTyporaUploaderFromLatestBackup,
    command:buildInkChapterUploaderCommand(paths),
    exclusive:<T>(run:()=>Promise<T>)=>locks.request('inkchapter.native-uploader',run),
    apply(state:{ imageUploader:string|null;customImageUploader:string|null }) {
      const uploader = state.imageUploader ?? '',command = state.customImageUploader ?? ''
      const host = runtime ?? (globalThis as { File?:{option?:Record<string,unknown>} }).File
      return applyTyporaUploaderRuntime({uploader,command,runtime:host}) && host?.option?.imageUploader===uploader && host.option.customImageUploader===command
    },
  }
}
export type UploaderAccess = ReturnType<typeof uploaderAccess>

/** No client-controlled executable, shell arguments, profile location or restore file. */
export function installedUploader(pluginDir:string|undefined,settingsFile:string) {
  if (typeof INKCHAPTER_UPLOAD_CLI_SHA256==='undefined' || !INKCHAPTER_UPLOAD_CLI_SHA256 || process.platform!=='win32' ||
      !pluginDir || !path.isAbsolute(pluginDir) || !globalThis.navigator?.locks) return
  const overrides = process.argv.filter(arg=>arg.startsWith('--user-data-dir='))
  if (overrides.length>1 || process.argv.includes('--user-data-dir')) return
  const root = overrides[0]?.slice('--user-data-dir='.length)
  if (overrides.length && (!root || !path.isAbsolute(root))) return
  const profilePath = root ? path.join(root,'profile.data') : defaultTyporaProfilePath()
  const candidate = findNodeExecutable()
  if (!profilePath || !candidate || !path.isAbsolute(candidate) || candidate.startsWith('\\\\')) return
  // Pin the selected NVM version rather than following its switchable junction later.
  let nodeExecutable:string
  try { nodeExecutable = realpathSync.native(candidate) } catch { return }
  if (path.basename(nodeExecutable).toLowerCase()!=='node.exe') return
  return uploaderAccess({profilePath,cliPath:path.join(pluginDir,'upload-cli.cjs'),settingsFile,nodeExecutable},
    INKCHAPTER_UPLOAD_CLI_SHA256,navigator.locks)
}
