import { prepareTabs } from '../infrastructure/document-tabs'
import { currentReveal } from '../infrastructure/current-file-reveal'
import { FileCopyService } from '../file-transfer/file-copy-service'
import { collectOpenDocumentSnapshot } from '../infrastructure/workspace-documents'

/** Optional navigation module port. Use the same exclusive copy as the file-tree drop adapter. */
export function navigationFiles(workspace:unknown,copy = new FileCopyService(),editor?:unknown) {
  return { copy,tabs:(file:string)=>prepareTabs(workspace,file),reveal:currentReveal(workspace,editor),open:()=>collectOpenDocumentSnapshot(workspace) }
}
export type NavigationFiles = ReturnType<typeof navigationFiles>
