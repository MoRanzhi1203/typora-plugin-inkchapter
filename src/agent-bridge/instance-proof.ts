import { createHash,createPublicKey,verify } from 'crypto'
import { protocol,idPattern } from './protocol.ts'

import type { ProjectContext } from './project-context'
export type InstanceHello = { host:string;challenge:string;instance:string;label:string;version:string;profile?:string;project?:ProjectContext }
export function instanceDigest(h:InstanceHello) {
  const fields=[protocol,h.host,h.challenge,h.instance,h.label,h.version,h.profile ?? '']
  if (h.project) fields.push('project/1',JSON.stringify(h.project))
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

/** A verified key is a local instance, never proof of a product name or permission to read a document. */
export function verifyInstance(h:InstanceHello,proof:unknown):string|undefined {
  if (![h.host,h.instance,h.challenge].every(value=>idPattern.test(value)) || typeof proof!=='string' || proof.length!==213) return
  try {
    const [spki,sig] = proof.split('.')
    const bytes = Buffer.from(spki,'base64'), signature = Buffer.from(sig,'base64')
    if (bytes.length!==91 || signature.length!==64 || bytes.toString('base64')+'.'+signature.toString('base64')!==proof) return
    const key = createPublicKey({key:bytes,format:'der',type:'spki'})
    if (key.asymmetricKeyType!=='ec' || key.asymmetricKeyDetails?.namedCurve!=='prime256v1' ||
        key.export({type:'spki',format:'der'}).toString('base64')!==spki) return
    const payload = 'InkChapter/instance/v1:'+h.instance+':'+instanceDigest(h)
    if (!verify('sha256',new TextEncoder().encode(payload),{key,dsaEncoding:'ieee-p1363'},Uint8Array.from(signature))) return
    return createHash('sha256').update(Uint8Array.from(bytes)).digest('hex')
  } catch { return }
}
