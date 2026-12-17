// @vitest-environment jsdom
import * as path from 'path'
import { deflateSync, inflateSync } from 'zlib'
import { expect, it, vi } from 'vitest'
import { bindPngCapture, captureSlices, captureSnapshot, stitchPng } from './png-capture'

const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
function crc32(bytes: Buffer) {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}
function chunk(type: string, data: Buffer) {
  const name = Buffer.from(type), result = Buffer.alloc(12 + data.length)
  result.writeUInt32BE(data.length); name.copy(result as never, 4); data.copy(result as never, 8)
  result.writeUInt32BE(crc32(Buffer.concat([name, data] as never)), 8 + data.length)
  return result
}
function rgbaPng(width: number, rows: number[][], filter = 0) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width); header.writeUInt32BE(rows.length, 4); header[8] = 8; header[9] = 6
  const pixels = Buffer.concat(rows.map(row => Buffer.from([filter, ...row])) as never)
  return Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', deflateSync(pixels as never)),
    chunk('IEND', Buffer.alloc(0))] as never)
}

function inflateRows(output: Buffer) {
  let offset = 8
  const data: Buffer[] = []
  while (offset < output.length) {
    const length = output.readUInt32BE(offset)
    if (output.toString('ascii', offset + 4, offset + 8) === 'IDAT') data.push(output.subarray(offset + 8, offset + 8 + length))
    offset += 12 + length
  }
  return inflateSync(Buffer.concat(data as never) as never)
}

it('covers every row exactly once and clips the last stripe in document coordinates', () => {
  expect(captureSlices(2400, 2314)).toEqual([{ y: 0, height: 2314 }])
  const slices = captureSlices(3600, 31371)
  expect(slices.length).toBeGreaterThan(2)
  let end = 0
  for (const part of slices) {
    expect(part.y).toBe(end)
    expect(part.height * 3600).toBeLessThanOrEqual(24000000)
    end += part.height
  }
  expect(end).toBe(31371)
  expect(() => captureSlices(4000, 9999999)).toThrow()
})

it('keeps both ends of each 3x stripe on integer CSS coordinates', () => {
  for (const width of [2400, 4110, 4800]) {
    const stripes = captureSlices(width, 22503, 3)
    expect(stripes.every(s => s.y % 3 === 0 && s.height % 3 === 0)).toBe(true)
    expect(stripes.reduce((sum, s) => sum + s.height, 0)).toBe(22503)
  }
  expect(() => captureSlices(4800, 8011, 3)).toThrow()
})

it('stitches screenshot rows without browser canvas callbacks', async () => {
  const first = rgbaPng(1, [[255, 0, 0, 255]])
  const second = rgbaPng(1, [[0, 255, 0, 255], [0, 0, 255, 255]])
  const output = await stitchPng([
    {width: 1, height: 1, bytes: first},
    {width: 1, height: 2, bytes: second},
  ])
  expect(output.readUInt32BE(16)).toBe(1)
  expect(output.readUInt32BE(20)).toBe(3)
  expect(inflateRows(output)).toEqual(Buffer.from([
    0, 255, 0, 0, 255,
    0, 0, 255, 0, 255,
    0, 0, 0, 255, 255,
  ]))
})

it('rejects truncated, corrupted or invalid filtered stripes even with matching dimensions', async () => {
  const bytes = rgbaPng(1, [[20, 40, 60, 255]])
  const corrupt = Buffer.from(bytes as never)
  corrupt[corrupt.length - 13] ^= 1 // IDAT checksum only; compressed pixels still inflate.
  for (const bad of [bytes.subarray(0, -12), corrupt, rgbaPng(1, [[20, 40, 60, 255]], 5)]) {
    await expect(stitchPng([{ width: 1, height: 1, bytes: bad }])).rejects.toThrow(/PNG/)
  }
})

