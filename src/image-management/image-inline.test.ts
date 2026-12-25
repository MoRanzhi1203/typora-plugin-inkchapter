// @vitest-environment jsdom
import { rgbaPng } from '../../test/fixtures/rgba-png'
import { expect, it } from 'vitest'
import { appendGalleryImage, inlineDocumentIssue } from './image-source-insertion'
import { inspect } from './image-validation'
import * as os from 'os'
import * as path from 'path'
import * as fs from 'fs'
import { extract, verifyImageTargets, convertImageReferences, decodeInlineImage, inlineFileTokens, imageInsertionPoint } from './image-inline'
import { parseMarkdownImageReferences } from './image-asset-model'
import { rewriteReferenceDestination } from './image-reference-rewrite'
import { editImage } from './image-properties'
import { figureBindings } from './managed-figure'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const uri = 'data:image/png;base64,' + png


it.each(['', '\n', '\r\n'])('keeps the final newline option when appending a gallery image: %j', ending => {
  const token = '![](library/a.png)', prefix = '正文' + (ending || '\n').repeat(2)
  const result = appendGalleryImage('正文' + ending, token)
  expect(result).toEqual({ markdown: prefix + token + ending, start: prefix.length })
})

it('keeps Typora file bytes separate from soft-wrapped inline paragraph length', () => {
  const prefix = '中'.repeat(666666)
  expect(inlineDocumentIssue(prefix+'ab',[])).toBeUndefined()
  expect(inlineDocumentIssue(prefix+'abc',[])).toMatch(/2,000,000/)
  const group = 'a'.repeat(49999)+'\r\n'+'b'.repeat(49999)
  expect(inlineDocumentIssue(group+'\r\n\r\nend',[0])).toBeUndefined()
  expect(inlineDocumentIssue(group+'x',[0])).toMatch(/100,000/)
  expect(inlineDocumentIssue(group+'x\r\n\r\nend',[group.length+5])).toBeUndefined()
})

it('rejects a single image that cannot fit before reading a dropped file or decoding Base64', async () => {
  let reads = 0, decodes = 0
  const file = new File([new Uint8Array(75_000)], 'large.png')
  file.arrayBuffer = async () => { reads++; return new ArrayBuffer(0) }
  await expect(inlineFileTokens([file], () => true)).rejects.toThrow(/100,000/)
  expect(reads).toBe(0)
  const bytes = Buffer.alloc(75_000), payload = Buffer.from(png,'base64')
  bytes.set(new Uint8Array(payload.subarray(0,-12)))
  bytes.set(new Uint8Array(payload.subarray(-12)),bytes.length-12)
  for (const action of ['embed','share'] as const) {
    await expect(convertImageReferences({ file:path.resolve('local.md'), markdown:'![](large.png)', action,
      current:() => true, readImage:() => inspect(bytes), validate:async () => { decodes++ },
    })).rejects.toThrow(/100,000/)
  }
  expect(decodes).toBe(0)
})

it('checks the final paragraph after all image replacements, not just each file', async () => {
  const payload = Buffer.from(png,'base64')
  const bytes = Buffer.alloc(payload.length+42000)
  bytes.set(new Uint8Array(payload.subarray(0,-12)))
  bytes.set(new Uint8Array(payload.subarray(-12)),bytes.length-12)
  const input = {file:path.resolve('local.md'),current:()=>true,readImage:()=>inspect(bytes)}
  const token = '![图](file.png)'
  for (const action of ['embed','share'] as const) {
    await expect(convertImageReferences({...input,action,markdown:token+'\n'+token})).rejects.toThrow(/100,000/)
    const split = await convertImageReferences({...input,action,markdown:token+'\n\n'+token})
    expect(split.changed).toBe(2)
  }
  const ref = '![图][logo]\n\n[logo]: data:image/png;base64,'+bytes.toString('base64')
  expect((await convertImageReferences({...input,action:'share',markdown:ref})).markdown).toBe(ref)
})

