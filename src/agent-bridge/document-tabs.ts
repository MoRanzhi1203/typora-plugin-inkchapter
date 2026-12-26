import { opaque,Refusal,type SourcePort } from './document'
import { identity } from './local-target'
import { documentFolder } from './document-files'
import type { SourceLease } from '../infrastructure/document-source-transaction'

/** No other tab's path, title or bytes leave the window. Only identity-checked local files are eligible. */
export function planDocumentTabs(port:SourcePort,lease:SourceLease,version:string,generation:number,now:number) {
  const api = port.services?.navigationFiles?.(), protectedFile = port.services?.protectedDocument
  if (!api?.tabs || !protectedFile) throw new Refusal('CAPABILITY_UNAVAILABLE')
  const { original } = documentFolder(lease)
  const stamp = (file:string) => {
    try {
      if (protectedFile(file)!==false) throw Error()
      return identity(file)
    } catch { throw new Refusal('TARGET_UNSAFE') }
  }
  let tabs:ReturnType<typeof api.tabs>
  try { tabs = api.tabs(original); tabs.verify() } catch { throw new Refusal('TARGET_UNSAFE') }
  const keys = new Map(tabs.files.map(file=>[file,stamp(file)]))
  const data = {status:'PLANNED',count:keys.size,expiresAt:now+30000,planId:opaque(),reconnect:true}
  return {data,version,generation,close:tabs.close,check:(file?:string)=>{
    if (api!==port.services?.navigationFiles?.() || protectedFile!==port.services?.protectedDocument) throw new Refusal('STALE_PLAN')
    for (const name of file ? [file] : keys.keys()) if (stamp(name)!==keys.get(name)) throw new Refusal('RESOURCE_CHANGED')
    try { tabs.verify() } catch { throw new Refusal('STALE_PLAN') }
  }}
}
