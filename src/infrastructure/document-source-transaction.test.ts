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

it('binds a locally reviewed body to one closed block at the final writer', () => {
  const markdown = '# Title\r\n~~~js\r\na()\r\n~~~\r\n$$\r\nx\r\n$$'
  const lease = { key:'a', renderer:'window', editor:{}, generation:1, revision:1, markdown }
  const live = { ...lease }, write = vi.fn((text:string) => { live.markdown = text })
  const host = { read:() => live,authorized:() => true,authorizeAgent:vi.fn(() => true),write,reviewedBody:{line:1,kind:'code' as const} }
  const next = markdown.replace('a()','b()')
  for (const changed of [next+'!',next.replace('js','ts'),next.replace('x','y'),next.replace('b()','~~~\r\nnew\r\n~~~'),next.replace('b()','b()\nc()')])
    expect(() => commitSource(lease,'agent',changed,host)).toThrow('PROTECTED_SOURCE')
  expect(() => commitSource(lease,'agent',next,{...host,reviewedBody:undefined})).toThrow('PROTECTED_SOURCE')
  expect(() => commitSource(lease,'save',next,host)).toThrow('PROTECTED_SOURCE')
  expect(host.authorizeAgent).not.toHaveBeenCalled()
  expect(() => commitSource(lease,'agent',next,{...host,authorizeAgent:() => false})).toThrow('APPROVAL_REQUIRED')
  expect(write).not.toHaveBeenCalled()
  expect(commitSource(lease,'agent',next,host)).toBe('BUFFER_VERIFIED')
  expect(write).toHaveBeenCalledExactlyOnceWith(next)
})

it('restricts legacy indent removal to the verified migration, including adjacent protected text', () => {
  const marker = '<!-- inkchapter:paragraph-indent=2 -->'
  const next = 'body  \r\n~~~\n' + marker + 'example\n~~~'
  const lease = { key:'a', renderer:'window', editor:{}, generation:1, revision:1, markdown:marker + next }
  const live = { ...lease }
  const write = vi.fn((markdown: string) => { live.markdown = markdown })
  const host = { read: () => live, authorized: () => true, write, allowIndentMigration: (before: string, after: string) => before === lease.markdown && after === next }
  expect(() => commitSource(lease, 'numbering', next, host)).toThrow('PROTECTED_SOURCE')
  expect(() => commitSource(lease, 'migrate-indent', next.replace(marker,''), host)).toThrow('PROTECTED_SOURCE')
  expect(() => commitSource(lease, 'migrate-indent', next, { ...host, allowIndentMigration: undefined })).toThrow('PROTECTED_SOURCE')
  expect(write).not.toHaveBeenCalled()
  expect(commitSource(lease, 'migrate-indent', next, host)).toBe('BUFFER_VERIFIED')
  expect(write).toHaveBeenCalledExactlyOnceWith(next)
})

