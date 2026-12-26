import { expect, it, vi } from 'vitest'
import { bindSkill, exportSkill } from './portable-workflow'
import { workflow } from './workflow'
import { WorkflowRun, type WorkflowPort } from './workflow-run'

const read = { id: 'scan', action: 'ext-terms.check', schemaVersion: 1, input: {} }
const fix = { id: 'fix', action: 'ext-terms.fix', schemaVersion: 1, input: {}, from: 'scan', when: { step: 'scan', count: 'positive' } }
const save = { id: 'save', action: 'document.save', schemaVersion: 1, input: {} }
const recipe = (...steps: unknown[]) => ({ schema: 1, steps })
it('exports private selectors as typed slots and restores references without executing', () => {
  const original = recipe({ ...read, parallel:'mygroup' },fix,
    { id:'private', action:'template.apply', schemaVersion:1, input:{ name:'private',revision:'c'.repeat(64) } },
    { id:'code', action:'code.copy', schemaVersion:2, input:{index:734} })
  const skill = exportSkill(original)
  expect(JSON.stringify(skill)).not.toMatch(/ext-terms|scan|mygroup|private|cccc|734/)
  const bindings = { '@extension1':'ext-local', '@template2':{ name:'paper',revision:'a'.repeat(64) }, '@target3':{index:5} }
  const result = bindSkill({skill,bindings})
  expect(result.steps[0]).toMatchObject({ id:'step1',parallel:'group1',action:'ext-local.check' })
  expect(result.steps[1]).toMatchObject({ from:'step1',when:{ step:'step1',count:'positive' },action:'ext-local.fix' })
  expect(result.steps[2].input).toEqual(bindings['@template2'])
  expect(result.steps[3].input).toEqual({index:5})
  expect(exportSkill(result)).toEqual(skill)
  for (const bad of [{}, { ...bindings,other:'unused' }, { ...bindings,'@extension1':'../../run' },
    { ...bindings,'@template2':{name:'paper'} },{ ...bindings,'@target3':{index:5,path:'file'} }]) {
    expect(() => bindSkill({skill,bindings:bad})).toThrow()
  }
  expect(() => bindSkill({skill:original,bindings:{}})).toThrow()
  expect(() => bindSkill({skill:recipe({...save,input:{shell:'run'}}),bindings:{}})).toThrow()
  expect(() => bindSkill({skill:recipe({...save,action:'@extension1.exec'}),bindings:{'@extension1':'ext-a'}})).toThrow()
})

const ok = { status: 'VERIFIED', count: 1 }
const port = (invoke: WorkflowPort['invoke']): WorkflowPort => ({ invoke, check() {}, failure: e => (e as Error).message })

