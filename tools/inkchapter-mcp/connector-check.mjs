import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { connectorVersion } from '../../src/agent-bridge/protocol.ts'

// Never run a command read from a configuration file. No native identity, routing or host RPC.
export async function checkConnector(entry,client,instance) {
  if (!path.isAbsolute(entry) || !['codex','trae','dsh'].includes(client) || !/^[a-f0-9]{32}$/.test(instance)) throw Error('INVALID_SETUP')
  const args=[entry,'--discover',...(client==='dsh'?[]:['--'+client]),'--instance='+instance]
  const transport=new StdioClientTransport({command:process.execPath,args,stderr:'ignore',cwd:path.dirname(entry)})
  const sdk=new Client({name:'inkchapter-diagnostic',version:connectorVersion})
  const options={timeout:5000}
  let protocol,initialized=false,closed=false
  const send=transport.send.bind(transport)
  transport.send=async message=>{
    await send(message)
    if (message.method==='notifications/initialized') initialized=true
  }
  sdk.onclose=()=>{closed=true}
  try {
    transport.onmessage=message=>{
      if (message.result?.protocolVersion) protocol=message.result.protocolVersion
    }
    await sdk.connect(transport,options)
    const version=sdk.getServerVersion()
    if (!initialized || !protocol || version?.name!=='inkchapter' || version.version!==connectorVersion ||
        !sdk.getServerCapabilities()?.tools) throw Error()
    const name='inkchapter_project_task'
    const list=await sdk.listTools({},options)
    if (!list.tools.some(row=>row.name===name)) throw Error()
    const reply=await sdk.callTool({name,arguments:{method:'status'}},undefined,options)
    const result=JSON.parse(reply.content[0].text)
    if (reply.isError || result.ok!==true || result.data?.profile!==client || result.data.client!=='unrecognized' ||
        result.data.state!=='unbound' || result.data.transport!=='stdio') throw Error()
  } catch {throw Error('CONNECTOR_CHECK_FAILED')}
  finally {await sdk.close()}
  if (!closed) throw Error('CONNECTOR_CHECK_FAILED')
  return {client,protocol,initialized,listed:true,status:'unbound',closed,connectorVersion}
}
