import { createHash } from 'node:crypto'
import { ruleExtension, ruleSpec } from '../src/core/rule-extension.ts'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function selectedRules(selected, data = []) {
  if (!Array.isArray(data) || data.length > 8) throw Error('扩展数量或格式无效。')
  const rules = data.map(ruleExtension).sort((a,b) => a.id < b.id ? -1 : a.id === b.id ? 0 : 1)
  if (rules.some((r,i) => !selected.includes(r.id) || r.id === rules[i-1]?.id) ||
      selected.some(id => id.startsWith('ext-') && !rules.some(r => r.id === id))) throw Error('扩展选择与清单不一致。')
  return rules
}

export function ruleReceipt(rules) {
  return rules.length ? { extensions: rules, extensionDigest: digest(rules) } : {}
}

/** The build digest is verified separately. Receipts can describe data, never entry points. */
export function inspectRules(index) {
  const rules = selectedRules(index.requested ?? index.modules.map(m => m.id),index.extensions)
  if (digest(rules) !== digest(index.extensions ?? []) || index.extensionDigest !== ruleReceipt(rules).extensionDigest ||
      index.modules.filter(m => m.id.startsWith('ext-')).length !== rules.length ||
      rules.some(r => digest(index.modules.find(m => m.id === r.id) ?? null) !== digest(ruleSpec(r)))) {
    throw Error('扩展版本、声明或依赖与安装清单不符。')
  }
  return rules
}
