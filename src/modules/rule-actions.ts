import { createHash } from 'crypto'
import { CapabilityError, type Binding } from '../core/capability-registry'
import { object } from '../core/contract-schema'
import { factPages, index } from '../core/fact-pages'
import { ruleExtension } from '../core/rule-extension'
import { proseRows } from '../infrastructure/prose-boundaries'
import { applySourcePatches } from '../infrastructure/source-patches'
import { preservesLiterals } from '../infrastructure/document-source-transaction'

const term = { type: 'string', minLength: 1, maxLength: 64 } as const
const handle = { type: 'string', minLength: 64, maxLength: 64 } as const
const finding = object({ match: handle, line: index, column: index, before: term, after: term })
const patch = object({ start: index, end: index, before: term, after: term })
const word = /[\p{L}\p{N}\p{M}_]/u
const sha = (data: string) => createHash('sha256').update(data,'utf16le').digest('hex')
type Prefixes = Parameters<typeof proseRows>[1]

/** Rules never receive a file API, executable callbacks, a pattern language or client-supplied patches. */
export function ruleActions(input: unknown, ready: () => boolean, read: () => string, prefixes: () => Prefixes) {
  const spec = ruleExtension(input)
  const rules = [...spec.rules].sort((a,b) => b.from.length - a.from.length)
  const byFirst = new Map<string,typeof rules>()
  for (const rule of rules) {
    const key = rule.from[0]
    if (!byFirst.has(key)) byFirst.set(key,[])
    byFirst.get(key)!.push(rule)
  }
  function scan(markdown: string) {
    if (markdown.length > 512 * 1024) throw new CapabilityError('LIMIT_EXCEEDED')
    const config = prefixes(), rows = proseRows(markdown,config), key = sha(JSON.stringify([spec,config,markdown]))
    const hits = []
    for (let i = 0; i < rows.lines.length; i++) {
      const line = rows.lines[i]
      if (!line || !rows.editable(i)) continue
      for (let j = 0; j < line.length; j++) {
        const options = byFirst.get(line[j])
        if (!options) continue
        const rule = options.find(({from,boundary}) => {
          if (!line.startsWith(from,j)) return false
          if (boundary === 'literal') return true
          const before = Array.from(line.slice(Math.max(0,j-2),j)).at(-1) ?? ''
          const after = Array.from(line.slice(j+from.length,j+from.length+2))[0] ?? ''
          return !word.test(before) && !word.test(after)
        })
        if (!rule) continue
        const start = rows.starts[i] + j, end = start + rule.from.length
        const change = { start, end, before: rule.from, after: rule.to }
        const match = sha(key + ':' + start + ':' + end)
        hits.push({ change, row: { match, line: i + 1, column: j + 1, before: rule.from, after: rule.to } })
        if (hits.length > 4096) throw new CapabilityError('LIMIT_EXCEEDED')
        j += rule.from.length - 1
      }
    }
    return hits
  }
  function plan(markdown: string, match: string) {
    const hit = scan(markdown).find(h => h.row.match === match)
    if (!hit) throw new CapabilityError('STALE_PLAN')
    const p = hit.change, next = applySourcePatches(markdown,[p])
    if (!markdown.slice(0,p.start).trim() && !markdown.slice(p.end).trim() ||
        !proseRows(next,prefixes()).allows(p.start,p.start + p.after.length) || !preservesLiterals(markdown,next)) {
      throw new CapabilityError('PROTECTED_SOURCE')
    }
    return { patch: p, next }
  }
  const check = factPages(spec.id + '.check',spec.name + ' · 检查','检查普通正文中的术语，行列从 1 开始，列按 UTF-16 计算。',
    finding,ready,() => scan(read()).map(hit => hit.row))
  const fix: Binding = {
    contract: { id: spec.id + '.fix', title: spec.name + ' · 修正一处', description: '使用同一版本检查结果中的 match 生成单处修复预案。',
      schemaVersion: 1, inputSchema: object({ match: handle }), target: 'document', permissions: ['document.write'],
      outputSchema: object({ summary: { type: 'string', maxLength: 96 }, patches: { type: 'array', minItems: 1, maxItems: 1, items: patch } }),
      effect: 'buffer-write', editOwnership: 'document-exclusive', idempotency: 'none', preview: true, rollback: 'undo' },
    ready, execute(input,source) {
      if (!source) throw new CapabilityError('PERMISSION_DENIED')
      return { summary: spec.name + ' · 修正一处', patches: [plan(source.markdown,String(input.match)).patch] }
    },
  }
  return { spec, scan, plan, check, fix }
}
