import { generateKeyPairSync,sign } from 'crypto'
import { opaque,type SourcePort } from './document'
import { instanceDigest,type InstanceHello } from './instance-proof'
import { Sessions } from './session'
import type { ClientTrust } from './client-trust'
import { protocol } from './protocol'
import type { ProjectContext } from './project-context'

export function signer() {
  const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
  const pub=publicKey.export({type:'spki',format:'der'}).toString('base64')
  return (h:InstanceHello)=>{
    const payload='InkChapter/instance/v1:'+h.instance+':'+instanceDigest(h)
    const sig=sign('sha256',new TextEncoder().encode(payload),{key:privateKey,dsaEncoding:'ieee-p1363'})
    return pub+'.'+sig.toString('base64')
  }
}

export function signedSession(file:string,trust?:ClientTrust,signKey=signer(),clock?:()=>number) {
  const host=opaque(),instance=opaque(),sign=signKey,sent=new Map<string,any>()
  let now=100
  const live={key:file,renderer:host,editor:{},generation:1,revision:1,markdown:'# Sample'}
  const source:SourcePort={read:()=>({...live}),checked:()=>null,checking:()=>false,inputClear:async()=>true,
    lockEditor:()=>({current:()=>true,release:()=>{}}),writer:{identity:()=>['file','physical'],baseline:()=>'',clean:()=>true,commit(){throw Error('unexpected write')}}}
  const sessions=new Sessions(source,{trust,send:(id,m)=>sent.set(id,m),close(){},update(){},reserve:(_,__,cb)=>cb(true),release(){}},host,clock??(()=>now))
  function pair(options:{key?:ReturnType<typeof signer>;label?:string;legacy?:boolean;inbox?:boolean;direct?:boolean;project?:ProjectContext;profile?:'codex'|'trae'}={}) {
    const id=opaque(),label=options.label??'client',version='1.0',profile=options.profile??'codex',project=options.project
    let seq=0
    const send=(msg:object)=>{
      sent.delete(id)
      sessions.receive(id,{protocol,requestId:opaque(),...(seq?{seq}:{}),...msg})
      seq++
      return sent.get(id)
    }
    let {challenge}=send({kind:'hello',label,version,profile,...(project&&{project}),...(!options.legacy&&{instance})})
    if (!options.legacy) {
      const proof=(options.key??sign)({host,instance,challenge,label,version,profile,project})
      challenge=send({kind:'authenticate',proof}).challenge
    }
    send(options.direct?{kind:'resume',challenge}:{kind:'pair',challenge,inbox:!!options.inbox})
    const call=(tool:string,token:string,args={})=>send({kind:'call',tool:'inkchapter_'+tool,token,args})
    return {id,reply:()=>sent.get(id),call,send}
  }
  return {sessions,pair,live,source,advance:(ms:number)=>{now+=ms}}
}
