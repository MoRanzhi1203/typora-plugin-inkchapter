import { expect, it, vi } from 'vitest'
import { applySourcePatches, commitSource, confirmDiskSave, editSourceLines } from './document-source-transaction'
import { legacyTag } from '../heading-numbering/object-number-persistence'
import { sourceBlocks } from './markdown-source-blocks'
import { parseMarkdownHeadings } from '../heading-numbering/heading-number-persistence'

it.each(['locked','switch','revision','unload','editor','readback','literal','math'])('refuses unsafe %s', reason => {
  const lease = { key:'a', renderer:'window', editor:{}, generation:1, revision:1, markdown:'~~~\nabc\n~~~\n$$\nx\n$$' }
  const live = { ...lease }
  if (reason === 'switch') live.key = 'b'
  if (reason === 'revision') live.revision++
  if (reason === 'unload') live.generation++
  if (reason === 'editor') live.editor = {}
  const write = vi.fn()
  const next = reason === 'literal' ? lease.markdown.replace('abc','bad') : reason === 'math' ? lease.markdown.replace('x','y') : '# title\n' + lease.markdown
  expect(() => commitSource(lease,'save',next,{read:()=>live, authorized:()=>reason !== 'locked',write})).toThrow()
  expect(write).toHaveBeenCalledTimes(reason === 'readback' ? 1 : 0)
})

it('rejects overlapping ranges and wrong before values', () => {
  const p = {start:0,before:'abc',after:'new'}
  expect(()=>applySourcePatches('abc',[p,{start:1,before:'b',after:''}])).toThrow()
  expect(()=>applySourcePatches('xyz',[p])).toThrow()
})

it('protects longer fences with shorter examples and nonclosing suffixes', () => {
  for (const char of ['~', String.fromCharCode(96)]) for (let length=4; length<=50; length++) {
    const marker = char.repeat(length)
    const lines = [marker, char.repeat(length-1), '# example', marker+'info', '# still code', marker, '# real']
    expect(sourceBlocks(lines).get(0)?.end).toBe(5)
    expect(parseMarkdownHeadings(lines.join('\n')).headings.map(h=>h.text)).toEqual(['real'])
  }
})
it('keeps mixed line endings and the original EOF outside caption and heading edits', () => {
  const source = '# A\r\n~~~\nexample\r\n~~~\n![x](a.png)\r\n\ntext'
  expect(editSourceLines(source, new Map([[0, '# 1 A']]), new Set([5]), new Map([[5,['', '图 1']]])))
    .toBe('# 1 A\r\n~~~\nexample\r\n~~~\n![x](a.png)\r\n\r\n图 1\ntext')
  expect(() => editSourceLines(source, new Map([[1, 'bad']]), new Set([1]))).toThrow()
  expect(() => editSourceLines(source, new Map([[7, 'bad']]))).toThrow()
})
it('confirms a delayed disk save separately and ignores a late result after switching', async () => {
  const wait = async () => {}
  const read = vi.fn().mockRejectedValueOnce(Error('busy')).mockResolvedValueOnce('old').mockResolvedValue('new')
  expect(await confirmDiskSave('new', () => true, read, wait)).toBe('DISK_VERIFIED')
  expect(read).toHaveBeenCalledTimes(3)
  expect(await confirmDiskSave('new', () => true, async () => 'old', wait)).toBe('DISK_UNCONFIRMED')
  let current = true
  expect(await confirmDiskSave('new', () => current, async () => { current = false; return 'new' }, wait)).toBe('SUPERSEDED')
})

it.each(['{\\tag{1}}', '\\tag{\\tag{1}}', '\\tag{1} % comment\n\\tag{2}', '\\tag{1} \\tag{',
  '\\tag{1} }', '{\n\\tag{1}\n}', '\\tag{1} {'])('rejects ambiguous formula commands: %s', body => {
  expect(legacyTag(body)).toBeNull()
})
