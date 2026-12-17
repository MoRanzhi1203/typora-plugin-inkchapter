import { describe, it, expect, afterEach } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { exportSharePackage } from './image-share-package'
import { importSharePackage, sanitizeShareFilename } from './image-share-import'
import type { FetchLike } from './image-remote-fetch'

const roots: string[] = []

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inkchapter-share-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

async function makeProject(): Promise<{ root: string; project: string; assets: string }> {
  const root = await makeRoot()
  const project = path.join(root, 'project')
  const assets = path.join(project, 'assets')
  await fs.mkdir(path.join(assets, 'images'), { recursive: true })
  await fs.mkdir(path.join(project, 'docs'), { recursive: true })
  await fs.writeFile(path.join(assets, 'images', 'x.png'), 'X-IMAGE')
  await fs.writeFile(path.join(project, 'docs', 'note.md'), [
    '# Share',
    '',
    '![x](../assets/images/x.png)',
    '![remote](https://example.test/r.png)',
  ].join('\n'))
  return { root, project, assets }
}

async function exportPackage(project: string, assets: string, outDir: string, zip = false) {
  return exportSharePackage({
    documentPath: path.join(project, 'docs', 'note.md'),
    projectRoot: project,
    assetRoot: assets,
    outDir,
    zip,
  })
}

describe('exportSharePackage', () => {
  it('leaves previous output and unsaved editor text alone', async () => {
    const { root, project, assets } = await makeProject()
    const outDir = path.join(root, 'export')
    const documentPath = path.join(project, 'docs', 'note.md')
    const options = { documentPath, projectRoot: project, assetRoot: assets, outDir }
    const stale = await exportSharePackage({ ...options, snapshot: { markdown: 'unsaved', current: () => true } })
    expect(stale.problems).toContain('STALE_OR_UNSAVED_DOCUMENT')
    await expect(fs.stat(outDir)).rejects.toMatchObject({ code: 'ENOENT' })
    await fs.mkdir(outDir)
    await fs.writeFile(path.join(outDir, 'note.md'), 'existing')
    expect((await exportSharePackage(options)).ok).toBe(false)
    expect(await fs.readFile(path.join(outDir, 'note.md'), 'utf8')).toBe('existing')
    expect((await exportSharePackage({ ...options, documentName: '../other.md' })).ok).toBe(false)
  })

  it('copies assets, rewrites only the package copy and writes a portable manifest', async () => {
    const { root, project, assets } = await makeProject()
    const outDir = path.join(root, 'package')
    const result = await exportPackage(project, assets, outDir)
    expect(result.ok).toBe(true)
    expect(result.assetsCopied).toBe(1)
    expect(result.referencesRewritten).toBe(1)

    const output = await fs.readFile(path.join(outDir, 'note.md'), 'utf8')
    expect(output).toContain('![x](assets/images/x.png)')
    expect(output).toContain('![remote](https://example.test/r.png)')
    expect(await fs.readFile(path.join(project, 'docs', 'note.md'), 'utf8'))
      .toContain('![x](../assets/images/x.png)')

    const manifestText = await fs.readFile(path.join(outDir, 'inkchapter-images.json'), 'utf8')
    const manifest = JSON.parse(manifestText)
    expect(manifest.assetRoot).toBe('assets')
    expect(manifest.assets).toHaveLength(1)
    expect(manifest.assets[0].projectRelativePath).toBe('assets/images/x.png')
    expect(manifestText).not.toContain(project)
    expect(manifestText).not.toContain(root)
  })

  it('creates a valid zip archive with document, manifest and assets', async () => {
    const { root, project, assets } = await makeProject()
    const outDir = path.join(root, 'package-zip')
    const result = await exportPackage(project, assets, outDir, true)
    expect(result.ok).toBe(true)
    expect(result.zipPath).toBeTruthy()

    const buffer = await fs.readFile(result.zipPath as string)
    expect(buffer.readUInt32LE(0)).toBe(0x04034b50)
    const eocdOffset = buffer.length - 22
    expect(buffer.readUInt32LE(eocdOffset)).toBe(0x06054b50)
    expect(buffer.readUInt16LE(eocdOffset + 10)).toBe(3)
  })

  it('warns when local references are kept non-localized', async () => {
    const { root, project, assets } = await makeProject()
    const result = await exportSharePackage({
      documentPath: path.join(project, 'docs', 'note.md'),
      projectRoot: project,
      assetRoot: assets,
      outDir: path.join(root, 'package-raw'),
      localizeReferences: false,
    })
    expect(result.ok).toBe(true)
    expect(result.referencesRewritten).toBe(0)
    expect(result.warnings).toContain('LOCAL_REFERENCES_NOT_PORTABLE')
    expect(await fs.readFile(result.documentPath as string, 'utf8'))
      .toContain('../assets/images/x.png')
  })
})

