import { describe, expect, it } from 'vitest'
import { ruleExtension, ruleSpec } from '../core/rule-extension'
import { CapabilityRegistry } from '../core/capability-registry'
import { ruleActions } from './rule-actions'

const literal = { from: '人工智慧', to: '人工智能', boundary: 'literal' }
const spec = { api: 1, id: 'ext-terms', name: '术语一致性', kind: 'terms', version: '1.0.0', configVersion: 2,
  rules: [literal,{ from: '人工智慧技术', to: '智能技术', boundary: 'literal' },{ from: 'colour', to: 'color', boundary: 'word' }] }
const source = '# 人工智慧\r\n\r\n😀人工智慧技术与人工智慧。\r\n\r\ncolour coloured 𠮷colour colour𠮷 colour.\r\n'
const open = (data = spec) => ruleActions(data,() => true,() => source,() => ({}))

describe('terms extension data and source contract', () => {
  it('migrates a copy and binds exact dependencies', () => {
    const legacy = { ...spec, configVersion: 1, rules: [{ from: literal.from, to: literal.to }] }
    expect(ruleExtension(legacy)).toEqual({ ...spec, rules: [literal] })
    expect(legacy.rules[0]).not.toHaveProperty('boundary')
    expect(ruleSpec(legacy).required).toEqual({ 'source-safety': '1.0.0' })
  })
  it.each([{ api: 2 },{ id: 'navigation' },{ id: 'ext-../x' },{ script: 'test' },{ version: '01.0.0' },{ configVersion: 3 },
    { rules: [literal,literal] },{ rules: [{ ...literal, to: '人工智慧技术' }] },{ rules: [{ ...literal, to: '[word]' }] },
    { rules: [{ ...literal, boundary: 'regex' }] },{ rules: [literal,{ ...literal, from: literal.to, to: 'AI' }] },{ rules: [] }])('rejects %j', bad => {
    expect(() => ruleExtension({ ...spec,...bad })).toThrow('INVALID_EXTENSION')
  })
  it('uses UTF-16 columns, longest match, Unicode word edges and exact CRLF edits', () => {
    const a = open(), hits = a.scan(source)
    expect(hits.map(h => h.row.before)).toEqual(['人工智慧技术','人工智慧','colour','colour'])
    expect(hits[0].row).toMatchObject({ line: 3, column: 3 })
    expect(a.plan(source,hits[3].row.match).next).toBe(source.replace('colour.','color.'))
    expect(() => a.plan(source+'!',hits[3].row.match)).toThrow('STALE_PLAN')
    expect(() => open({ ...spec, version: '1.0.1' }).plan(source,hits[0].row.match)).toThrow('STALE_PLAN')
  })
  it('excludes markup, block contents, custom captions and a whole-document substitution', () => {
    const a = ruleActions(spec,() => true,() => source,() => ({ figure: '插图' }))
    const body = ['---','name: colour','---','# colour','colour','===','~~~','colour','~~~','$$','colour','$$',
      '[colour](target)','    colour','插图 1 colour','图 2 colour','> colour','| colour |','- colour','<a>colour</a>'].join('\n')
    expect(a.scan(body)).toEqual([])
    expect(() => a.plan('colour',a.scan('colour')[0].row.match)).toThrow('PROTECTED_SOURCE')
    expect(() => a.scan('colour '.repeat(4097))).toThrow('LIMIT_EXCEEDED')
    expect(() => a.scan('a'.repeat(524289))).toThrow('LIMIT_EXCEEDED')
  })
  it('invalidates pages after a change and removes both actions on stop', () => {
    let current = 'colour '.repeat(105)
    const a = ruleActions(spec,() => true,() => current,() => ({})), reg = new CapabilityRegistry()
    const start = () => { const ctrl = new AbortController(); reg.bind(ruleSpec(spec),[a.check,a.fix],ctrl.signal); return ctrl }
    const first = start(), generation = reg.generation
    const query = (input: object) => reg.invoke('ext-terms.check',1,generation,{ ...input },() => true) as { next: number; snapshot: string }
    const { next, snapshot } = query({})
    expect(next).toBe(100)
    expect(query({ offset: next, snapshot })).toMatchObject({ total: 105, more: false })
    current += '!'
    expect(() => query({ offset: next, snapshot })).toThrow('STALE_PLAN')
    first.abort()
    expect(reg.discover(() => true).items).toHaveLength(0)
    start()
    expect(reg.discover(() => true).items).toHaveLength(2)
    expect(() => query({})).toThrow('STALE_PLAN')
  })
})