it('rejects arbitrary commands, output paths, unknown fields, unbounded repeats and ambiguous dependencies', () => {
  for (const invalid of [recipe(),recipe({ ...read, action: 'execute' }),recipe({ ...read, input: { path: 'other' } }),
    recipe({ ...read, onFailure: 'retry' }),recipe({ ...save, repeat: 2 }),recipe({ ...read, repeat: 9 }),
    recipe({ ...save, parallel: 'reads' }),recipe(fix,read),recipe(read,read),recipe(read,{ ...fix, action: 'ext-other.fix' }),
    recipe({ ...read, parallel: 'group' },{ ...read, id: 'other', parallel: 'group', when: fix.when }),
    recipe({ ...fix, schemaVersion: 2 }),recipe({ ...save, ownerEpoch: 'test' }),recipe({ ...read, action: 'constructor' })]) {
    expect(() => workflow(invalid)).toThrow()
  }
})
it('pins image layout to the planned source and never persists names or destinations', () => {
  const style = { id: 'resize', action: 'image.style', schemaVersion: 1, input: { index: 0, line: 2, width: '70%' } }
  expect(workflow(recipe(style,save)).steps).toEqual([style,save])
  for (const invalid of [recipe(read,fix,style),recipe({ ...style, input: { ...style.input, src: 'x' } }),
    recipe({ ...style, input: { ...style.input, width: '200%' } }),recipe({ ...style, action: 'figure.caption', input: { name: 'text' } })])
    expect(() => workflow(invalid)).toThrow()
})
it('limits automated resources to local transformations and non-overwriting exports', () => {
  const png = { ...read, action: 'export.png', input: { target: 'document-directory', overwrite: false } }
  for (const definition of [recipe(png,{ ...png, id: 'again' }),recipe({ ...png, input: { ...png.input, overwrite: true } }),
    recipe({ ...png, input: { ...png.input, path: 'output' } }),recipe({ ...png, action: 'export.exe' }),
    ...['upload','absolute','download','migrate'].map(mode => recipe({ ...read, action: 'image.convert', input: { mode, selection: 'allLocal' } }))]) {
    expect(() => workflow(definition)).toThrow()
  }
})
it('binds only typed handles, pins the input and never exposes intermediate results', async () => {
  const definition = recipe(read,fix,save), handle = { match: 'private-value' }
  const invoke = vi.fn<WorkflowPort['invoke']>(async (step,output) => {
    if (step.id === 'scan') return { ...ok, output: handle, secret: 'private-value' }
    if (step.id === 'fix') expect(output).toEqual(handle)
    return ok
  })
  const run = new WorkflowRun(definition,port(invoke))
  definition.steps.length = 0
  const result = await run.start()
  expect(result.status).toBe('COMPLETED')
  expect(JSON.stringify(result)).not.toContain('private-value')
  await run.start()
  expect(invoke).toHaveBeenCalledTimes(3)
})
it('executes an explicit read group concurrently, skips empty repairs and bounds repetitions', async () => {
  let active = 0, peak = 0
  const invoke = vi.fn<WorkflowPort['invoke']>(async () => {
    active++; peak = Math.max(peak,active)
    await Promise.resolve(); active--
    return { ...ok, count: 0 }
  })
  const run = new WorkflowRun(recipe({ ...read, parallel: 'facts' },{ ...read, id: 'other', parallel: 'facts' },fix,
    { ...read, id: 'last', repeat: 2 }),port(invoke))
  const result = await run.start()
  expect(peak).toBe(2)
  expect(result.steps[2].status).toBe('SKIPPED')
  expect(invoke).toHaveBeenCalledTimes(4)
})
it('cancels at the next boundary without claiming rollback of a committed write', async () => {
  const run: WorkflowRun = new WorkflowRun(recipe(save,read),port(async () => { run.cancel(); return ok }))
  expect(await run.start()).toMatchObject({ status: 'CANCELLED', steps: [{ completed: 1 },{ status: 'NOT_STARTED' }] })
})
it.each(['PERMISSION_DENIED','STALE_SOURCE','OUTCOME_UNKNOWN'])('never continues on %s even with a permissive read policy', async reason => {
  const run = new WorkflowRun(recipe({ ...read, onFailure: 'continue' },save),port(async () => { throw Error(reason) }))
  expect(await run.start()).toMatchObject({ reason, status: reason === 'OUTCOME_UNKNOWN' ? 'UNCERTAIN' : 'FAILED',
    steps: [{ completed: 0 },{ status: 'NOT_STARTED' }] })
})
it('never passes a handle from an incomplete repeat to a conditional write', async () => {
  const invoke = vi.fn<WorkflowPort['invoke']>().mockResolvedValueOnce({ ...ok, output: { match: 'old' } })
    .mockRejectedValueOnce(Error('CAPABILITY_UNAVAILABLE'))
  const run = new WorkflowRun(recipe({ ...read, repeat: 2, onFailure: 'continue' },fix),port(invoke))
  expect(await run.start()).toMatchObject({ status: 'PARTIAL', steps: [{ completed: 1, status: 'FAILED' },{ status: 'SKIPPED' }] })
  expect(invoke).toHaveBeenCalledTimes(2)
})
it('retains failures of optional reads in a partial receipt', async () => {
  const run = new WorkflowRun(recipe({ ...read, onFailure: 'continue' },{ ...read, id: 'last' }),port(async step => {
    if (step.id === 'scan') throw Error('CAPABILITY_UNAVAILABLE')
    return ok
  }))
  expect(await run.start()).toMatchObject({ status: 'PARTIAL', steps: [{ reason: 'CAPABILITY_UNAVAILABLE' },{ completed: 1 }] })
})