describe('importSharePackage', () => {
  it('restores original relative directories and keeps remote URLs', async () => {
    const { root, project, assets } = await makeProject()
    const outDir = path.join(root, 'package')
    await exportPackage(project, assets, outDir)

    const targetProject = path.join(root, 'receiver')
    const targetAssets = path.join(targetProject, 'assets')
    const result = await importSharePackage({
      packageDir: outDir,
      targetProjectRoot: targetProject,
      targetAssetRoot: targetAssets,
    })
    expect(result.ok).toBe(true)
    expect(result.manifestUsed).toBe(true)
    expect(result.copied).toBe(1)
    expect(result.remoteKept).toBe(1)
    expect(result.documentPath).toBe(path.join(targetProject, 'note.md'))

    const output = await fs.readFile(result.documentPath as string, 'utf8')
    expect(output).toContain('![x](assets/images/x.png)')
    expect(output).toContain('![remote](https://example.test/r.png)')
    expect(await fs.readFile(path.join(targetAssets, 'images', 'x.png'), 'utf8')).toBe('X-IMAGE')
    const localAsset = result.assets.find(asset => asset.sha256)
    expect(localAsset?.originalFilename).toBe('x.png')
    const remoteAsset = result.assets.find(asset => asset.sha256 === null)
    expect(remoteAsset?.originalFilename).toBeNull()
    expect(remoteAsset?.locations[0].ownership).toBe('sender')
    expect(remoteAsset?.locations[0].deletable).toBe(false)
  })

  it('downloads remote images and uses only the real uploaded URL', async () => {
    const root = await makeRoot()
    const packageDir = path.join(root, 'package')
    await fs.mkdir(packageDir, { recursive: true })
    await fs.writeFile(path.join(packageDir, 'note.md'), '![r](https://example.test/r.png)\n')

    const fetchImpl: FetchLike = async () => new Response(new Uint8Array([1, 2, 3, 4]), {
      status: 200,
      headers: { 'content-type': 'image/png' },
    })
    const targetProject = path.join(root, 'receiver')
    const result = await importSharePackage({
      packageDir,
      targetProjectRoot: targetProject,
      targetAssetRoot: path.join(targetProject, 'assets'),
      downloadRemote: true,
      fetchImpl,
      uploadImpl: async () => 'https://cdn.example.test/real-new-url.png',
    })
    expect(result.ok).toBe(true)
    expect(result.downloaded).toBe(1)
    expect(result.uploaded).toBe(1)
    expect(result.manifestUsed).toBe(false)

    const output = await fs.readFile(result.documentPath as string, 'utf8')
    expect(output).toContain('![r](https://cdn.example.test/real-new-url.png)')
    const asset = result.assets[0]
    expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(asset.locations.map(location => location.type).sort()).toEqual(['github', 'github', 'local'])
    expect(asset.locations.find(location => location.type === 'github' && location.ownership === 'sender')?.deletable)
      .toBe(false)
    expect(asset.locations.find(location => location.type === 'github' && location.ownership === 'receiver')?.url)
      .toBe('https://cdn.example.test/real-new-url.png')
  })

  it('keeps a local reference and reports pending upload when no uploader is configured', async () => {
    const root = await makeRoot()
    const packageDir = path.join(root, 'package')
    await fs.mkdir(packageDir, { recursive: true })
    await fs.writeFile(path.join(packageDir, 'note.md'), '![r](https://example.test/r.png)\n')

    const result = await importSharePackage({
      packageDir,
      targetProjectRoot: path.join(root, 'receiver'),
      targetAssetRoot: path.join(root, 'receiver', 'assets'),
      downloadRemote: true,
      fetchImpl: async () => new Response(new Uint8Array([9, 9]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }),
    })
    expect(result.ok).toBe(true)
    expect(result.pendingUpload).toBe(1)
    expect(await fs.readFile(result.documentPath as string, 'utf8')).toContain('![r](assets/r.png)')
  })

  it('refuses to overwrite an existing target document by default', async () => {
    const root = await makeRoot()
    const packageDir = path.join(root, 'package')
    await fs.mkdir(packageDir, { recursive: true })
    await fs.writeFile(path.join(packageDir, 'note.md'), '# shared\n')
    const targetProject = path.join(root, 'receiver')
    await fs.mkdir(targetProject, { recursive: true })
    await fs.writeFile(path.join(targetProject, 'note.md'), '# existing\n')

    const result = await importSharePackage({
      packageDir,
      targetProjectRoot: targetProject,
      targetAssetRoot: path.join(targetProject, 'assets'),
    })
    expect(result.ok).toBe(false)
    expect(result.problems).toContain('TARGET_DOCUMENT_EXISTS')
    expect(await fs.readFile(path.join(targetProject, 'note.md'), 'utf8')).toBe('# existing\n')
  })
})

