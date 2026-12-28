import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parse as toml } from 'smol-toml'
import { parseTree,findNodeAtLocation } from 'jsonc-parser/lib/esm/main.js'
import { parseDocument } from 'yaml'
import { appendDshPatch,configuration,migrateInvitation } from '../../src/agent-bridge/agents.ts'

const fail=()=>{throw Error('CONFIG_CONFLICT')}
const check=value=>{if (!value) fail()}
const object=value=>!!value && typeof value==='object' && !Array.isArray(value)
const limit=1024*1024

// Discovery is advisory. Writes always require an explicit path in a reviewed request.
export function nativeConfigs(env=process.env,profile='web') {
  check(typeof profile==='string' && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(profile))
  const home=env.USERPROFILE
  const folder=(root,...parts)=>root && path.isAbsolute(root)?path.join(root,...parts):undefined
  return {
    codex:folder(env.CODEX_HOME||folder(home,'.codex'),'config.toml'),
    trae:folder(env.APPDATA,'Trae CN','User','mcp.json'),
    dsh:folder(env.DSH_HOME||folder(home,'.dsh'),'profiles',profile,'cordis.patch.yml'),
  }
}

function jsonConfig(raw) {
  const errors=[]
  const tree=parseTree(raw,errors,{disallowComments:true,allowTrailingComma:false})
  check(!errors.length && tree?.type==='object')
  function unique(node,depth) {
    check(depth<96)
    if (node.type==='object') {
      const names=node.children.map(child=>child.children[0].value)
      check(new Set(names).size===names.length)
    }
    for (const child of node.children??[]) unique(child,depth+1)
  }
  unique(tree,0)
  const servers=findNodeAtLocation(tree,['mcpServers'])
  check(!servers || servers.type==='object')
  // Never confuse an IDE's separate "servers" namespace with the Agent MCP registry.
  check(!findNodeAtLocation(tree,['servers','inkchapter']))
  const current=findNodeAtLocation(tree,['mcpServers','inkchapter'])
  return {current:current && JSON.parse(raw.slice(current.offset,current.offset+current.length)),insert(value,eol) {
    const parent=servers??tree
    const field=servers?{inkchapter:value}:{mcpServers:{inkchapter:value}}
    const pos=parent.offset+1
    const addition=JSON.stringify(field,null,2).slice(1,-2).replaceAll('\n',eol)
    return raw.slice(0,pos)+addition+(parent.children.length?',':eol)+raw.slice(pos)
  }}
}

function dshConfig(raw) {
  // Parse as data only. Never evaluate profile tags, scripts or aliases.
  const doc=parseDocument(raw,{uniqueKeys:true,strict:true,schema:'core'})
  check(!doc.errors.length)
  const rows=doc.toJS({maxAliasCount:0})
  if (rows===null && !raw.split(/\r?\n/).some(line=>line.trim() && !line.trimStart().startsWith('#'))) return
  check(Array.isArray(rows) && rows.every(object))
  const found=[]
  function visit(value,depth) {
    check(depth<80)
    if (!value || typeof value!=='object') return
    if (value.id==='mcp-inkchapter' || (value.name==='@deepseek-ai/dsh-mcp-client' && value.config?.serverName==='inkchapter')) found.push(value)
    for (const item of Object.values(value)) visit(item,depth+1)
  }
  visit(rows,0)
  check(found.length<=1)
  return found[0]
}

function tomlConfig(raw) {
  const data=toml(raw,{integersAsBigInt:'asNeeded'})
  check(!Object.hasOwn(data,'mcp_servers') || object(data.mcp_servers))
  return data.mcp_servers?.inkchapter
}

export function composeConfig(client,entry,instance,previous,cli=false) {
  try {
    const input=previous?.toString('utf8')??''
    check(!input.includes('\uFFFD') && !input.includes('\0'))
    const bom=input.startsWith('\uFEFF')?'\uFEFF':'',raw=input.slice(bom.length)
    const eol=raw.includes('\r\n')?'\r\n':'\n'
    const json=client==='trae' && !cli,dsh=client==='dsh'
    const read=text=>json?jsonConfig(text).current:dsh?dshConfig(text):tomlConfig(text)
    const source=json && !raw.trim()?'{}':raw
    const existing=read(source)
    const addition=configuration(client,entry,'--discover',instance,cli)
    const expected=read(addition)
    check(object(expected))
    const migration=existing!==undefined
    let next
    if (migration) next=migrateInvitation(client,entry,source,instance,cli)
    else if (json) next=jsonConfig(source).insert(expected,eol)+(raw.trim()?'':eol)
    else if (dsh) next=appendDshPatch(source,addition)
    else next=source+(source?eol:'')+addition.replaceAll('\n',eol)+eol
    check(isDeepStrictEqual(read(next),expected))
    next=bom+next
    check(Buffer.byteLength(next)<=limit)
    const format=json?'json':dsh?'yaml':'toml'
    const action=migration?'migrate':previous?'append':'create'
    const namespace=json?'mcpServers.inkchapter':dsh?'mcp-inkchapter':'mcp_servers.inkchapter'
    return {next,migration,preview:{action,format,namespace,backup:!!previous,
      priorBytes:previous?.length??0,nextBytes:Buffer.byteLength(next),lineEnding:eol==='\n'?'LF':'CRLF',bom:!!bom}}
  } catch {fail()}
}
