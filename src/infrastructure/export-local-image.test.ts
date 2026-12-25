import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { pathToFileURL } from 'url'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { inspect } from '../image-management/image-validation'
import { parseMarkdownImageReferences } from '../image-management/image-asset-model'
import { wordImageSelection, localImageResolver } from './export-local-image'
import { bindNumberedHtml } from '../heading-numbering/numbered-native-export'

const png = fs.readFileSync('test/fixtures/academic-chart.png')
const uri = 'data:image/png;base64,' + png.toString('base64')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inkchapter-images-'))
const file = path.join(tmp, 'paper.md')
const { JSDOM } = require('jsdom')
afterEach(() => vi.unstubAllGlobals())
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

it('matches explicit shared definitions, file URLs and encoded paths, charging each file once', () => {
  const image = path.join(tmp, '图 #1%.png')
  fs.writeFileSync(image, new Uint8Array(png))
  const src = '../图%20%231%25.png'
  const md = `![a][pic]\n![pic][]\n![pic]\n[查看][pic]\n\n[pic]: ${src}`
  const doc = path.join(tmp,'docs','x.md')
  const resolve = localImageResolver(doc, md, {roots:[tmp],maxTotalBytes:png.length})
  expect(resolve(src)).toBe(uri)
  expect(resolve(pathToFileURL(image).href)).toBe(uri)
  expect(resolve(pathToFileURL(image).href+'?lastModify=1797319739322')).toBe(uri)
  expect(() => resolve(pathToFileURL(image).href+'?lastModify=12&extra=1')).toThrow('引用不符')
  if (path.sep === '\\') expect(resolve(image.toUpperCase())).toBe(uri)
  expect(() => localImageResolver(doc, md)(src)).toThrow('未授权')
  expect(localImageResolver(doc, md, {approve: p => p === image})(src)).toBe(uri)
  expect(() => localImageResolver(doc, '```\n'+md+'\n```',{roots:[tmp]})(src)).toThrow('引用不符')
})

it('fails before returning detached HTML with missing or invalid images and ignores clipboard fragments', () => {
  vi.stubGlobal('document', new JSDOM().window.document)
  const blocks = {}
  const api = { editor:{nodeMap:{blocks}}, exportCollection: (_:unknown) => '<img src="missing.png">' }
  const report = vi.fn()
  const dispose = bindNumberedHtml(api, () => ({headings:[],fences:[],
    imageData:localImageResolver(file,'正文\n\n![a](missing.png)')}),report)
  try {
    expect(api.exportCollection({})).toContain('missing.png')
    expect(() => api.exportCollection(blocks)).toThrow('第 3 行')
    expect(report).toHaveBeenCalledOnce()
  } finally { dispose() }
  expect(api.exportCollection(blocks)).toContain('missing.png')
})

it('rejects damaged files, MIME mismatch, untrusted paths and excessive reads', () => {
  fs.writeFileSync(path.join(tmp,'bad.png'),new Uint8Array(png.subarray(0,40)))
  fs.writeFileSync(path.join(tmp,'bad.jpg'),new Uint8Array(png))
  fs.writeFileSync(path.join(tmp,'ok.png'),new Uint8Array(png))
  const md = ['bad.png','bad.jpg','ok.png','file://server/private.png','data:image/png;base64,AAAA']
    .map(src => `![](${src})`).join('\n')
  const resolve = localImageResolver(file,md)
  expect(() => resolve('bad.png')).toThrow('不完整')
  expect(() => resolve('bad.jpg')).toThrow('扩展名')
  expect(() => resolve('file://server/private.png')).toThrow('引用不符')
  expect(() => resolve('data:image/png;base64,AAAA')).toThrow('内嵌图片')
  for (const opt of [{maxImageBytes:32},{maxTotalBytes:32}])
    expect(() => localImageResolver(file,md,opt)('ok.png')).toThrow('预算')
})

it('uses the same static SVG policy for local and inline images', () => {
  vi.stubGlobal('DOMParser',new JSDOM().window.DOMParser)
  const svg = (body:string) => `<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`
  const md = '<img src="vector.svg" alt="vector" width="80">'
  fs.writeFileSync(path.join(tmp,'vector.svg'),svg('<circle r="5"/>'))
  expect(localImageResolver(file,md)('vector.svg')).toContain('data:image/svg+xml;base64,')
  fs.writeFileSync(path.join(tmp,'vector.svg'),svg('<script/>'))
  expect(() => localImageResolver(file,md)('vector.svg')).toThrow('格式')
})

it('exports only selected, current remote references and accounts for each source once', () => {
  const source = 'https://example.test/fig.png', md = '![](' + source + ')', image = inspect(png)
  let granted = true
  const selected = (url: string) => granted && [source,'blob:preview'].includes(url) ? { source, image } : undefined
  const resolve = localImageResolver(file, md, { selected, maxTotalBytes: png.length })
  expect(resolve('blob:preview')).toBe(uri)
  expect(resolve(source)).toBe(uri)
  expect(resolve(source + '?other')).toBeUndefined()
  expect(() => localImageResolver(file, '正文', { selected })(source)).toThrow('引用不符')
  expect(() => localImageResolver(file, md, { selected, maxTotalBytes: 1 })(source)).toThrow('预算')
  granted = false
  expect(resolve(source)).toBeUndefined()
  expect(() => resolve('blob:preview')).toThrow('失效')
})

it('resolves only the original public references once and never feeds a stale Word export', async()=>{
  const url='https://raw.githubusercontent.com/example/image/main/chart.png'
  const md='![图]('+url+')\n\n<img src="'+url+'" width="80%">'
  const refs=parseMarkdownImageReferences(md,file), readRemote=vi.fn(async()=>inspect(png))
  let valid=true
  const selected=await wordImageSelection(refs,{readRemote,current:()=>valid})
  const resolver=localImageResolver(file,md,{selected})
  expect(resolver(url)).toEqual(uri)
  expect(resolver(url.replace('chart','other'))).toBeUndefined()
  expect(readRemote).toHaveBeenCalledOnce()
  valid=false
  expect(()=>resolver(url)).toThrow('文档已变化')
  readRemote.mockClear()
  await expect(wordImageSelection(refs,{readRemote,privateSource:()=>true,current:()=>true})).rejects.toThrow('私有')
  expect(readRemote).not.toHaveBeenCalled()
})