it('keeps both figure identities and links across path conversion, embedding, extraction, migration and replacement', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-managed-'))
  const file = path.join(dir,'sample.md'), src = path.join(dir,'same.png')
  const data = Buffer.from(png,'base64')
  const original = ['![说明一](same.png "提示一")','[图 1 一](#fig-first "ic:figure")',
    '![说明二](same.png "提示二")','[图 2 二](#fig-second "ic:figure")',
    '见[一](#fig-first "ic:name")和[二](#fig-second "ic:name")。'].join('\r\n\r\n')
  const refs = (md:string) => parseMarkdownImageReferences(md,file)
  const verify = (md:string) => {
    const lookup = figureBindings(md)
    expect(refs(md).map(ref => lookup(ref))).toMatchObject([
      {id:'fig-first',name:'一',fallback:'说明一'},{id:'fig-second',name:'二',fallback:'说明二'},
    ])
    expect(md.slice(md.indexOf('[图 2'))).toBe(original.slice(original.indexOf('[图 2')))
    expect(md.split('\r\n').slice(0,4)).toEqual(original.split('\r\n').slice(0,4))
  }
  try {
    fs.writeFileSync(src,new Uint8Array(data))
    let markdown = original
    for (const action of ['absolute','relative','embed','extract','migrate'] as const) {
      const result = await convertImageReferences({file,markdown,action,current:()=>true,
        target:refs(markdown)[1].referenceId,directory:path.join(dir,action)})
      await result.verifyAssets()
      expect(result.markdown).not.toBe(markdown)
      verify(markdown = result.markdown)
      if (action === 'embed') expect(markdown).toContain(uri)
      if (action === 'relative') expect(markdown).toBe(original)
      if (action === 'extract' || action === 'migrate') expect(fs.readFileSync(result.files[0])).toEqual(data)
    }
    for (const dest of ['https://example.invalid/album/new.png','same.png']) {
      markdown = rewriteReferenceDestination(markdown,refs(markdown)[1],dest)!
      expect(refs(markdown)[1].rawDestination).toBe(dest)
      verify(markdown)
    }
    verify(editImage(markdown,refs(markdown)[1],{width:'91%',align:'center',border:true,src:'other.png'}))
  } finally { fs.rmSync(dir,{recursive:true,force:true}) }
})

