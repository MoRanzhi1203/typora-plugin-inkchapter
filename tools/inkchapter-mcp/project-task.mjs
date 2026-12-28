import { createHash,randomBytes } from 'node:crypto'
import { identify } from '../../src/agent-bridge/agents.ts'
import { connectorVersion } from '../../src/agent-bridge/protocol.ts'
import { projectContext } from '../../src/agent-bridge/project-context.ts'
import { createNativeContext } from './native-context.mjs'

const methods=['status','start','heartbeat','wait','pause','resume','complete','cancel','fail']
export const taskTool={
  name:'inkchapter_project_task',
  description:'Dynamic trust only. Check status for native context without opening a document. Select a window first if several are online. Start with current:true or explicit absolute Markdown targets. Use heartbeat during long work. Release the edit lease before wait/pause. Resume only an unchanged checkpoint. Complete or cancel to release access. No action replays writes.',
  inputSchema:{type:'object',properties:{method:{type:'string',enum:methods},current:{type:'boolean'},
    targets:{type:'array',items:{type:'string',maxLength:1024},minItems:1,maxItems:16,uniqueItems:true}},
    required:['method'],additionalProperties:false},
}
export function validateTask(args) {
  if (!args || typeof args!=='object' || Array.isArray(args) || !methods.includes(args.method)) return false
  const keys=Object.keys(args).sort().join()
  if (args.method!=='start') return keys==='method'
  return keys==='current,method' && args.current===true || keys==='method,targets' &&
    Array.isArray(args.targets) && args.targets.length>0 && args.targets.length<=16 && args.targets.every(v=>typeof v==='string')
}

// Per-transport, per-window bindings. No conversation transcript or project catalogue.
export function projectTasks(server,windows,disconnect,connect,rpc,profile) {
  let previous
  let latest
  const invalidate=()=>{
    latest=undefined
    for (const slot of windows.slots) {
      if (slot.task) slot.task={state:'failed'}
      disconnect(slot.link,'DOC_NOT_AUTHORIZED')
    }
  }
  const native=createNativeContext(server,invalidate)
  const diagnostics=()=>{
    const client=server.getClientVersion()
    const clientVersion=/^\d[\w.+-]{0,63}$/.test(client?.version)?client.version:undefined
    return {transport:'stdio',connectorVersion,clientVersion,profile:profile??'dsh',
      rootsCapability:!!server.getClientCapabilities()?.roots,rootsStatus:native.availability()}
  }
  async function inspect(meta,signal,statusOnly=false) {
    const client=server.getClientVersion()
    const product=identify(client?.name||'',client?.version||'',profile).id
    if (!product && statusOnly) return {unrecognized:true}
    if (!product || product!==(profile??'dsh')) throw 'AUTH_REQUIRED'
    const thread=product==='codex'?meta?.threadId:undefined
    let conversation
    if (thread!==undefined) {
      if (typeof thread!=='string' || !/^[a-z0-9_-]{1,128}$/i.test(thread)) throw 'AUTH_REQUIRED'
      conversation=createHash('sha256').update(thread).digest('hex').slice(0,32)
    }
    // A client multiplexing threads must not inspect, stop or retarget another thread's task.
    if (windows.slots.some(slot=>slot.task?.context && slot.task.context.conversation!==conversation)) throw 'TASK_BUSY'
    const snapshot=await native.snapshot(product,signal)
    if (conversation) {
      snapshot.conversation=conversation
      if (!server.getClientCapabilities()?.roots) snapshot.workingDirectory=process.cwd()
    }
    if (product==='dsh' && !server.getClientCapabilities()?.roots) snapshot.workingDirectory=process.cwd()
    const key=JSON.stringify(snapshot)
    if (previous && previous!==key) invalidate()
    previous=key
    latest=snapshot
    return snapshot
  }
  function status(snapshot,slot) {
    // An independent protocol probe may observe transport health only.
    if (snapshot.unrecognized) return {...diagnostics(),state:'unbound',client:'unrecognized'}
    if (slot?.task?.state==='running' && slot.link?.expiresAt<=Date.now()) {
      slot.task={state:'failed'}
      disconnect(slot.link,'TIMEOUT')
    }
    return {...diagnostics(),client:snapshot.client,association:snapshot.association,generation:snapshot.generation,
      workspace:snapshot.workingDirectory?'process-directory':snapshot.source,rootCount:snapshot.roots.length,
      conversation:snapshot.conversation?'native-thread':'local',state:slot?.task?.state??'idle'}
  }
  async function control(slot,args,snapshot,signal) {
    if (snapshot!==latest || signal.aborted) throw 'CANCELLED'
    const method=args.method,task=slot.task
    if (method==='status') return status(snapshot,slot)
    if (['cancel','complete','fail'].includes(method)) {
      if (!task) throw 'AUTH_REQUIRED'
      slot.task=undefined
      disconnect(slot.link,'CANCELLED')
      return {...status(snapshot,slot),state:{cancel:'cancelled',complete:'completed',fail:'failed'}[method]}
    }
    if (method==='start' || method==='resume') {
      if (method==='start' && task && task.state!=='failed') throw 'TASK_BUSY'
      if (method==='resume' && (!['paused','waiting'].includes(task?.state) || !task.context?.checkpoint)) throw 'STALE_PLAN'
      const context=method==='resume'?task.context:projectContext({...snapshot,task:randomBytes(16).toString('hex'),
        targets:args.targets??[]},snapshot.client)
      disconnect(slot.link)
      const pending=slot.task={context,state:method==='resume'?'reconnecting':'pending'}
      try {
        await connect(slot,signal)
        if (slot.task!==pending || !slot.link?.token) throw 'DOC_NOT_AUTHORIZED'
        pending.state='running'
      } catch (err) {disconnect(slot.link);slot.task={state:'failed'};throw err}
    } else {
      if (task?.state!=='running' || !slot.link?.token) throw 'AUTH_REQUIRED'
      const link=slot.link,heartbeat=method==='heartbeat'
      const reply=await rpc(link,{kind:heartbeat?'renew':'checkpoint',token:link.token},signal)
      if (!reply.ok) throw reply.error?.code||'AUTH_REQUIRED'
      if (slot.task!==task || slot.link!==link) throw 'DOC_NOT_AUTHORIZED'
      if (heartbeat) {
        if (!Number.isSafeInteger(reply.expiresAt) || reply.expiresAt<link.expiresAt) throw 'PROTOCOL_UNSUPPORTED'
        link.expiresAt=reply.expiresAt
      } else {
        if (!/^[0-9a-f]{64}$/.test(reply.checkpoint)) throw 'PROTOCOL_UNSUPPORTED'
        task.context={...task.context,checkpoint:reply.checkpoint}
        task.state=method==='pause'?'paused':'waiting'
        disconnect(link)
      }
    }
    return status(snapshot,slot)
  }
  return {inspect,status,control,dispose:native.dispose,current:snapshot=>snapshot===latest}
}
