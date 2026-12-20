import { describe,it,expect,vi } from 'vitest'
import { generateKeyPairSync,sign } from 'crypto'
import { opaque } from './document'
import { instanceDigest,verifyInstance,type InstanceHello } from './instance-proof'
import { Sessions } from './session'
import { protocol } from './protocol'
import { configuration } from './agents'
import { windowConfig } from './window-routing'

function signer() {
  const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
  const pub=publicKey.export({type:'spki',format:'der'}).toString('base64')
  return (h:InstanceHello)=>{
    const payload='InkChapter/instance/v1:'+h.instance+':'+instanceDigest(h)
    const sig=sign('sha256',new TextEncoder().encode(payload),{key:privateKey,dsaEncoding:'ieee-p1363'})
    return pub+'.'+sig.toString('base64')
  }
}
const hello=()=>({host:opaque(),instance:opaque(),challenge:opaque(),label:'client',profile:'codex',version:'1.0'})
describe('instance authentication',()=>{
  it('keeps key identity across fresh challenges and separates new keys',()=>{
    const a=signer(),h=hello(),next=hello()
    const fp=verifyInstance(h,a(h))
    expect(fp).toMatch(/^[a-f0-9]{64}$/)
    expect(verifyInstance(next,a(next))).toBe(fp)
    expect(verifyInstance(h,signer()(h))).not.toBe(fp)
  })
  it.each(['challenge','host','instance','label','profile','version'])('binds the exact %s',field=>{
    const h=hello(),proof=signer()(h)
    expect(verifyInstance({...h,[field]:opaque()},proof)).toBeUndefined()
  })
  it.each(['skip','invalid','wrong-key','expired','old-challenge','unpaired','legacy','verified','replay'])('gates signed connections: %s',event=>{
    const h=hello(),id=opaque(),read=vi.fn(()=>({key:'sample.md',generation:1,revision:1,renderer:h.host,editor:{},markdown:'local'}))
    let response:any,time=0
    const close=vi.fn(),sessions=new Sessions({read,checking:()=>false,checked:()=>null},{send:(_,m)=>{response=m},close,update(){}},h.host,()=>time)
    let seq=0
    const send=(msg:Record<string,unknown>)=>{
      response=undefined
      sessions.receive(id,{protocol,requestId:opaque(),...(seq?{seq}:{}),...msg})
      seq++
      return response
    }
    const {label,profile,version,instance}=h
    const start=send({kind:'hello',label,profile,version,...(event==='legacy'?{}:{instance})})
    h.challenge=start.challenge
    if (event==='legacy') {
      expect(start.proof).toBeUndefined()
      expect(sessions.list()[0].fingerprint).toBeUndefined()
      return
    }
    expect(start.proof).toBe('instance-v1')
    if (event==='expired') time=31000
    const proof=signer()(h),another=signer()(h)
    const msg={kind:'authenticate',proof:event==='invalid'?'invalid':event==='wrong-key'?another.split('.')[0]+'.'+proof.split('.')[1]:proof}
    const auth=send(event==='skip'?{kind:'pair',challenge:h.challenge}:msg)
    if (['skip','invalid','wrong-key','expired'].includes(event)) {
      expect(auth.error.code).toBe(event==='expired'?'TIMEOUT':'AUTH_REQUIRED')
      expect(close).toHaveBeenCalled()
    } else {
      expect(auth.challenge).not.toBe(h.challenge)
      expect(auth.authenticated).toBe(true)
      expect(sessions.list()[0].fingerprint).toBe(verifyInstance(h,proof))
      expect(JSON.stringify(auth)).not.toContain('token')
      if (event==='verified') {
        send({kind:'pair',challenge:auth.challenge})
        expect(sessions.list()[0]).toMatchObject({pending:true,connected:false})
        return
      }
      if (event==='unpaired') expect(send({kind:'call',tool:'inkchapter_get_active_document',args:{},token:null}).error.code).toBe('AUTH_REQUIRED')
      if (event==='old-challenge') expect(send({kind:'pair',challenge:h.challenge}).error.code).toBe('AUTH_REQUIRED')
      if (event==='replay') expect(send(msg).error).toBeTruthy()
    }
    expect(read).not.toHaveBeenCalled()
  })
  it('takes one local instance option before window arguments, never from MCP fields',()=>{
    const {instance,host}=hello(),extra=opaque(),flag='--instance='+instance
    expect(configuration('codex','connector',host,instance)).toContain(flag)
    expect(windowConfig([host,'--codex',flag,'--window='+extra])).toEqual({routes:[host,extra],profile:'codex',instance})
    for (const bad of [[flag,flag],['--instance='],['--instance=../key'],['--window='+extra,flag]]) expect(()=>windowConfig([host,...bad])).toThrow()
  })
})