it('rejects a bad later stripe without publishing any partial stream', async () => {
  const bytes = rgbaPng(1, [[20, 40, 60, 255]])
  const first = { width: 1, height: 1, bytes }
  await expect(stitchPng([first, { ...first, bytes: bytes.subarray(0, -12) }])).rejects.toThrow(/PNG/)
  const wider = rgbaPng(2, [[20, 40, 60, 255, 1, 2, 3, 255]])
  await expect(stitchPng([first, { ...first, width: 2, bytes: wider }])).rejects.toThrow(/格式不一致/)
})

it.each([2, 3, 4])('keeps the first row of a new stripe independent of the preceding pixels (filter %i)', async filter => {
  const first = [251, 101, 91, 255, 77, 88, 99, 255]
  const next = [10, 20, 30, 255, 80, 90, 100, 255]
  const encoded = next.map((v, i) => i < 4 || filter === 2 ? v : v - Math.floor(next[i - 4] / (filter === 3 ? 2 : 1)))
  const output = await stitchPng([rgbaPng(2, [first]), rgbaPng(2, [encoded], filter)].map(bytes => ({ width: 2, height: 1, bytes })))
  const rows = inflateRows(output)
  const row = Array.from(rows.subarray(9))
  const kind = row.shift()
  expect([0, 1]).toContain(kind)
  if (kind === 1) for (let i = 4; i < row.length; i++) row[i] = (row[i] + row[i - 4]) & 255
  expect(row).toEqual(next)
})

it('rejects a changed layout or a clipped screenshot instead of publishing a corrupted file', async () => {
  const geometry = { width: 2400, height: 2314 }
  const read = async () => geometry
  await expect(captureSnapshot(2400, read, async () => ({ width: 2400, height: 1500, bytes: Buffer.alloc(0) }))).rejects.toThrow()
  await expect(captureSnapshot(2400, read, async () => {
    geometry.height++
    return { width: 2400, height: 2314, bytes: Buffer.from('changed') }
  })).rejects.toThrow()
})

it.each(['revision', 'generation'] as const)('stops before collecting a different buffer with identical text: %s', async change => {
  const state = { key: 'report.md', markdown: 'same text', revision: 1, generation: 2 }
  const api = { exportToImage: async (_: Record<string, unknown>) => {},
    showExportDialog: vi.fn(async () => { state[change]++; return 'unused-output-guard.png' }),
    recordLastExport: vi.fn(),
    exportToHTML: vi.fn(async (): Promise<string> => { throw Error('unexpected export') }), onExportSuccess: vi.fn() }
  const dispose = bindPngCapture(api, () => ({ ...state }), vi.fn())
  try {
    await api.exportToImage({ inkchapterSnapshot: true })
    expect(api.exportToHTML).not.toHaveBeenCalled()
    expect(api.onExportSuccess).not.toHaveBeenCalled()
  } finally { dispose() }
})

it('uses an owned PNG picker when the host only forwards exportToImage and exposes no dialog', async () => {
  const state = { key: 'report.md', markdown: 'original', revision: 1, generation: 2 }
  const native = vi.fn(), choose = vi.fn(async (_key: string) => { state.revision++; return 'stale.png' })
  const api = { exportToImage: native, recordLastExport: vi.fn(),
    exportToHTML: vi.fn(async () => ''), onExportSuccess: vi.fn() }
  const dispose = bindPngCapture(api, () => ({ ...state }), vi.fn(), undefined, choose)
  try {
    await api.exportToImage({ type: 'other' })
    await api.exportToImage({ inkchapterSnapshot: true })
    expect(native).toHaveBeenCalledTimes(1)
    expect(choose).toHaveBeenCalledWith('report.md')
    expect(api.recordLastExport).not.toHaveBeenCalled()
    expect(api.exportToHTML).not.toHaveBeenCalled()
  } finally { dispose() }
  expect(api.exportToImage).toBe(native)
})