it('validates an exact sibling rotation at commit even when a forged draft preserves the same literals', () => {
  const prefix = '# R\n', a = '## A\n~~~\n## fake\n~~~', b = '## B\n$$\nx\n$$'
  const markdown = prefix + a + '\n' + b, next = prefix + b + '\n' + a
  const lease = { key:'a', renderer:'window', editor:{}, generation:1, revision:1, markdown }
  const sectionMove = { start:prefix.length, middle:markdown.indexOf('## B'), end:markdown.length }
  const live = { ...lease }, write = vi.fn((s: string) => { live.markdown = s })
  const host = { read:()=>live, authorized:()=>true, authorizeAgent:vi.fn(()=>true), write, sectionMove }
  for (const draft of [next + '!',next.replace('fake','new'),next.replace('## B','## A'),next.replace('x','y')]) {
    expect(() => commitSource(lease,'agent',draft,host)).toThrow('PROTECTED_SOURCE')
  }
  expect(() => commitSource(lease,'agent',next,{ ...host,sectionMove:undefined })).toThrow('PROTECTED_SOURCE')
  expect(() => commitSource(lease,'save',next,host)).toThrow('PROTECTED_SOURCE')
  expect(() => commitSource(lease,'agent',next,{ ...host,sectionMove:{ ...sectionMove,middle:markdown.indexOf('## fake') } })).toThrow('PROTECTED_SOURCE')
  expect(host.authorizeAgent).not.toHaveBeenCalled()
  expect(() => commitSource(lease,'agent',next,{ ...host,authorizeAgent:()=>false })).toThrow('APPROVAL_REQUIRED')
  expect(write).not.toHaveBeenCalled()
  expect(commitSource(lease,'agent',next,host)).toBe('BUFFER_VERIFIED')
  expect(write).toHaveBeenCalledExactlyOnceWith(next)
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
it('recognizes CR-only Markdown boundaries and preserves fenced literals during source commits', () => {
  const source = '# A\r~~~\r# keep byte for byte\r~~~\r# B'
  const lease = { key:'a', renderer:'window', editor:{}, generation:1, revision:1, markdown:source }
  const live = { ...lease }
  const write = vi.fn((markdown: string) => { live.markdown = markdown })

  expect(editSourceLines(source, new Map([[0, '# 1 A'], [4, '# 1.1 B']])))
    .toBe('# 1 A\r~~~\r# keep byte for byte\r~~~\r# 1.1 B')
  expect(sourceBlocks(source.split(/\r\n|\r|\n/)).get(1)).toMatchObject({ kind: 'code', start: 1, end: 3, closed: true })
  expect(commitSource(lease, 'numbering', '# 1 A\r~~~\r# keep byte for byte\r~~~\r# 1.1 B', {
    read: () => live,
    authorized: () => true,
    write,
  })).toBe('BUFFER_VERIFIED')

  const unsafeLease = { ...lease, markdown: source }
  live.markdown = source
  expect(() => commitSource(unsafeLease, 'numbering', '# 1 A\r~~~\rmodified\r~~~\r# 1.1 B', {
    read: () => live,
    authorized: () => true,
    write,
  })).toThrow('PROTECTED_SOURCE')
  expect(write).toHaveBeenCalledTimes(1)
})
it('protects indented code nested inside blockquotes and blockquoted fenced examples', () => {
  const lines = [
    '>     # indented code heading',
    '>     ~~literal',
    '> ```markdown',
    '> ## quoted example',
    '> ```',
    '## real heading',
  ]
  const blocks = sourceBlocks(lines)
  expect(blocks.get(0)).toMatchObject({ kind: 'code', start: 0, end: 1, closed: true, nested: true })
  expect(blocks.get(2)).toMatchObject({ kind: 'code', start: 2, end: 4, closed: true, nested: true })
  expect(parseMarkdownHeadings(lines.join('\n')).headings.map(heading => heading.text))
    .toEqual(['real heading'])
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

it('only permits the exact confirmed language insertions into empty, closed, top-level fences', () => {
  const source = '---\r\nx: 1\r\n---\r\n  ~~~~ \r\nbody\n~~~~\r\n$$\na\n$$\n' + '```\rsecond\r```'
  const lease = { key: 'a', renderer: 'window', editor: {}, generation: 1, revision: 1, markdown: source }
  const inserts = [
    { start: source.indexOf('~~~~') + 4, before: '', after: 'c++' },
    { start: source.indexOf('```') + 3, before: '', after: 'ts' },
  ]
  const live = { ...lease }
  const write = vi.fn((markdown: string) => { live.markdown = markdown })
  const port = { read: () => live, authorized: () => true, write }
  const grant = { ...port, fenceLanguages: inserts }
  const next = applySourcePatches(source, inserts)
  expect(() => commitSource(lease, 'diagnostic', next, port)).toThrow('PROTECTED_SOURCE')
  expect(() => commitSource(lease, 'numbering', next, grant)).toThrow('PROTECTED_SOURCE')
  expect(() => commitSource(lease, 'agent', next, grant)).toThrow('APPROVAL_REQUIRED')
  const approve = vi.fn(() => true)
  expect(() => commitSource(lease,'agent',next.replace('body','bad'),{ ...grant,authorizeAgent:approve })).toThrow('PROTECTED_SOURCE')
  expect(approve).not.toHaveBeenCalled()
  for (const tampered of [next + '!', next.replace('x: 1', 'x: 2'), next.replace('body', 'other'),
    next.replace('\na\n', '\nb\n'), next.replace('\r\n', '\n'), next.replace('ts', 'js')]) {
    expect(() => commitSource(lease, 'diagnostic', tampered, grant)).toThrow('PROTECTED_SOURCE')
  }
  for (const invalid of [[], [...inserts, inserts[0]], [{ ...inserts[0], start: -1 }], [{ ...inserts[0], after: 'ts\n' }]]) {
    expect(() => commitSource(lease, 'diagnostic', next, { ...port, fenceLanguages: invalid })).toThrow('PROTECTED_SOURCE')
  }
  expect(write).not.toHaveBeenCalled()
  expect(commitSource(lease, 'diagnostic', next, grant)).toBe('BUFFER_VERIFIED')
  expect(live.markdown).toBe(source.replace('~~~~ ', '~~~~c++ ').replace('```\r', '```ts\r'))
})

it.each(['~~~js\nx\n~~~', '~~~\nunclosed', '> ~~~\n> x\n> ~~~', '~~~~\n~~~\n~~~~', '$$\n~~~\n$$'])('refuses a language insertion inside %s', markdown => {
  const lease = { key: 'a', renderer: 'window', editor: {}, generation: 1, revision: 1, markdown }
  const fenceLanguages = [{ start: markdown.indexOf('~~~') + 3, before: '', after: 'ts' }]
  const write = vi.fn()
  expect(() => commitSource(lease, 'diagnostic', applySourcePatches(markdown, fenceLanguages), {
    read: () => lease, authorized: () => true, write, fenceLanguages,
  })).toThrow('PROTECTED_SOURCE')
  expect(write).not.toHaveBeenCalled()
})