describe('sanitizeShareFilename', () => {
  it('strips traversal, forbidden characters and Windows reserved names', () => {
    expect(sanitizeShareFilename('../../CON.png')).toBe('_CON.png')
    expect(sanitizeShareFilename('a<b>:c?.png')).toBe('a_b__c_.png')
    expect(sanitizeShareFilename('name. ')).toBe('name')
    expect(sanitizeShareFilename('', 'image')).toBe('image')
  })

  it('limits very long names while keeping the extension', () => {
    const name = sanitizeShareFilename(`${'a'.repeat(200)}.png`)
    expect(name.length).toBeLessThanOrEqual(120)
    expect(name.endsWith('.png')).toBe(true)
  })
})

it('preserves one pair of brackets on shared paths and encodes spaces for HTML',async()=>{
  const {root,project,assets}=await makeProject()
  await fs.writeFile(path.join(assets,'images','chart 1.png'),'chart')
  const md='![a][k] ![b][k]\n\n[k]: <../assets/images/chart 1.png> "shared"\n\n<img src="../assets/images/chart 1.png">'
  await fs.writeFile(path.join(project,'docs','note.md'),md)
  const copy=await exportPackage(project,assets,path.join(root,'portable'))
  expect(await fs.readFile(copy.documentPath!,'utf8')).toBe('![a][k] ![b][k]\n\n[k]: <assets/images/chart 1.png> "shared"\n\n<img src="assets/images/chart%201.png">')
})

it('leaves the destination reusable when the editor changes after images have been copied',async()=>{
  const {root,project,assets}=await makeProject()
  const documentPath=path.join(project,'docs','note.md'),outDir=path.join(root,'portable')
  const markdown=await fs.readFile(documentPath,'utf8')
  const live=()=>!require('node:fs').readdirSync(root).some((name:string)=>name.startsWith('.inkchapter-share-') &&
    require('node:fs').existsSync(path.join(root,name,'assets','images','x.png')))
  const result=await exportSharePackage({projectRoot:project,assetRoot:assets,documentPath,outDir,snapshot:{markdown,current:live}})
  expect(result.problems).toContain('STALE_OR_UNSAVED_DOCUMENT')
  expect(await fs.readdir(root)).toEqual(['project'])
  expect((await exportPackage(project,assets,outDir)).ok).toBe(true)
})

it('does not overwrite a colliding suffix or copy one shared file four times',async()=>{
  const {root,project,assets}=await makeProject()
  const source=path.join(assets,'images','chart 1.png')
  await fs.writeFile(source,'picture')
  const digest=require('node:crypto').createHash('sha256').update('picture').digest('hex').slice(0,8)
  const md='![a][k] ![b][k]\n\n[k]: <../assets/images/chart 1.png> "shared"\n\n<img src="../assets/images/chart 1.png">\n\n![c](<../assets/images/chart 1.png>)'
  await fs.writeFile(path.join(project,'docs','note.md'),md)
  const packageDir=path.join(root,'portable')
  expect((await exportPackage(project,assets,packageDir)).ok).toBe(true)
  const targetProjectRoot=path.join(root,'receiver'), targetAssetRoot=path.join(targetProjectRoot,'assets')
  const folder=path.join(targetAssetRoot,'images')
  await fs.mkdir(folder,{recursive:true})
  const sentinels=['chart 1.png','chart 1-'+digest+'.png']
  for (const file of sentinels) await fs.writeFile(path.join(folder,file),'sentinel')
  const r=await importSharePackage({packageDir,targetProjectRoot,targetAssetRoot})
  expect(r).toMatchObject({ok:true,copied:1,manifestUsed:true})
  for (const file of sentinels) expect(await fs.readFile(path.join(folder,file),'utf8')).toBe('sentinel')
  const text=await fs.readFile(r.documentPath!,'utf8')
  expect(text).toContain('[k]: <assets/images/chart 1-'+digest+'-1.png> "shared"')
  expect(text).toContain('src="assets/images/chart%201-'+digest+'-1.png"')
})