it('uses the host export dialog contract and records only an accepted destination', async () => {
  const state = { key: 'report.md', markdown: 'same text', revision: 1, generation: 2 }
  const api = { exportToImage: async (_: Record<string, unknown>) => {},
    showExportDialog: vi.fn(async () => null as string | null), recordLastExport: vi.fn(),
    exportToHTML: vi.fn(async (): Promise<string> => { throw Error('unexpected export') }), onExportSuccess: vi.fn() }
  const dispose = bindPngCapture(api, () => ({ ...state }), vi.fn())
  try {
    await api.exportToImage({ inkchapterSnapshot: true, imageWidth: 1200, inkchapterScale: 2 })
    expect(api.showExportDialog).toHaveBeenCalledWith('png', expect.any(Object), [
      {name:'PNG', extensions:['png']},
    ])
    expect(api.recordLastExport).not.toHaveBeenCalled()
    expect(api.exportToHTML).not.toHaveBeenCalled()
  } finally { dispose() }
})


it('leaves native notifications alone and settles the original task if HTML preparation fails', async () => {
  const task = { progress: vi.fn(), error: vi.fn(), cancel: vi.fn(), close: vi.fn() }
  const notify = vi.fn()
  const api = { exportToImage: async (_: Record<string, unknown>) => {},
    showExportDialog: async () => path.resolve('unused-test-image-output.png'), recordLastExport: vi.fn(),
    exportToHTML: async (): Promise<string> => { throw Error('HTML unavailable') }, onExportSuccess: vi.fn() }
  const dispose = bindPngCapture(api, () => ({ key: 'a.md', markdown: 'A', revision: 1, generation: 1 }), notify, () => task)
  document.body.classList.add('ty-show-notification')
  try {
    await api.exportToImage({ inkchapterSnapshot: true })
    expect(task.error).toHaveBeenCalledWith('HTML unavailable')
    expect(task.close).toHaveBeenCalledOnce()
    expect(notify).not.toHaveBeenCalled()
    expect(document.body.classList.contains('ty-show-notification')).toBe(true)
    expect(api.onExportSuccess).not.toHaveBeenCalled()
  } finally {
    dispose()
    document.body.classList.remove('ty-show-notification')
  }
})

it.each(['redraw', 'input', 'history', 'document', 'body', 'ref', 'revision', 'expired', 'disposed'])(
  'distinguishes native TOC regeneration from stale PNG work: %s', async reason => {
    vi.useFakeTimers()
    document.body.innerHTML = '<div id="write"><div class="md-toc"><p class="md-toc-content"><span class="md-toc-item" data-ref="a">x</span></p></div><p>Body</p></div>'
    const undo = { index: 0, commandStack: [{}] }
    const state = { key: 'example.md', markdown: '[TOC]', generation: 1, revision: 1 }
    let edit: (() => void) | undefined
    const api = { exportToImage: async (_: Record<string, unknown>) => {}, recordLastExport: vi.fn(),
      onExportSuccess: vi.fn(), exportToHTML: vi.fn(async (): Promise<string> => { throw Error('probe') }) }
    const choose = async () => {
      if (reason === 'input') document.dispatchEvent(new Event('beforeinput'))
      if (reason === 'history') undo.commandStack[0] = {}
      if (reason === 'document') state.generation++
      if (reason === 'body') document.querySelector('#write > p')!.textContent = 'Body'
      if (reason === 'disposed') dispose()
      await vi.advanceTimersByTimeAsync(reason === 'expired' ? 950 : 400)
      state.revision++
      edit?.()
      if (reason === 'revision') state.revision++
      return path.resolve('unused-redraw-probe.png')
    }
    const dispose = bindPngCapture(api, () => ({ ...state }), vi.fn(), undefined, choose, undefined,
      { undo, onEdit(fn) { edit = fn; return () => { edit = undefined } } })
    try {
      document.querySelector('.md-toc-content')!.innerHTML = '<span class="md-toc-item" data-ref="' +
        (reason === 'ref' ? 'b' : 'a') + '">rendered math</span>'
      await api.exportToImage({ inkchapterSnapshot: true })
      expect(api.exportToHTML).toHaveBeenCalledTimes(reason === 'redraw' ? 1 : 0)
      expect(edit).toBeUndefined()
      expect(vi.getTimerCount()).toBe(0)
    } finally { dispose(); document.body.replaceChildren(); vi.useRealTimers() }
  })
