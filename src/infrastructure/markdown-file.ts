import { Buffer } from 'buffer'
import * as fs from 'fs'
import * as path from 'path'
import { sampleDisk } from './document-version-io'

/** One ordinary Markdown leaf, including on Windows. Never a device, stream, hidden config or shell target. */
export function markdownLeaf(name:string) {
  return !/[\uD800-\uDFFF]/u.test(name) && name.length <= 160 && name.normalize('NFC') === name && name.trim() === name &&
    !/^[.~-]|[\x00-\x1f\x7f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]|[. ]\./.test(name) &&
    !/^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?: *\.|$)/i.test(name) && /\.(?:md|markdown)$/i.test(name)
}

/** Shared by empty-workspace creation and scoped Save As. Once created, a failure
 * is uncertain: do not choose another name or remove an unverified destination. */
export function createExclusiveMarkdown(directory:string,name:string,bytes:Buffer=Buffer.alloc(0)) {
  if (!markdownLeaf(name)) return { ok:false as const,path:null,code:'ERROR' as const }
  const file = path.join(directory,name)
  let created = false
  try {
    const fd = fs.openSync(file,'wx')
    created = true
    let physical:string
    try {
      const st = fs.fstatSync(fd,{ bigint:true })
      if (!st.isFile() || st.nlink !== 1n) throw Error('UNSAFE_FILE')
      physical = [st.dev,st.ino,st.birthtimeNs].join(':')
      if (bytes.length) fs.writeFileSync(fd,new Uint8Array(bytes))
      fs.fsyncSync(fd)
    } finally { fs.closeSync(fd) }
    const result = sampleDisk(file)
    if (result.version.physical !== physical || !result.bytes.equals(new Uint8Array(bytes))) throw Error('UNVERIFIED_FILE')
    return { ok:true as const,path:file,code:'OK' as const,version:result.version }
  } catch (error) {
    const code:'UNKNOWN'|'EXISTS'|'ERROR' = created ? 'UNKNOWN' : (error as NodeJS.ErrnoException).code === 'EEXIST' ? 'EXISTS' : 'ERROR'
    return { ok:false as const,path:null,code } as const
  }
}
