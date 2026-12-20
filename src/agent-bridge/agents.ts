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
  const id = /^codex-mcp-client$/i.test(label) ? profile : agentIds.find(key => agents[key].client.test(label))
  return { id, name: id ? agents[id].name : label, label, version: version || '未提供' }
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
