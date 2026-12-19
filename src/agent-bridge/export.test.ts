import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { afterEach, expect, it, vi } from 'vitest'
import { editor } from 'typora'
import { exportPlan } from './export'
import type { TaskContext } from './tasks'
import { takePngDestination, withPngDestination } from '../infrastructure/export-destination'

const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllGlobals(); Reflect.deleteProperty(editor, 'export'); Reflect.deleteProperty(editor, 'localSettingBridge')
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
async function setup(format: 'html' | 'pdf') {
  const dir = mkdtempSync(join(tmpdir(), 'agent-export-')); dirs.push(dir)
  const original = join(dir, 'sample.md'); writeFileSync(original, 'original')
  const ctx = { check: vi.fn(), effect: vi.fn(), verified: vi.fn() } as unknown as TaskContext
  const plan = exportPlan(format, original, () => true)
  await plan.configure!('directory', 1, ctx)
  const preview = plan.preview().lines
  const host = { onExportSuccess: vi.fn(), exportToHTML: vi.fn() }
  Object.assign(editor, { export: host, localSettingBridge: { loadExportOption: () => ({}) } })
  return { plan, ctx, host, dir, original, preview, target: preview[1] }
}
it('never replaces a file introduced during rendering', async () => {
  const { plan, ctx, target, original, host } = await setup('html')
  host.exportToHTML.mockImplementation(() => { writeFileSync(target, 'other'); return '<html></html>' })
  await expect(plan.run(ctx)).rejects.toThrow('TARGET_UNSAFE')
  expect(readFileSync(target, 'utf8')).toBe('other')
  expect(readFileSync(original, 'utf8')).toBe('original')
  expect(ctx.verified).not.toHaveBeenCalled()
})
it('never counts a missing native callback as a successful PDF export', async () => {
  const { plan, ctx, preview, host, dir } = await setup('pdf')
  const native = vi.fn(), before = host.onExportSuccess
  vi.stubGlobal('window', { ClientCommand: { export: native } }); vi.useFakeTimers()
  const result = expect(plan.run(ctx)).rejects.toThrow('OUTCOME_UNKNOWN')
  await vi.advanceTimersByTimeAsync(91000); await result
  expect(native.mock.calls[0][0].path).toBe(preview[3])
  expect(host.onExportSuccess).toBe(before)
  expect(ctx.verified).not.toHaveBeenCalled()
  expect(readdirSync(dir)).toHaveLength(2)
})
it('does not redirect an unrelated or subsequent PNG export', () => {
  const options = {}, target = () => 'reviewed'
  const release = withPngDestination(options, target)
  expect(takePngDestination({})).toBeUndefined()
  expect(takePngDestination(options)).toBe(target)
  expect(takePngDestination(options)).toBeUndefined()
  release()
})
