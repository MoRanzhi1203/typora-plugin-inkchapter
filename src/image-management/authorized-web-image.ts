import { lookup } from 'dns'
import * as https from 'https'
import * as http from 'http'
import { isIPv4 } from 'net'
import { fetchRemoteImage } from './image-remote-fetch'
import { validateRemoteImageUrl } from './image-remote-url'
import { single } from './image-validation'

const blocked = ():never => { throw Error('WEB_IMAGE_UNAVAILABLE') }
function safe(raw:string) {
  if (raw.length > 2048 || /[\x00-\x20\\?#@]/.test(raw) || !validateRemoteImageUrl(raw).ok) return blocked()
  const url = new URL(raw), host = url.hostname
  if (url.port || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
    /(?:^|\.)(?:github\.com|githubusercontent\.com|githubassets\.com|internal|home|lan|onion)$/.test(host)) return blocked()
  return url
}

/** Only the local pairing dialog supplies exact origins. No client URL, credentials, redirect or query string. */
export function webGrant(input:string) {
  if (!input.trim() || input.length > 1024) return blocked()
  const entries = input.trim().split(/\s+/)
  if (entries.length > 8) return blocked()
  const origins = new Set(entries.map(raw=>{
    const url = safe(raw)
    if (raw !== url.origin && raw !== url.origin+'/') return blocked()
    return url.origin
  }))
  return (raw:string)=>{
    const url = safe(raw)
    return origins.has(url.origin) ? url.href : blocked()
  }
}

export function publicAddress(address:string) {
  if (!isIPv4(address) || !validateRemoteImageUrl('http://'+address+'/').ok) return false
  const [a,b,c] = address.split('.').map(Number)
  return a < 224 && !(a === 192 && (b === 0 && (c === 0 || c === 2) || b === 88 && c === 99)) &&
    !(a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)) && !(a === 203 && b === 0 && c === 113)
}

/** Resolve once, then connect to that literal address. Keep the authorized hostname for SNI and certificate verification. */
export async function fetchAuthorizedImage(raw:string,grant:ReturnType<typeof webGrant>,limit:number,signal:AbortSignal,check:()=>void) {
  const url = new URL(grant(raw))
  if (signal.aborted || !Number.isSafeInteger(limit) || limit <= 0 || limit > single) return blocked()
  check()
  const fetched = await fetchRemoteImage(()=>new Promise<Response>((resolve,reject)=>{
    let done = false, request:http.ClientRequest|undefined
    const finish = (body?:Response)=>{
      if (done) return
      done = true; clearTimeout(timer); signal.removeEventListener('abort',fail)
      if (body) resolve(body)
      else { request?.destroy(); reject(Error('WEB_IMAGE_UNAVAILABLE')) }
    }
    const fail = ()=>finish()
    const timer = setTimeout(fail,15000)
    signal.addEventListener('abort',fail,{ once:true })
    lookup(url.hostname,{ family:4,all:true },(error,addresses)=>{
      if (done) return
      try {
        if (error || signal.aborted || !addresses.length || addresses.some(a=>!publicAddress(a.address))) return fail()
        check()
        const secure = url.protocol === 'https:'
        const options = { hostname:addresses[0].address,port:secure ? 443 : 80,agent:false as const,path:url.pathname,
          method:'GET',headers:{ Host:url.hostname,Accept:'image/*','Accept-Encoding':'identity' } }
        request = secure ? https.request({ ...options,servername:url.hostname,rejectUnauthorized:true }) : http.request(options)
        request.on('error',fail)
        request.on('response',res=>{
          res.on('error',fail); res.on('aborted',fail)
          const mime = res.headers['content-type'] ?? ''
          if (res.statusCode !== 200 || !/^image\//i.test(mime) || Number(res.headers['content-length']) > limit ||
            (res.headers['content-encoding'] ?? 'identity') !== 'identity') return fail()
          const chunks:Uint8Array[] = []
          let size = 0
          res.on('data',(chunk:Buffer)=>{
            if (done || (size += chunk.length) > limit) return fail()
            chunks.push(new Uint8Array(chunk.buffer,chunk.byteOffset,chunk.byteLength))
          })
          res.on('end',()=>{
            if (done || !res.complete || !size) return fail()
            try { finish(new Response(new Uint8Array(Buffer.concat(chunks)),{ headers:{ 'Content-Type':mime } })) } catch { fail() }
          })
        })
        request.end()
      } catch { fail() }
    })
  }),url.href,limit,signal)
  check()
  if (signal.aborted || !fetched.ok) return blocked()
  return Buffer.from(fetched.bytes)
}