it('does not publish over a document created while an import was waiting',async()=>{
  const root=await makeRoot(),packageDir=path.join(root,'package'),targetProjectRoot=path.join(root,'receiver')
  await fs.mkdir(packageDir);await fs.mkdir(targetProjectRoot)
  const target=path.join(targetProjectRoot,'note.md')
  await fs.writeFile(path.join(packageDir,'note.md'),'![r](https://example.test/r.png)')
  const r=await importSharePackage({packageDir,targetProjectRoot,targetAssetRoot:path.join(targetProjectRoot,'assets'),
    downloadRemote:true,fetchImpl:async()=>{
      await fs.writeFile(target,'new user content')
      return new Response(new Uint8Array([9,9]),{status:200,headers:{'content-type':'image/png'}})
    }})
  expect(r.ok).toBe(false)
  expect(await fs.readFile(target,'utf8')).toBe('new user content')
})

describe('share receipt integrity', () => {
  async function receipt() {
    const {root, project, assets} = await makeProject()
    const packageDir = path.join(root, 'package')
    const targetProjectRoot = path.join(root, 'received')
    const targetAssetRoot = path.join(targetProjectRoot, 'assets')
    await exportPackage(project, assets, packageDir)
    const file = path.join(packageDir, 'inkchapter-images.json')
    const manifest = JSON.parse(await fs.readFile(file, 'utf8'))
    return { file, manifest, options: {packageDir, targetProjectRoot, targetAssetRoot} }
  }

  it.each(['invalid', 'duplicate', 'missing entry', 'two documents'])('does not downgrade a %s package to unchecked copying', async variant => {
    const { file, manifest, options } = await receipt()
    if (variant === 'duplicate') manifest.assets.unshift({...manifest.assets[0], sha256:'0'.repeat(64)})
    if (variant === 'missing entry') manifest.assets = []
    if (variant === 'two documents') await fs.writeFile(path.join(options.packageDir, 'b.md'), '# second')
    await fs.writeFile(file, variant === 'invalid' ? '{' : JSON.stringify(manifest))
    const result = await importSharePackage({...options,confirmNewProject:()=>true})
    expect(result.ok).toBe(false)
    await expect(fs.stat(options.targetProjectRoot)).rejects.toMatchObject({code:'ENOENT'})
  })

  it.each(['cancel', 'source', 'target', 'manifest', 'aborted'])('verifies %s at publication and keeps foreign bytes', async variant => {
    const { file, options } = await receipt()
    const signal = new AbortController()
    const result = await importSharePackage({ ...options, signal:signal.signal,
      confirmNewProject: () => variant !== 'cancel',
      uploadImpl: async ({filePath}) => {
        if (variant === 'source') await fs.writeFile(path.join(options.packageDir, 'assets/images/x.png'), 'changed')
        if (variant === 'target') await fs.writeFile(filePath, 'user replacement')
        if (variant === 'manifest') await fs.writeFile(file, '{}')
        if (variant === 'aborted') signal.abort()
        return 'https://example.test/test.png'
      },
    })
    expect(result.ok).toBe(false)
    await expect(fs.stat(path.join(options.targetProjectRoot, 'note.md'))).rejects.toMatchObject({code:'ENOENT'})
    if (variant === 'target') {
      expect(await fs.readFile(path.join(options.targetAssetRoot, 'images/x.png'), 'utf8')).toBe('user replacement')
    } else await expect(fs.stat(options.targetProjectRoot)).rejects.toMatchObject({code:'ENOENT'})
  })

  it('does not remove a reused local file after a later image fails validation', async () => {
    const { options } = await receipt()
    const old = path.join(options.targetAssetRoot, 'images/x.png')
    await fs.mkdir(path.dirname(old), {recursive:true})
    await fs.writeFile(old, 'X-IMAGE')
    await fs.appendFile(path.join(options.packageDir,'note.md'), '\n\n![absent](missing.png)')
    expect((await importSharePackage(options)).ok).toBe(false)
    expect(await fs.readFile(old,'utf8')).toBe('X-IMAGE')
  })
})