it('keeps the original file and literal examples intact across embedding and extraction', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-inline-'))
  const file = path.join(dir, 'test.md')
  const src = path.join(dir, '配 图.png')
  const data = Buffer.from(png, 'base64')
  fs.writeFileSync(src, new Uint8Array(data))
  const common = { file, current: () => true }
  const literal = '````md\r\n```\r\n![example](missing.png)\r\n````'
  const markdown = `![first](配%20图.png)\r\n\r\n图 1-1 配图\r\n\r\n<img alt="配 图.png" src="配 图.png" width="80">\r\n\r\n${literal}`
  try {
    const share = await convertImageReferences({ ...common, markdown, action: 'share' })
    expect(share.unique).toBe(1)
    const reserved = path.join(dir, 'unconfirmed')
    await expect(convertImageReferences({ ...common, markdown: share.markdown, action: 'extract', directory: reserved,
      approveExtraction: (count, unique, bytes) => {
        expect([count, unique, bytes]).toEqual([2, 1, data.length])
        return false
      } })).rejects.toThrow(/取消/)
    expect(fs.existsSync(reserved)).toBe(false)
    expect(share.markdown).toBe(`![first](${uri})\r\n\r\n图 1-1 配图\r\n\r\n<img alt="配 图.png" src="${uri}" width="80">\r\n\r\n${literal}`)
    const local = await convertImageReferences({ ...common, markdown: share.markdown, action: 'extract', directory: dir })
    expect(local.files).toHaveLength(1)
    expect(fs.readFileSync(local.files[0])).toEqual(data)
    expect(fs.readFileSync(src)).toEqual(data)
    expect(parseMarkdownImageReferences(local.markdown, file).map(r => r.resolved.fsPath)).toEqual([local.files[0],local.files[0]])
    fs.writeFileSync(local.files[0], 'occupied')
    await expect(convertImageReferences({ ...common, markdown: share.markdown, action: 'extract', directory: dir })).rejects.toThrow()
    expect(fs.readFileSync(local.files[0], 'utf8')).toBe('occupied')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

it('detaches a single image from a shared definition without changing a normal link', async () => {
  const file = path.resolve('sample.md')
  const markdown = `![first][x]\n![second][x]\n[original][x]\n\n[x]: ${uri}`
  const target = parseMarkdownImageReferences(markdown, file)[1].referenceId
  const result = await convertImageReferences({ file, markdown, target, action: 'embed', current: () => true })
  expect(result.markdown).toBe(markdown.replace('![second][x]', `![second](${uri})`))
})

it('refuses corrupt data, active formats, incomplete shares and invalidated documents', async () => {
  for (const invalid of [uri.slice(0,-1), uri.replace('png','gif'), uri.replace('png','svg+xml'), uri+'=']) {
    expect(() => decodeInlineImage(invalid)).toThrow()
  }
  const input = { file: path.resolve('doc.md'), markdown: `![ok](${uri})`, action: 'share' as const }
  await expect(convertImageReferences({ ...input, markdown: input.markdown+'\n![x](https://example.invalid/a.png)', current: () => true })).rejects.toThrow(/远程/)
  let valid = true
  await expect(convertImageReferences({ ...input, current: () => valid, validate: async () => { valid = false } })).rejects.toThrow(/变化/)
})

it.each(['\n', '\r\n', '\r'])('locates a unique plain paragraph with %j line endings', eol => {
  const text = '图片前的普通段落'
  const markdown = ['# 标题', '', text, '', '## 后续章节'].join(eol)
  document.body.innerHTML = '<main id="write"><p></p></main>'
  const paragraph = document.querySelector('p')!
  paragraph.textContent = text

  expect(imageInsertionPoint(markdown, paragraph)).toBe(markdown.indexOf(text) + text.length)
})

it.each(['hello\r\nnext', 'hello\nnext', 'hello\rnext', 'other\nhello', '~~~\n\nhello\n\n~~~',
  '$$\r\n\r\nhello\r\n\r\n$$', 'hello\n\nhello'])('refuses a stale or protected paragraph in %j', markdown => {
  document.body.innerHTML = '<main id="write"><p>hello</p></main>'
  expect(() => imageInsertionPoint(markdown, document.querySelector('p')!)).toThrow()
})

it('does not confuse plain text with a second formatted paragraph showing the same text', () => {
  document.body.innerHTML = '<main id="write"><p>hello</p><p><strong>hello</strong></p></main>'
  for (const p of document.querySelectorAll('p')) expect(() => imageInsertionPoint('hello\n\n**hello**', p)).toThrow()
})

it.each(['created', 'written'])('cleans up a cancelled extraction after the file is %s', async boundary => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-inline-cancel-'))
  const directory = path.join(root, 'assets')
  const markdown = `![image](${uri})`
  try {
    await expect(convertImageReferences({
      file: path.join(root, 'doc.md'),
      markdown,
      action: 'extract',
      directory,
      current: () => {
        if (!fs.existsSync(directory)) return true
        const [name] = fs.readdirSync(directory)
        return !name || (boundary === 'written' && !fs.statSync(path.join(directory, name)).size)
      },
    })).rejects.toThrow(/取消/)
    expect(fs.readdirSync(directory)).toEqual([])
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

it.each(['\r', '\r\n', '\n'])('retains escaped alt and definition title on detach with %j', async eol => {
  const token = '![a\\]b][x]'
  const markdown = [token, '[ordinary][x]', '', '[x]: <' + uri + '> "图名"', 'after'].join(eol)
  const file = path.resolve('sample.md')
  const target = parseMarkdownImageReferences(markdown, file)[0].referenceId
  const result = await convertImageReferences({ file, markdown, target, action: 'embed', current: () => true })
  expect(result.markdown).toBe(markdown.replace(token, '![a\\]b](' + uri + ' "图名")'))
})

it('rechecks bytes after confirmation or indexing and leaves replacements alone', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-verify-'))
  try {
    const opts = { file: path.join(root, 'doc.md'), current: () => true }
    const source = path.join(root, 'a.png')
    const bytes = new Uint8Array(Buffer.from(png, 'base64'))
    fs.writeFileSync(source, bytes)
    const embed = await convertImageReferences({ ...opts, markdown: '![a](a.png)', action: 'embed' })
    const extract = await convertImageReferences({ ...opts, markdown: embed.markdown, directory: root, action: 'extract' })
    await embed.verifyAssets()
    await extract.verifyAssets()
    bytes[36] ^= 1
    for (const [result, file] of [[embed, source], [extract, extract.files[0]]] as const) {
      fs.writeFileSync(file, bytes)
      await expect(result.verifyAssets()).rejects.toThrow(/内容已变化/)
      expect(new Uint8Array(fs.readFileSync(file))).toEqual(bytes)
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

it('does not create a revoked gallery or follow a redirected parent', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-policy-'))
  const link = path.join(root, 'link')
  const other = path.join(root, 'other')
  try {
    const directory = path.join(link, 'images')
    const opts = { file: path.join(root, 'doc.md'), directory, current: () => true,
      markdown: '![a](' + uri + ')', action: 'extract' as const }
    await expect(convertImageReferences({ ...opts, beforeCopy: async () => false })).rejects.toThrow(/图库配置/)
    expect(fs.existsSync(link)).toBe(false)
    fs.mkdirSync(other)
    fs.symlinkSync(other, link, 'junction')
    try {
      await expect(convertImageReferences(opts)).rejects.toThrow(/重定向/)
      expect(fs.readdirSync(other)).toEqual([])
    } finally { fs.unlinkSync(link) }
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

it('keeps an HTML quote and a shared label intact when migrating to a quoted gallery path', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-gallery-'))
  try {
    const file = path.join(dir, 'draft.md'), directory = path.join(dir, "O'Brien) 50%")
    const markdown = "![one][a]\r\n![two][a]\r\n[link][a]\r\n\r\n[a]: image.png \"title\"\r\n\r\n<img src='image.png' width='75%'>"
    fs.writeFileSync(path.join(dir, 'image.png'), new Uint8Array(Buffer.from(png, 'base64')))
    const refs = parseMarkdownImageReferences(markdown, file)
    const result = await convertImageReferences({file, directory, markdown, current: () => true, action: 'migrate',
      targets: refs.slice(1).map(ref => ref.referenceId)})
    expect(result.files).toHaveLength(1)
    const url = 'O%27Brien%29%2050%25/' + path.basename(result.files[0])
    expect(result.markdown).toBe(markdown.replace('![two][a]', '![two](' + url + ' "title")').replace("src='image.png'", "src='" + url + "'"))
    expect(parseMarkdownImageReferences(result.markdown, file).map(r => r.resolved.fsPath)).toEqual([
      path.join(dir, 'image.png'), result.files[0], result.files[0],
    ])
  } finally { fs.rmSync(dir, {recursive: true, force: true}) }
})

it('rejects revoked gallery policy and a replacement during the last policy refresh', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-final-policy-'))
  try {
    const result = await convertImageReferences({ action: 'extract', file: path.join(directory,'doc.md'),
      directory, markdown: '![a](' + uri + ')', current: () => true })
    await expect(result.verifyAssets(async () => false)).rejects.toThrow(/图库配置/)
    const target = result.files[0]
    const bytes = fs.readFileSync(target)
    bytes[36] ^= 1
    await expect(result.verifyAssets(async () => {
      fs.renameSync(target, target + '.old')
      fs.writeFileSync(target, new Uint8Array(bytes))
      return true
    })).rejects.toThrow(/内容已变化/)
    expect(fs.readFileSync(target)).toEqual(bytes)
  } finally { fs.rmSync(directory, { recursive: true, force: true }) }
})

const modes = ['embed', 'extract', 'migrate', 'cloud'] as const
it.each(modes.flatMap(from => modes.filter(to => from !== to).map(to => ({ from, to }))))(
  'changes only the selected destination from $from to $to, preserving the other occurrence and figure links', async ({ from, to }) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-modes-'))
    try {
      const file = path.join(root, 'sample.md'), bytes = Buffer.from(png, 'base64')
      const locations = { embed: uri, extract: 'project/a.png', migrate: 'gallery/a.png', cloud: 'https://example.test/a.png' }
      for (const name of ['project', 'gallery']) {
        fs.mkdirSync(path.join(root, name))
        fs.writeFileSync(path.join(root, name, 'a.png'), new Uint8Array(bytes))
      }
      const original = locations[from]
      const markdown = [
        '![相同来源](' + original + ' "原生提示")', '[图 1 甲](#fig-first "ic:figure")',
        '<img alt="说明" width="88" height="60" style="border:1px solid;float:right" title="原生标题" src="' + original + '">',
        '[图 2 乙](#fig-second "ic:figure")', '参见[乙](#fig-second "ic:name")。',
        '```md', '![示例](a.png)', '```',
      ].join('\r\n\r\n')
      const refs = parseMarkdownImageReferences(markdown, file)
      expect(refs).toHaveLength(2)
      const result = await convertImageReferences({ markdown, file, action: to, targets: [refs[1].referenceId], current: () => true,
        directory: path.join(root, to === 'extract' ? 'project' : 'gallery'),
        readRemote: async url => { expect(url).toBe(locations.cloud); return inspect(bytes) },
        upload: async (image, check) => { await check(); expect(image.bytes).toEqual(bytes); return locations.cloud },
      })
      await result.verifyAssets()
      const after = parseMarkdownImageReferences(result.markdown, file)
      expect(result.changed).toBe(1)
      expect(result.markdown).toBe(markdown.slice(0, refs[1].destinationStart) + after[1].rawDestination + markdown.slice(refs[1].destinationEnd))
      expect(figureBindings(result.markdown)(after[1])).toMatchObject({ id: 'fig-second', name: '乙' })
      if (to === 'embed' || to === 'cloud') expect(after[1].rawDestination).toBe(locations[to])
      else {
        expect(path.dirname(after[1].resolved.fsPath!)).toBe(path.join(root, to === 'extract' ? 'project' : 'gallery'))
        expect(fs.readFileSync(after[1].resolved.fsPath!)).toEqual(bytes)
      }
    } finally { fs.rmSync(root, {recursive:true, force:true}) }
  })

it('does not issue a second upload for identical bytes or apply a remote result after a stale preview', async () => {
  const markdown = '![一](' + uri + ')\n\n![二](' + uri + ')'
  const file = path.resolve('doc.md'), targets = parseMarkdownImageReferences(markdown, file).map(r => r.referenceId)
  let current = true, writes = 0
  const run = (expire: boolean) => convertImageReferences({ markdown, file, action: 'cloud', targets, current: () => current,
    upload: async (_, verify) => { await verify(); writes++; current = !expire; return 'https://example.test/a.png' },
  })
  expect((await run(false)).changed).toBe(2)
  expect(writes).toBe(1)
  await expect(run(true)).rejects.toThrow(/变化|取消/)
})

it('keeps both originals and never overwrites a conflicting alternate copy', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-copy-'))
  try {
    const image = inspect(Buffer.from(png, 'base64'))
    const original = path.join(dir, image.hash + '.png')
    const other = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
    fs.writeFileSync(original, new Uint8Array(other))
    const save = () => extract(dir, image, () => true, undefined, true)
    const copy = await save()
    expect(path.basename(copy)).toBe(image.hash + '-copy.png')
    expect(await save()).toBe(copy)
    fs.writeFileSync(copy, new Uint8Array(other))
    await expect(save()).rejects.toThrow('冲突')
    expect(fs.readFileSync(original)).toEqual(other)
    expect(fs.readFileSync(copy)).toEqual(other)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

it('rejects inconsistent adapter metadata before reusing another picture’s inline output', async () => {
  const first = inspect(Buffer.from(png, 'base64'))
  const second = inspect(Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64'))
  await expect(convertImageReferences({ file: path.resolve('doc.md'), markdown: '![a](a.png)\n\n![b](b.gif)',
    action: 'embed', current: () => true, readImage: file => file.endsWith('a.png') ? first : { ...second, hash: first.hash },
  })).rejects.toThrow('摘要相同但内容不同')
})

it('stops on a failed remote read, identifies its line and never echoes transport data', async () => {
  const markdown = '正文\n\n![私有](https://example.invalid/private.png)\n\n![重复](https://example.invalid/private.png)'
  const file = path.resolve('test.md')
  const targets = parseMarkdownImageReferences(markdown,file).map(r => r.referenceId)
  let reads = 0
  const run = convertImageReferences({markdown, file, targets, action:'embed', current:()=>true,
    readRemote:async () => { reads++; throw Error('sensitive transport detail') }})
  await expect(run).rejects.toThrow(/^第 3 行：远端图片读取失败/)
  await expect(run).rejects.not.toThrow(/sensitive|private[.]png|私有库/)
  expect(reads).toBe(1)
})

it('keeps the known access error when a remote reader rejects before returning a promise', async () => {
  const markdown = '![图](https://example.invalid/secret.png)'
  const file = path.resolve('test.md')
  const targets = parseMarkdownImageReferences(markdown,file).map(r => r.referenceId)
  await expect(convertImageReferences({markdown, file, targets, action:'migrate', current:()=>true,
    readRemote:() => { throw Error('GITHUB_READ_DENIED') }})).rejects.toThrow('第 1 行：远端图片读取失败。当前凭据没有读取权限。')
})

it.each(['embed','migrate','extract'] as const)('blocks a mixed private selection before any %s reads', async action => {
  const markdown = '![a](https://example.test/a.png)\n\n![b](https://example.test/b.png)'
  const file = path.resolve('test.md')
  const targets = parseMarkdownImageReferences(markdown,file).map(r => r.referenceId)
  let reads = 0
  await expect(convertImageReferences({ markdown, file, targets, action, current:()=>true,
    privateSource:url => url.endsWith('/b.png'), readRemote:async () => { reads++; throw Error() }
  })).rejects.toThrow('第 3 行：图片转换暂不支持 GitHub 私有库')
  expect(reads).toBe(0)
})

it('recovers repeated restricted URLs only from a verified local source without remote access', async () => {
  const file = path.resolve('test.md'), url = 'https://raw.githubusercontent.com/owner/old/main/a.png'
  const markdown = '![甲](' + url + ' "保留标题")\r\n\r\n<img alt="乙" src="' + url + '" style="width:57%">'
  const targets = parseMarkdownImageReferences(markdown,file).map(r => r.referenceId)
  let reads = 0, network = 0
  const result = await convertImageReferences({ markdown, file, targets, action:'embed', current:()=>true,
    privateSource:()=>true, readRemote:async () => { network++; throw Error() },
    readFallback:async key => { expect(key).toBe(url); reads++; return inspect(Buffer.from(png,'base64')) }
  })
  expect(result.markdown).toBe(markdown.replaceAll(url,uri))
  expect([reads,network,result.unique,result.changed]).toEqual([1,0,1,2])
})

it('extracts a large data URI twice as one original file while keeping attributes and stable IDs', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ic-extract-'))
  try {
    const file = path.join(root,'sample.md')
    let state = 7
    const bytes = rgbaPng(512, Array.from({ length:544 }, () => Array.from({ length:2048 }, () => {
      state = (Math.imul(state,1664525)+1013904223)>>>0
      return state>>>24
    })))
    const raw = 'data:image/png;base64,'+bytes.toString('base64')
    const markdown = ['![甲]('+raw+' "提示")','[图 1 甲](#fig-a "ic:figure")','<img alt="乙" src="'+raw+'" width="80" style="border:1px solid;">','[图 2 乙](#fig-b "ic:figure")','见[图 2](#fig-b "ic:ref")'].join('\r\n\r\n')
    const result = await convertImageReferences({ markdown, file, action:'extract', current:()=>true, directory:root })
    expect(bytes.length).toBeGreaterThan(1024*1024)
    expect([result.unique,result.changed,result.files.length]).toEqual([1,2,1])
    expect(result.markdown).toBe(markdown.replaceAll(raw,parseMarkdownImageReferences(result.markdown,file)[0].rawDestination))
    expect(fs.readFileSync(result.files[0]).equals(new Uint8Array(bytes))).toBe(true)
  } finally { fs.rmSync(root,{recursive:true,force:true}) }
})

it('validates the destination of a redo independently of the original reference', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'ic-img-redo-'))
  try {
    const file = path.join(directory,'doc.md'), markdown = '![图]('+uri+')', current = ()=>true
    const result = await convertImageReferences({markdown,file,action:'extract',directory,current})
    expect(result.redoTargets.size).toBe(1)
    expect(await verifyImageTargets(result.redoTargets,current)).toBe(true)
    const other = inspect(rgbaPng(1,[[1,2,3,255]]))
    fs.writeFileSync(result.files[0],new Uint8Array(other.bytes))
    expect(await verifyImageTargets(result.redoTargets,current)).toBe(false)
    const url = 'https://raw.githubusercontent.com/example/test/main/image.png'
    const remote = await convertImageReferences({markdown,file,action:'cloud',current,upload:async()=>url,
      targets:parseMarkdownImageReferences(markdown,file).map(r=>r.referenceId)})
    expect(remote.redoTargets.get(url)).toBe(inspect(Buffer.from(png,'base64')).hash)
    expect(await verifyImageTargets(remote.redoTargets,current,async()=>other)).toBe(false)
    expect(await verifyImageTargets(remote.redoTargets,current,async()=>inspect(Buffer.from(png,'base64')))).toBe(true)
  } finally { fs.rmSync(directory,{recursive:true,force:true}) }
})
