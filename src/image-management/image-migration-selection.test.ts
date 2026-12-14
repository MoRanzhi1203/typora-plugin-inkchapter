// @vitest-environment jsdom
import { it, expect } from 'vitest'
import * as fs from 'fs/promises'
import * as path from 'path'
import * as os from 'os'
import { convertImageReferences, decodeInlineImage } from './image-inline'
import { parseMarkdownImageReferences } from './image-asset-model'

const svg = (body: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8">${body}</svg>`)
const uri = (body: string) => `data:image/svg+xml;base64,${svg(body).toString('base64')}`
it('accepts only static geometry and rejects SVG active or external content and wrong MIME', () => {
  expect(decodeInlineImage(uri('<circle r="4"/>')).format).toBe('svg+xml')
  for (const body of ['<script/>','<path onload="a"/>','<use href="a"/>','<path fill="url(x)"/>'])
    expect(() => decodeInlineImage(uri(body))).toThrow()
  expect(() => decodeInlineImage(uri('<path/>').replace('svg+xml','jpeg'))).toThrow()
})

it('copies a selection, deduplicates bytes, keeps shared originals and refuses an occupied hash name', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'inkchapter-move-'))
  try {
    const directory = path.join(root,'图库 空格 (1)')
    const file = path.join(root,'稿件.md')
    const markdown = '![一](a.svg)\r\n\r\n![二](b.svg)\r\n\r\n![三](a.svg)'
    const bytes = svg('<circle r="4"/>')
    for (const n of ['a.svg','b.svg']) await fs.writeFile(path.join(root,n),new Uint8Array(bytes))
    const targets = parseMarkdownImageReferences(markdown,file).slice(1).map(r=>r.referenceId)
    const input = {markdown,file,directory,targets,current:()=>true,action:'migrate' as const}
    await expect(convertImageReferences({...input,approveExtraction:()=>false})).rejects.toThrow()
    expect(await fs.readdir(root)).toHaveLength(2)
    const result = await convertImageReferences(input)
    expect(result.changed).toBe(2)
    expect(result.files).toHaveLength(1)
    expect(result.markdown.startsWith('![一](a.svg)\r\n')).toBe(true)
    expect(await fs.readFile(result.files[0])).toEqual(bytes)
    expect(await fs.readFile(path.join(root,'a.svg'))).toEqual(bytes)
    await fs.writeFile(result.files[0],'occupied')
    await expect(convertImageReferences(input)).rejects.toThrow()
    expect(await fs.readFile(result.files[0],'utf8')).toBe('occupied')
  } finally { await fs.rm(root,{recursive:true,force:true}) }
})
