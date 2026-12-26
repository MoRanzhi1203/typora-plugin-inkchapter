import * as fs from 'fs'
import * as path from 'path'
import { createLibraryMarker,IMAGE_LIBRARY_MARKER } from './image-library-inspection'
import { checkedLibrary } from './local-library'
import { validDirectory } from './image-policy-edit'
import type { PolicyReview } from './image-policy-edit'

type Publication = Parameters<PolicyReview['apply']>[0]
const changed = ():never => { throw Error('LIBRARY_CHANGED') }
const invalid = ():never => { throw Error('INVALID_POLICY_INPUT') }
export function libraryMarkerStamp(root:string) {
  const info = fs.lstatSync(path.join(root,IMAGE_LIBRARY_MARKER),{ bigint:true })
  if (!info.isFile() || info.nlink !== 1n || info.size > 4096n) return changed()
  return [info.dev,info.ino,info.ctimeNs,info.mtimeNs,info.size].join(':')
}
function folder(root:string) {
  const info = fs.lstatSync(root,{ bigint:true,throwIfNoEntry:false })
  if (!info) return null
  if (!info.isDirectory() || info.isSymbolicLink() || path.relative(root,fs.realpathSync.native(root))) return changed()
  return { id:[info.dev,info.ino].join(':'),version:[info.ctimeNs,info.mtimeNs].join(':') }
}
async function inspect(root:string) {
  const before = folder(root)
  if (!before) return changed()
  const entries:string[] = []
  for await (const entry of await fs.promises.opendir(root)) {
    if (entries.length >= 4096) throw Error('LIMIT_EXCEEDED')
    entries.push(entry.name)
  }
  if (JSON.stringify(folder(root)) !== JSON.stringify(before)) return changed()
  const marked = entries.some(name => name.toLowerCase() === IMAGE_LIBRARY_MARKER)
  const stamp = marked ? libraryMarkerStamp(await checkedLibrary(root)) : null
  return { ...before,entries:entries.sort(),stamp }
}

/** A blank child means the selected directory itself. A named child is create-only.
 * Inspection never probes writability, lists filenames externally or contacts a network. */
export async function planInitialization(parent:string,child:unknown,adopt:boolean) {
  if (typeof child !== 'string' || child && (!validDirectory(child) || child.startsWith('.') || child.includes('/'))) return invalid()
  const root = child ? path.join(parent,child) : parent
  let selected = folder(root)?.id
  if (child ? !!selected : !selected) return changed()
  const initial = child ? null : await inspect(root)
  const nonEmpty = !!initial?.entries.length && !initial.stamp
  if (nonEmpty && !adopt) throw Error('ADOPTION_REQUIRED')
  let stamp = initial?.stamp ?? null
  const check = () => {
    if (folder(root)?.id !== selected || stamp && libraryMarkerStamp(root) !== stamp) changed()
  }
  const details = { createDirectory:!!child,entries:initial?.entries.length ?? 0,existingMarker:!!stamp,adopt:nonEmpty }
  return { root,details,check,async run(publication:Publication,guard:()=>void) {
    if (child) {
      await publication.prepare()
      guard(); check(); publication.dispatch()
      await fs.promises.mkdir(root)
      selected = folder(root)?.id
      if (!selected) changed()
      publication.verified?.('LIBRARY_DIRECTORY_VERIFIED')
    }
    guard(); check()
    const latest = await inspect(root)
    if (initial ? JSON.stringify(latest) !== JSON.stringify(initial) : latest.entries.length !== 0) changed()
    if (!stamp) {
      await publication.prepare()
      await createLibraryMarker(root,new Date(),() => {
        guard(); check()
        if (folder(root)?.version !== latest.version) changed()
        publication.dispatch()
      })
      guard(); check()
      stamp = libraryMarkerStamp(await checkedLibrary(root))
      publication.verified?.('LIBRARY_MARKER_VERIFIED')
    }
    check()
  } }
}
