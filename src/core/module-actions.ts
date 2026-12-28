import type { Binding, CapabilityRegistry, Contract } from './capability-registry'
import { object, type Field } from './contract-schema'
import type { ModuleManager } from './module-manager'

const key = { type: 'string', minLength: 1, maxLength: 96 } as const
const flag = { type: 'boolean' } as const
const array = (items: Field) => ({ type: 'array', items, maxItems: 256 } as const)
const keys = array(key)
const summary = { id: key, name: key, version: key, core: key, required: keys, optional: keys, missingHost: keys,
  runtime: key, state: key, installed: flag }
const one = object({ id: key })
const contract = (id: string, title: string, description: string, inputSchema: Contract['inputSchema'],
  outputSchema: Contract['outputSchema']): Contract => ({ id, title, description, inputSchema, outputSchema,
  permissions: ['module.inspect'], target: 'installation', effect: 'read', editOwnership: 'none',
  schemaVersion: 1, preview: false, rollback: 'none', idempotency: 'read-only' })
export const moduleContracts = [
  contract('module.catalog','查看模块目录','本窗口装配与可选模块。BUNDLED 表示随整包提供，未独立验证运行状态。',
    object(),object({ assembly: key, items: array(object(summary)) })),
  contract('module.state','查看模块状态','版本、实际装配、依赖版本、声明服务与已注册动作的就绪情况。',one,
    object({ ...summary, kind: key, recovery: key, settings: keys, probe: key,
      provides: keys, activation: key, requires: array(object({ id: key, version: key })),
      actions: array(object({ id: key, available: flag })) })),
  contract('module.dependencies','分析模块依赖','必需与可选依赖、正反闭包、缺失项和停用影响。顺序含目标本身。',one,
    object({ id: key, required: keys, optional: keys, requiredBy: keys, optionalFor: keys, installOrder: keys,
      missing: keys, disableOrder: keys, enabledDependents: keys })),
  contract('module.preview','预览启停影响','仅计算启停顺序、忙碌项、断连或重启要求，不授予执行权。',
    object({ id: key, enable: flag }),object({ id: key, enable: flag, steps: keys, busy: keys, reason: key,
      restartRequired: flag, generation: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } })),
]
export function bindModuleQueries(actions: CapabilityRegistry, manager: ModuleManager, version: string) {
  const run: Record<string, Binding['execute']> = {
    'module.catalog': () => manager.list(),
    'module.state': input => manager.state(String(input.id)),
    'module.dependencies': input => manager.dependencies(String(input.id)),
    'module.preview': input => manager.plan(String(input.id),input.enable === true),
  }
  const lifetime = new AbortController()
  actions.bind({ id: 'core', version, required: {} },moduleContracts.map(contract => ({
    contract, ready: () => true, execute: run[contract.id],
  })),lifetime.signal)
  return () => lifetime.abort()
}
