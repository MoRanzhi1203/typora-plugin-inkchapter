import { expect, it } from 'vitest'
import { captureSlices, captureSnapshot } from './png-capture'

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

it('rejects a changed layout or a clipped screenshot instead of publishing a corrupted file', async () => {
  const geometry = { width: 2400, height: 2314 }
  const read = async () => geometry
  await expect(captureSnapshot(2400, read, async () => ({ width: 2400, height: 1500, bytes: Buffer.alloc(0) }))).rejects.toThrow()
  await expect(captureSnapshot(2400, read, async () => {
    geometry.height++
    return { width: 2400, height: 2314, bytes: Buffer.from('changed') }
  })).rejects.toThrow()
})
