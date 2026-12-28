/** Product names are setup hints. A live peer is established only by the broker handshake. */
export const agents = {
  codex: { name: 'Codex', config: 'config.toml', client: /^(?:codex|codex-mcp-client)$/i },
  trae: { name: 'TRAE CLI', config: '.trae/mcp.json', client: /^(?:traecli|traex|trae)(?:-mcp-client)?$/i },
  ide: { name: 'TRAE IDE', config: '.trae/mcp.json · 待验证', client: /^trae[ -](?:ide|cn)$/i },
  dsh: { name: 'DSH', config: 'cordis.patch.yml', client: /^dsh-mcp-client$/i },
} as const
export type AgentId = keyof typeof agents
export const agentIds = Object.keys(agents) as AgentId[]
export function identify(label: string, version: string, profile?: 'codex' | 'trae') {
  // Both CLIs announce codex-mcp-client. Never infer a product from its version.
  const product = agentIds.find(key => agents[key].client.test(label))
  const id = /^codex-mcp-client$/i.test(label) ? profile : product === 'ide' && profile === 'trae' ? 'trae' : product
  return { id, name: product === 'ide' ? agents.ide.name : id ? agents[id].name : label, label, version: version || '未提供' }
}
export function configuration(id: AgentId, entry: string, route: string, instance?:string, toml=false) {
  const args = [entry, route]
  if (id === 'trae' || id === 'codex') args.push('--' + id)
  if (instance!==undefined) {
    if (!/^[a-f0-9]{32}$/.test(instance)) throw Error('Invalid instance')
    args.push('--instance='+instance)
  }
  if (id === 'ide' || id === 'trae' && !toml) return JSON.stringify({ mcpServers: { inkchapter: { command: 'node', args } } }, null, 2)
  if (id === 'dsh') return [
    '- insert:', '    - id: mcp-inkchapter', "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:', '        serverName: inkchapter', '        transport: stdio', '        command: node',
    '        args: ' + JSON.stringify(args), '        toolCallTimeoutMs: 65000',
    '        failOnStartupError: true', '        reconnect: { enabled: false }',
  ].join('\n')
  return ['[mcp_servers.inkchapter]', 'command = "node"', 'args = ' + JSON.stringify(args), 'enabled = true', 'tool_timeout_sec = 65'].join('\n')
}

/** Ordinary project trust tables are not existing MCP bindings. */
export function hasInvitationReference(client:AgentId,prior:string) {
  if (client!=='codex' || /(?:'''|""")/.test(prior)) return /inkchapter/i.test(prior)
  const projectTable=/^[ \t]*\[projects\.(?:"(?:[^"\\]|\\.)*"|'[^']*')\][ \t]*(?:#.*)?$/
  return prior.split(/\r?\n/).some(line=>!projectTable.test(line) && /inkchapter/i.test(line))
}

/** Cordis accepts a literal empty sequence. Keep comments and replace only its empty root. */
export function appendDshPatch(prior:string,addition:string) {
  const newline=prior.includes('\r\n')?'\r\n':'\n'
  const lines=prior.split(/\r?\n/)
  const active=lines.filter(line=>line.trim() && !line.trimStart().startsWith('#'))
  const empty=active.length===1 && /^[ \t]*\[[ \t]*\][ \t]*(?:#.*)?$/.test(active[0])
  if (!empty && prior && (!/^\s*- /m.test(prior) || /^\.\.\./m.test(prior))) throw Error('INVALID_SETUP')
  const prefix=empty ? lines.map(line=>line===active[0]?line.replace(/\[[ \t]*\]/,''):line).join(newline) : prior
  return prefix+(prefix?newline:'')+addition.replaceAll('\n',newline)+newline
}

/** Only replace an exact legacy stanza emitted by this installation. No trust is imported. */
export function migrateInvitation(client:AgentId,entry:string,prior:string,instance:string,toml=false) {
  const fail=():never=>{throw Error('CONFIG_CONFLICT')}
  const newline=prior.includes('\r\n')?'\r\n':'\n'
  const json=client==='trae' && !toml
  const key=client==='dsh'?/^    - id: mcp-inkchapter\r?$/gm:json?/^    "inkchapter": \{\r?$/gm:/^\[mcp_servers\.inkchapter\]\r?$/gm
  const matches=[...prior.matchAll(key)]
  if (matches.length!==1 || /(?:'''|""")/.test(prior)) return fail()
  const start=matches[0].index!-(client==='dsh'?'- insert:'.length+newline.length:0)
  const section=prior.slice(start),args=section.match(/(?:args = |args: |"args": )(\[[^\]]*\])/s)
  if (!args || start<0) return fail()
  const a=JSON.parse(args[1])
  if (!Array.isArray(a) || a[0]!==entry || typeof a[1]!=='string' || !/^[a-f0-9]{32}$/.test(a[1])) return fail()
  const old=a.at(-1)?.startsWith('--instance=')?a.at(-1).slice(11):undefined
  const stanza=(route:string,id?:string)=>{
    const text=configuration(client,entry,route,id,toml)
    return (json?text.split('\n').slice(2,-2).join('\n'):text).replaceAll('\n',newline)
  }
  const original=stanza(a[1],old),rest=section.slice(original.length)
  if (!section.startsWith(original) || /inkchapter/i.test(prior.slice(0,start)+rest)) return fail()
  if (json) {
    if (!JSON.parse(prior)?.mcpServers?.inkchapter || !/^\s*[,}]/.test(rest)) return fail()
  } else if (client==='dsh' ? !/^(?:\s*$|\r?\n(?:\r?\n)*- )/.test(rest) : !/^(?:\s*$|\r?\n(?:\r?\n)*\[)/.test(rest)) return fail()
  return prior.slice(0,start)+stanza('--discover',instance)+rest
}