it.each(['invalid', 'utf16', 'bom', 'plain'])('round-trips %s Markdown losslessly or declines both share operations', async mode => {
  const {root,project,assets} = await makeProject()
  const doc = path.join(project,'docs','note.md')
  const content = '# 说明\r\n\r\n正文\r\n'
  const bytes = mode === 'invalid' ? Buffer.from([35,32,0xff,13,10])
    : mode === 'utf16' ? Buffer.from(content,'utf16le') : Buffer.from((mode === 'bom' ? '\ufeff' : '')+content)
  await fs.writeFile(doc, new Uint8Array(bytes))
  const targetProjectRoot = path.join(root,'received')
  const exported = await exportPackage(project, assets, path.join(root,'shared'))
  const imported = await importSharePackage({packageDir:path.dirname(doc), targetProjectRoot, targetAssetRoot:path.join(targetProjectRoot,'assets')})
  for (const result of [exported, imported]) {
    if (mode === 'invalid' || mode === 'utf16') {
      expect(result.problems).toContain('DOCUMENT_ENCODING_UNSUPPORTED')
      expect(result.documentPath).toBeNull()
    } else expect(await fs.readFile(result.documentPath!)).toEqual(bytes)
  }
  expect(await fs.readFile(doc)).toEqual(bytes)
})

it('does not publish a localized package with an omitted image, even without an editor snapshot', async () => {
  const { root, project, assets } = await makeProject()
  await fs.appendFile(path.join(project, 'docs', 'note.md'), '\n![missing](../assets/missing.png)')
  const result = await exportPackage(project, assets, path.join(root, 'out'), true)
  expect(result.problems).toContain('INCOMPLETE_ASSET_SCAN')
  expect(await fs.readdir(root)).toEqual(['project'])
})

it('rejects an image edited after staging and leaves the new source intact', async () => {
  const { root, project, assets } = await makeProject()
  const documentPath = path.join(project, 'docs', 'note.md')
  const markdown = await fs.readFile(documentPath, 'utf8')
  const source = path.join(assets, 'images', 'x.png')
  const io = require('node:fs') as typeof import('node:fs')
  const current = () => {
    if (io.readdirSync(root).some(name => name.startsWith('.inkchapter-share-') &&
        io.existsSync(path.join(root, name, 'assets', 'images', 'x.png')))) io.writeFileSync(source, 'CHANGED')
    return true
  }
  const result = await exportSharePackage({ projectRoot: project, assetRoot: assets, documentPath,
    outDir: path.join(root, 'out'), zip: true, snapshot: { markdown, current } })
  expect(result.problems).toContain('SOURCE_IMAGE_CHANGED')
  expect(await fs.readFile(source, 'utf8')).toBe('CHANGED')
  expect(await fs.readdir(root)).toEqual(['project'])
})

it('rechecks policy and source after staging without publishing an invalid package', async () => {
  const { root, project, assets } = await makeProject()
  const documentPath = path.join(project, 'docs', 'note.md')
  const markdown = await fs.readFile(documentPath, 'utf8')
  for (const change of ['policy', 'disk']) {
    const outDir = path.join(root, 'export')
    let staged = false
    const result = await exportSharePackage({ documentPath, projectRoot: project, assetRoot: assets, outDir,
      snapshot: { markdown, current: () => true, revalidatePolicy: async () => {
        const folder = (await fs.readdir(root)).find(name => name.startsWith('.inkchapter-share-'))
        if (!folder || !(await fs.readdir(path.join(root, folder))).includes('note.md')) return true
        staged = true
        if (change === 'disk') await fs.writeFile(documentPath, 'external edit')
        return change !== 'policy'
      } } })
    expect(staged).toBe(true)
    expect(result.problems).toContain('STALE_OR_UNSAVED_DOCUMENT')
    expect(await fs.readdir(root)).toEqual(['project'])
    expect(await fs.readFile(documentPath, 'utf8')).toBe(change === 'disk' ? 'external edit' : markdown)
  }
})
