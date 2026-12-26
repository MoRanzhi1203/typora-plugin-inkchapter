import { createHash } from 'node:crypto'
import { describe, it, expect, afterEach } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { createRequire } from 'node:module'
import { resolveImageDataPaths } from './image-data-paths'
import { resolveImageSettings, type ImageSettings } from './image-settings'
import { ImageAssetService } from './image-asset-service'
import { ImageTransferTaskStore } from './image-transfer-task-store'
import {
  ImageUploadService,
  buildPicGoPackageDirs,
  defaultPicGoLoader,
  parseNpmPrefix,
  toPicGoImportSpecifier,
  type PicGoConstructorLike,
} from './image-upload-service'
import type { ImageCredentialStore } from './image-credential-store'

const roots: string[] = []

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inkchapter-upload-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

const PROFILE = {
  remoteProfileId: 'github-default',
  provider: 'github' as const,
  owner: 'octocat',
  repository: 'image-bed',
  branch: 'main',
  remoteDirectory: 'images',
  urlStrategy: 'raw' as const,
  customUrlBase: '',
  credentialReferenceId: 'image.github.default',
  enabled: true,
}

function makeSettings(overrides: Record<string, unknown> = {}): ImageSettings {
  return resolveImageSettings({
    enabled: true,
    initialized: true,
    uploadService: 'github',
    remoteProfiles: [PROFILE],
    defaultRemoteProfileId: PROFILE.remoteProfileId,
    ...overrides,
  })
}

function fakeLoader(result: unknown, onUpload?: (files: string[]) => void, persistToken = false): {
  loader: () => Promise<PicGoConstructorLike>
  uploaded: string[][]
  instances: Array<{ configPath?: string; tokenAtUpload: string | null; tokenAfterUpload: string | null }>
} {
  const uploaded: string[][] = []
  const instances: Array<{ configPath?: string; tokenAtUpload: string | null; tokenAfterUpload: string | null }> = []
  class FakePicGo {
    private config: Record<string, unknown> = {}
    constructor(public configPath?: string) {}
    setConfig(values: Record<string, unknown>): void {
      for (const [key, value] of Object.entries(values)) this.config[key] = value
    }
    unsetConfig(): void {
      delete this.config['picBed.github.token']
    }
    async upload(files?: string[]): Promise<unknown> {
      const list = files ?? []
      uploaded.push(list)
      onUpload?.(list)
      const record = {
        configPath: this.configPath,
        tokenAtUpload: (this.config['picBed.github.token'] as string | undefined) ?? null,
        tokenAfterUpload: null as string | null,
      }
      instances.push(record)
      record.tokenAfterUpload = (this.config['picBed.github.token'] as string | undefined) ?? null
      if (persistToken && this.configPath) {
        // 模拟第三方上传器错误地调用 saveConfig，把 Token 写回 JSON。
        await fs.writeFile(this.configPath, JSON.stringify({
          picBed: { current: 'github', github: { token: this.config['picBed.github.token'] } },
        }), 'utf8')
      }
      return result
    }
  }
  return { loader: async () => FakePicGo, uploaded, instances }
}

const SECRET = 'ghp_test_token_1234567890'

function fakeCredentials(overrides: Partial<ImageCredentialStore> = {}): ImageCredentialStore {
  return {
    backend: 'windows-dpapi',
    async status() { return { configured: true, backend: 'windows-dpapi', updatedAt: 1 } },
    async read() { return { ok: true, secret: SECRET } },
    async write() { return { ok: true } },
    async delete() { return { ok: true } },
    ...overrides,
  }
}

/** Model the exact file separately from the optional directory scan. */
function destinationRequest(read: () => Uint8Array | number, other?: import('./github-connection-test').GitHubJsonRequester, metadata?: Record<string,unknown>): import('./github-connection-test').GitHubJsonRequester {
  return async input => {
    if (/^\/repos\/[^/]+\/[^/]+$/.test(input.path)) return { status:200, json: {
      id:7, full_name:input.path.slice(7), private:false, visibility:'public', archived:false, permissions:{push:true}, default_branch:'trunk', ...metadata } }
    if (input.path.includes('/branches/')) return { status:200, json:{name:input.path.split('/').pop()} }
    const target = /\/contents\/(images\/\d{8}-\d{6}-[a-f0-9]+\.png)\?ref=/.exec(input.path)?.[1]
    if (!target) return other ? other(input) : { status: 404, json: null }
    const bytes = read()
    if (typeof bytes === 'number') return { status: bytes, json: null }
    return { status: 200, json: { type: 'file', path: target, sha: 'a'.repeat(40), size: bytes.length,
      encoding: 'base64', content: Buffer.from(bytes).toString('base64') } }
  }
}

async function setup(options: {
  metadata?: Record<string,unknown>
  fetchImpl?: import('./image-remote-fetch').FetchLike
  destination?: () => Uint8Array | number
  settings?: ImageSettings
  result?: unknown
  withConfig?: boolean
  config?: Record<string, unknown>
  credentials?: ImageCredentialStore
  githubRequest?: import('./github-connection-test').GitHubJsonRequester
  loadPicGo?: () => Promise<PicGoConstructorLike>
  persistToken?: boolean
  remoteIndexEnabled?: boolean
} = {}) {
  const root = await makeRoot()
  const settings = options.settings ?? makeSettings()
  const paths = resolveImageDataPaths(root, {
    settings,
    env: { localAppData: path.join(root, 'local'), tempDir: path.join(root, 'temp') },
  })
  if (options.withConfig !== false) {
    await fs.mkdir(path.dirname(path.join(paths.dataRoot, 'picgo', 'config.json')), { recursive: true })
    await fs.writeFile(
      path.join(paths.dataRoot, 'picgo', 'config.json'),
      JSON.stringify(options.config ?? { picBed: { current: 'github' } }),
      'utf8',
    )
  }
  await fs.mkdir(root, { recursive: true })
  const sourcePath = path.join(root, '中文 空格#1.png')
  await fs.writeFile(sourcePath, SOURCE_BYTES)

  const assets = new ImageAssetService(paths)
  const tasks = new ImageTransferTaskStore(path.join(paths.dataRoot, 'transfer-tasks.json'))
  const { loader, uploaded, instances } = fakeLoader(
    options.result ?? [{ imgUrl: 'https://example.test/images/ok.png' }],
    undefined,
    options.persistToken === true,
  )
  let written = false
  const service = new ImageUploadService({
    paths,
    assets,
    tasks,
    credentials: options.credentials ?? fakeCredentials(),
    githubRequest: destinationRequest(options.destination ?? (() => written ? SOURCE_BYTES : 404), options.githubRequest, options.metadata),
    fetchImpl: options.fetchImpl ?? (async () => new Response(new Uint8Array(SOURCE_BYTES))),
    // 单元测试默认关闭远程索引，避免访问真实 api.github.com；需要时显式开启。
    remoteIndexEnabled: options.remoteIndexEnabled ?? false,
    readSettings: () => settings,
    loadPicGo: async () => {
      const Adapter = await (options.loadPicGo ?? loader)()
      return class extends Adapter {
        async upload(files?: string[]) {
          const result = await super.upload(files)
          written = Array.isArray(result) && result.length > 0
          return result
        }
      }
    },
    now: () => new Date(Date.UTC(2026, 10, 4, 1, 2, 3)),
  })
  return { root, paths, settings, sourcePath, assets, tasks, service, uploaded, instances }
}

describe('ImageUploadService', () => {
  it('never falls back to an unchecked upload for a gallery with restricted visibility', async () => {
    const settings = makeSettings()
    settings.remoteProfiles[0].visibility = 'private'
    const h = await setup({ settings })
    expect(await h.service.uploadLocalFile({ filePath: h.sourcePath })).toMatchObject({ ok: false, errorCode: 'REMOTE_UNVERIFIED' })
    expect(h.uploaded).toHaveLength(0)
  })
  it('blocks a staged upload if another window revoked the policy while the loader was pending', async () => {
    const fake = fakeLoader([{ imgUrl: 'https://example.test/test.png' }])
    let allowed = true
    const { service, sourcePath } = await setup({ loadPicGo: async () => { allowed = false; return fake.loader() } })
    const result = await service.uploadLocalFile({ filePath: sourcePath, revalidatePolicy: async () => allowed })
    expect(result.ok).toBe(false)
    expect(fake.uploaded).toEqual([])
  })

  it('keeps the remote outcome but withholds a stale URL after revocation', async () => {
    let allowed = true
    const fake = fakeLoader([{ imgUrl: 'https://example.test/test.png' }], () => { allowed = false })
    const { service, sourcePath } = await setup({ loadPicGo: fake.loader })
    const result = await service.uploadLocalFile({ filePath: sourcePath, revalidatePolicy: async () => allowed })
    expect(fake.uploaded).toHaveLength(1)
    expect(result).toMatchObject({ ok: false, errorCode: 'SOURCE_CHANGED' })
    expect(result).not.toHaveProperty('url')
  })

  it('uploads a safe staged copy, records the remote location and keeps the source file', async () => {
    const { paths, sourcePath, service, assets, tasks, uploaded, instances } = await setup()
    const result = await service.uploadLocalFile({ filePath: sourcePath })

    expect(result.ok).toBe(true)
    expect(instances[0].tokenAtUpload).toBe(SECRET)
    const configRaw = await fs.readFile(path.join(paths.dataRoot, 'picgo', 'config.json'), 'utf8')
    expect(configRaw).not.toContain(SECRET)
    const config = JSON.parse(configRaw) as { picBed: { github: Record<string, unknown> } }
    expect(config.picBed.github).toEqual(expect.objectContaining({
      repo: 'octocat/image-bed',
      branch: 'main',
      path: 'images/',
    }))
    expect(config.picBed.github.token).toBeUndefined()
    if (!result.ok) throw new Error('expected success')
    expect(result.url).toBe('https://raw.githubusercontent.com/octocat/image-bed/main/' + result.remotePath)
    expect(result.remotePath).toMatch(/^images\/20261104-010203-[0-9a-f]{10}\.png$/)

    await expect(fs.access(sourcePath)).resolves.toBeUndefined()

    const stagedName = path.basename(uploaded[0][0])
    expect(stagedName).toMatch(/^20261104-010203-[0-9a-f]{10}\.png$/)
    await expect(fs.readdir(paths.stagingRoot)).resolves.toEqual([])

    const stored = await assets.list()
    expect(stored).toHaveLength(1)
    expect(stored[0].remoteLocations).toEqual([
      expect.objectContaining({ remoteUrl: result.url }),
    ])

    const taskList = await tasks.list()
    expect(taskList).toHaveLength(1)
    expect(taskList[0].status).toBe('succeeded')
    expect(taskList[0].locationId).toBeTruthy()
  })

  it('scrubs a token persisted by a third-party uploader after the upload', async () => {
    const { paths, sourcePath, service } = await setup({ persistToken: true })
    const result = await service.uploadLocalFile({ filePath: sourcePath })

    expect(result.ok).toBe(true)
    const raw = await fs.readFile(path.join(paths.dataRoot, 'picgo', 'config.json'), 'utf8')
    expect(raw).not.toContain(SECRET)
    expect(raw).not.toContain('"token"')
  })

  it('treats an empty PicGo result as failure and keeps source + task failed', async () => {
    const { sourcePath, service, tasks } = await setup({ result: [] })
    const result = await service.uploadLocalFile({ filePath: sourcePath })

    expect(result).toEqual(expect.objectContaining({ ok: false, errorCode: 'PICGO_EMPTY_RESULT' }))
    await expect(fs.access(sourcePath)).resolves.toBeUndefined()
    const taskList = await tasks.list()
    expect(taskList[0].status).toBe('failed')
    expect(taskList[0].errorCode).toBe('PICGO_EMPTY_RESULT')
    expect(taskList[0].attempt).toBe(1)
  })

  it('surfaces a PicGo 3.x Error return instead of reporting an empty result', async () => {
    const { sourcePath, service, tasks } = await setup({
      result: new Error('GitHub API 401 Bad credentials'),
    })
    const result = await service.uploadLocalFile({ filePath: sourcePath })

    expect(result).toEqual(expect.objectContaining({ ok: false, errorCode: 'PICGO_UPLOAD_FAILED' }))
    if (result.ok) throw new Error('expected failure')
    expect(result.message).toContain('401')
    expect(result.message).not.toContain(SECRET)
    await expect(fs.access(sourcePath)).resolves.toBeUndefined()
    const taskList = await tasks.list()
    expect(taskList[0].status).toBe('failed')
    expect(taskList[0].errorCode).toBe('PICGO_UPLOAD_FAILED')
  })

  it('allows an explicit retry after a failed PicGo request and keeps the source intact', async () => {
    const uploads: string[][] = []
    const { sourcePath, service, tasks } = await setup({
      loadPicGo: async () => class {
        setConfig(): void {}
        unsetConfig(): void {}
        async upload(files?: string[]): Promise<unknown> {
          uploads.push(files ?? [])
          return uploads.length === 1
            ? new Error('temporary network failure')
            : [{ imgUrl: 'https://example.test/images/retried.png' }]
        }
      },
    })

    const first = await service.uploadLocalFile({ filePath: sourcePath })
    expect(first).toEqual(expect.objectContaining({ ok: false, errorCode: 'PICGO_UPLOAD_FAILED' }))
    await expect(fs.access(sourcePath)).resolves.toBeUndefined()

    const second = await service.uploadLocalFile({ filePath: sourcePath })
    expect(second).toEqual(expect.objectContaining({
      ok: true,
      url: expect.stringMatching(/^https:\/\/raw[.]githubusercontent[.]com\/octocat\/image-bed\/main\/images\/20261104-010203-[0-9a-f]{10}[.]png$/),
      resultKind: 'UPLOADED_NEW',
      uploadTransfers: 1,
    }))
    expect(uploads).toHaveLength(2)
    expect((await tasks.list()).map(task => task.status)).toEqual(['failed', 'succeeded'])
    await expect(fs.access(sourcePath)).resolves.toBeUndefined()
  })

  it('keeps an object-shaped PicGo uploader config intact', async () => {
    const initialUploader = {
      github: { configList: [{ repo: 'octocat/image-bed' }], defaultId: 'abc' },
    }
    const { paths, sourcePath, service } = await setup({
      config: { picBed: { current: 'github' }, uploader: initialUploader, picgoPlugins: {} },
    })
    const result = await service.uploadLocalFile({ filePath: sourcePath })
    expect(result.ok).toBe(true)

    const config = JSON.parse(
      await fs.readFile(path.join(paths.dataRoot, 'picgo', 'config.json'), 'utf8'),
    ) as { uploader: unknown }
    expect(config.uploader).toEqual(initialUploader)
  })

  it('refuses to upload when the service is none without touching the file', async () => {
    const { sourcePath, service, uploaded } = await setup({
      settings: makeSettings({ uploadService: 'none' }),
    })
    const result = await service.uploadLocalFile({ filePath: sourcePath })

    expect(result).toEqual(expect.objectContaining({ ok: false, errorCode: 'UPLOAD_SERVICE_NONE' }))
    expect(uploaded).toHaveLength(0)
    await expect(fs.access(sourcePath)).resolves.toBeUndefined()
  })

  it('creates a token-free private PicGo config when none exists', async () => {
    const { paths, sourcePath, service } = await setup({ withConfig: false })
    const result = await service.uploadLocalFile({ filePath: sourcePath })

    expect(result.ok).toBe(true)
    const configRaw = await fs.readFile(path.join(paths.dataRoot, 'picgo', 'config.json'), 'utf8')
    expect(configRaw).not.toContain(SECRET)
    expect(configRaw).not.toContain('"token"')
    expect((JSON.parse(configRaw) as { picBed: { current: string } }).picBed.current).toBe('github')
  })

  it('refuses to upload when no credential is stored', async () => {
    const { sourcePath, service, uploaded, tasks } = await setup({
      credentials: fakeCredentials({
        async read() { return { ok: false, code: 'CREDENTIAL_NOT_FOUND' } },
      }),
    })
    const result = await service.uploadLocalFile({ filePath: sourcePath })

    expect(result).toEqual(expect.objectContaining({ ok: false, errorCode: 'CREDENTIAL_MISSING' }))
    expect(uploaded).toHaveLength(0)
    await expect(fs.access(sourcePath)).resolves.toBeUndefined()
    expect(await tasks.list()).toHaveLength(0)
  })

  it('blocks upload when the OS credential backend is unavailable', async () => {
    const { sourcePath, service, uploaded } = await setup({
      credentials: fakeCredentials({ backend: 'unavailable' }),
    })
    const result = await service.uploadLocalFile({ filePath: sourcePath })

    expect(result).toEqual(expect.objectContaining({ ok: false, errorCode: 'CREDENTIAL_UNAVAILABLE' }))
    expect(uploaded).toHaveLength(0)
  })

  it('reports a credential read failure without falling back to plaintext', async () => {
    const { sourcePath, service, uploaded } = await setup({
      credentials: fakeCredentials({
        async read() { return { ok: false, code: 'CREDENTIAL_READ_FAILED' } },
      }),
    })
    const result = await service.uploadLocalFile({ filePath: sourcePath })

    expect(result).toEqual(expect.objectContaining({ ok: false, errorCode: 'CREDENTIAL_READ_FAILED' }))
    expect(uploaded).toHaveLength(0)
  })

  it('resolves the repository default branch when the profile branch is empty', async () => {
    const { sourcePath, service, paths } = await setup({
      settings: makeSettings({
        remoteProfiles: [{ ...PROFILE, branch: '' }],
        defaultRemoteProfileId: PROFILE.remoteProfileId,
      }),
      githubRequest: async () => ({ status: 200, json: { default_branch: 'trunk' } }),
    })
    const result = await service.uploadLocalFile({ filePath: sourcePath })

    expect(result.ok).toBe(true)
    const configRaw = await fs.readFile(path.join(paths.dataRoot, 'picgo', 'config.json'), 'utf8')
    expect((JSON.parse(configRaw) as { picBed: { github: { branch: string } } }).picBed.github.branch)
      .toBe('trunk')
  })

  it('refuses to upload when PicGo cannot accept an in-memory token', async () => {
    const { sourcePath, service, uploaded } = await setup({
      loadPicGo: async () => class {
        async upload(): Promise<unknown> { return [] }
      },
    })
    const result = await service.uploadLocalFile({ filePath: sourcePath })

    expect(result).toEqual(expect.objectContaining({
      ok: false,
      errorCode: 'PICGO_TOKEN_INJECTION_UNSUPPORTED',
    }))
    expect(uploaded).toHaveLength(0)
    await expect(fs.access(sourcePath)).resolves.toBeUndefined()
  })

  it('does not silently fall back to another profile when the default is disabled', async () => {
    const { sourcePath, service, uploaded } = await setup({
      settings: makeSettings({
        remoteProfiles: [
          { ...PROFILE, remoteProfileId: 'default-disabled', enabled: false },
          { ...PROFILE, remoteProfileId: 'other-enabled', enabled: true },
        ],
        defaultRemoteProfileId: 'default-disabled',
      }),
    })
    const result = await service.uploadLocalFile({ filePath: sourcePath })

    expect(result).toEqual(expect.objectContaining({ ok: false, errorCode: 'REMOTE_PROFILE_MISSING' }))
    expect(uploaded).toHaveLength(0)
    await expect(fs.access(sourcePath)).resolves.toBeUndefined()
  })

  it('reports an invalid remote directory without uploading', async () => {
    const { sourcePath, service, uploaded } = await setup({
      settings: makeSettings({
        remoteProfiles: [{ ...PROFILE, remoteDirectory: 'bad#dir' }],
        defaultRemoteProfileId: PROFILE.remoteProfileId,
      }),
    })
    const result = await service.uploadLocalFile({ filePath: sourcePath })

    expect(result).toEqual(expect.objectContaining({ ok: false, errorCode: 'REMOTE_PATH_INVALID' }))
    expect(uploaded).toHaveLength(0)
    await expect(fs.access(sourcePath)).resolves.toBeUndefined()
  })

  it('reports index write failure after a successful upload without deleting the source', async () => {
    const { sourcePath, service, assets, tasks } = await setup()
    assets.recordRemoteLocation = async () => { throw new Error('EACCES: denied') }

    const result = await service.uploadLocalFile({ filePath: sourcePath })

    expect(result).toEqual(expect.objectContaining({ ok: false, errorCode: 'INDEX_WRITE_FAILED' }))
    await expect(fs.access(sourcePath)).resolves.toBeUndefined()
    expect((await tasks.list())[0].status).toBe('failed')
    expect((await tasks.list())[0].errorCode).toBe('INDEX_WRITE_FAILED')
  })

  it('leaves the Typora profile path empty when APPDATA is unavailable', async () => {
    const { paths, assets } = await setup()
    const saved = process.env.APPDATA
    delete process.env.APPDATA
    try {
      const service = new ImageUploadService({
        paths,
        assets,
        readSettings: () => makeSettings(),
        loadPicGo: fakeLoader([]).loader,
      })
      expect(service.getTyporaProfilePath()).toBe('')
      await expect(service.readTyporaImagePreferences()).resolves.toEqual({
        insertMode: 'unknown',
        uploader: null,
      })
    } finally {
      if (saved === undefined) delete process.env.APPDATA
      else process.env.APPDATA = saved
    }
  })

  it('exposes the Typora upload-mode conflict without modifying any preference', async () => {
    const { root, service } = await setup({ settings: makeSettings({ uploadService: 'none' }) })
    const profilePath = path.join(root, 'profile.data')
    await fs.writeFile(
      profilePath,
      Buffer.from(JSON.stringify({ image_save_location: 'ipic', image_uploader: 'picgo-cli' }), 'utf8').toString('hex'),
      'utf8',
    )
    const conflict = await new ImageUploadService({
      paths: resolveImageDataPaths(root, { settings: makeSettings({ uploadService: 'none' }) }),
      assets: new ImageAssetService(resolveImageDataPaths(root, { settings: makeSettings({ uploadService: 'none' }) })),
      readSettings: () => makeSettings({ uploadService: 'none' }),
      loadPicGo: fakeLoader([]).loader,
      typoraProfilePath: profilePath,
    }).inspectInsertModeConflict()

    expect(conflict.hasConflict).toBe(true)
    expect(conflict.message).toContain('上传图片')
    expect(service.getTyporaProfilePath()).not.toBe(profilePath)
  })

  it('never sends a remote HTTPS URL into the local-file/PicGo pipeline', async () => {
    const { service, uploaded } = await setup()
    const result = await service.uploadLocalFile({
      filePath: 'https://raw.githubusercontent.com/example/a.png',
    })
    expect(result).toEqual(expect.objectContaining({
      ok: false,
      errorCode: 'REMOTE_URL_NOT_LOCAL_FILE',
    }))
    expect(uploaded).toHaveLength(0)
  })
})

describe('toPicGoImportSpecifier', () => {
  it('keeps bare package names and already-qualified specifiers', () => {
    expect(toPicGoImportSpecifier('')).toBe('picgo')
    expect(toPicGoImportSpecifier('picgo')).toBe('picgo')
    expect(toPicGoImportSpecifier('file:///opt/picgo/index.js')).toBe('file:///opt/picgo/index.js')
  })

  it('converts absolute and relative paths to file URLs', () => {
    expect(toPicGoImportSpecifier(path.resolve('node_modules', 'picgo')).startsWith('file://')).toBe(true)
    expect(toPicGoImportSpecifier('./local-picgo.js').startsWith('file://')).toBe(true)
  })
})

describe('global PicGo discovery', () => {
  it('loads a CJS PicGo module through the Typora reqnode loader', async () => {
    const root = await makeRoot()
    const modulePath = path.join(root, 'picgo-fake.cjs')
    await fs.writeFile(modulePath, 'module.exports = { PicGo: class FakePicGo {} }', 'utf8')

    const nodeRequire = createRequire(import.meta.url)
    const globals = globalThis as { reqnode?: unknown; require?: unknown }
    const previousReqnode = globals.reqnode
    const previousEnv = process.env.INKCHAPTER_PICGO_MODULE
    globals.reqnode = (id: string) => nodeRequire(id)
    process.env.INKCHAPTER_PICGO_MODULE = modulePath
    try {
      const ctor = await defaultPicGoLoader()
      expect(typeof ctor).toBe('function')
      expect(ctor.name).toBe('FakePicGo')
    } finally {
      if (previousReqnode === undefined) delete globals.reqnode
      else globals.reqnode = previousReqnode
      if (previousEnv === undefined) delete process.env.INKCHAPTER_PICGO_MODULE
      else process.env.INKCHAPTER_PICGO_MODULE = previousEnv
    }
  })

  it('parses npm prefix from .npmrc', () => {
    expect(parseNpmPrefix('registry=https://registry.npmjs.org/\nprefix=X:\\tools\\node-runtime\n')).toBe('X:\\tools\\node-runtime')
    expect(parseNpmPrefix('prefix = "D:/node"')).toBe('D:/node')
    expect(parseNpmPrefix('registry=https://example.test')).toBeNull()
    expect(parseNpmPrefix(null)).toBeNull()
  })

  it('prefers NPM_CONFIG_PREFIX over .npmrc and lists standard global roots', () => {
    const prefix = path.resolve('fake-npm-prefix')
    const appData = path.resolve('fake-appdata')
    const programFiles = path.resolve('fake-program-files')
    const dirs = buildPicGoPackageDirs({
      env: { NPM_CONFIG_PREFIX: prefix, APPDATA: appData, ProgramFiles: programFiles },
      homeDir: path.resolve('fake-home'),
      npmrc: `prefix=${path.resolve('ignored-prefix')}`,
    })
    expect(dirs).toEqual([
      path.join(prefix, 'node_modules', 'picgo'),
      path.join(appData, 'npm', 'node_modules', 'picgo'),
      path.join(programFiles, 'nodejs', 'node_modules', 'picgo'),
    ])
  })

  it('falls back to the .npmrc prefix when no env prefix exists', () => {
    const prefix = path.resolve('custom-node')
    const dirs = buildPicGoPackageDirs({
      env: { APPDATA: path.resolve('fake-appdata') },
      homeDir: path.resolve('fake-home'),
      npmrc: `prefix=${prefix}`,
    })
    expect(dirs[0]).toBe(path.join(prefix, 'node_modules', 'picgo'))
  })

  it('discovers node_modules next to PATH entries', () => {
    const nodeDir = path.resolve('fake-node-install')
    const dirs = buildPicGoPackageDirs({
      env: { PATH: [path.resolve('other-bin'), nodeDir].join(path.delimiter) },
      homeDir: path.resolve('fake-home'),
      npmrc: null,
    })
    expect(dirs).toContain(path.join(nodeDir, 'node_modules', 'picgo'))
  })
})

const SOURCE_BYTES = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))

/** 模拟 GitHub Contents API：目录列表 + 单文件 base64 内容。 */
function fakeGitHub(contents: Record<string, Uint8Array>): import('./github-connection-test').GitHubJsonRequester {
  const entries = Object.entries(contents).map(([remotePath, bytes]) => {
    const name = remotePath.split('/').pop() ?? remotePath
    return { type: 'file', name, path: remotePath, sha: `git-${name}`, size: bytes.byteLength }
  })
  return async ({ path }) => {
    if (path.includes('/contents/images?')) return { status: 200, json: entries }
    const match = /\/contents\/(.+?)\?ref=/.exec(path)
    const target = match ? decodeURIComponent(match[1]) : ''
    const bytes = contents[target]
    if (!bytes) return { status: 404, json: null }
    return {
      status: 200,
      json: {
        encoding: 'base64',
        content: Buffer.from(bytes).toString('base64'),
        sha: `git-${target.split('/').pop() ?? target}`,
        size: bytes.byteLength,
      },
    }
  }
}

describe('ImageUploadService remote reuse (D2)', () => {
  it('withholds the URL if the submitted image is not readable or has different content', async () => {
    for (const after of [403, 404, SOURCE_BYTES.map(() => 0)]) {
      let reads = 0
      const h = await setup({ destination: () => ++reads === 1 ? 404 : after })
      const result = await h.service.uploadLocalFile({ filePath: h.sourcePath })
      expect(h.uploaded).toHaveLength(1)
      expect(result).toMatchObject({ ok: false, errorCode: 'REMOTE_UNVERIFIED' })
      expect((await h.assets.list())[0].remoteLocations).toHaveLength(0)
    }
  })

  it('does not trust a stale index or replace a different file at the same destination', async () => {
    let reads = 0
    const h = await setup({ destination: () => ++reads === 1 ? 404 : reads === 2 ? SOURCE_BYTES : SOURCE_BYTES.map(() => 0) })
    const upload = () => h.service.uploadLocalFile({ filePath: h.sourcePath })
    expect((await upload()).ok).toBe(true)
    expect(await upload()).toMatchObject({ ok: false, errorCode: 'REMOTE_CONFLICT' })
    expect(h.uploaded).toHaveLength(1)
  })

  it('refuses a damaged local image before submitting any bytes', async () => {
    const h = await setup()
    await fs.writeFile(h.sourcePath, SOURCE_BYTES.slice(0, 16))
    expect(await h.service.uploadLocalFile({ filePath:h.sourcePath })).toMatchObject({ ok:false, errorCode:'INVALID_IMAGE' })
    expect(h.uploaded).toHaveLength(0)
  })

  it('reuses a recorded remote location instead of uploading the same file twice', async () => {
    const { sourcePath, service, uploaded } = await setup()
    const first = await service.uploadLocalFile({ filePath: sourcePath })
    const second = await service.uploadLocalFile({ filePath: sourcePath })

    if (!first.ok || !second.ok) throw new Error('expected both uploads to succeed')
    expect(uploaded).toHaveLength(1)
    expect(second.url).toBe(first.url)
    expect(second.resultKind).toBe('REUSED_REMOTE')
    expect(second.uploadTransfers).toBe(0)
    expect(second.verification).toBe('INDEX_RECORD')
  })

  it('reuses a same-content remote file with a different name after content verification', async () => {
    const remotePath = 'images/renamed-copy.png'
    const { sourcePath, service, uploaded, tasks } = await setup({
      remoteIndexEnabled: true,
      githubRequest: fakeGitHub({ [remotePath]: SOURCE_BYTES }),
    })

    const result = await service.uploadLocalFile({ filePath: sourcePath })

    if (!result.ok) throw new Error(`expected reuse, got ${result.errorCode}`)
    expect(uploaded).toHaveLength(0)
    expect(result.resultKind).toBe('REUSED_REMOTE')
    expect(result.verification).toBe('REMOTE_CONTENT')
    expect(result.url).toBe('https://raw.githubusercontent.com/octocat/image-bed/main/images/renamed-copy.png')
    expect(result.remotePath).toBe(remotePath)
    expect((await tasks.list())[0]).toEqual(expect.objectContaining({
      status: 'succeeded',
      resultKind: 'REUSED_REMOTE',
      attempt: 0,
    }))
  })

  it('uploads new content when the remote same-size file has different bytes', async () => {
    const { sourcePath, service, uploaded } = await setup({
      remoteIndexEnabled: true,
      githubRequest: fakeGitHub({ 'images/conflict.png': SOURCE_BYTES.map(() => 9) }),
    })

    const result = await service.uploadLocalFile({ filePath: sourcePath })

    if (!result.ok) throw new Error('expected a new upload')
    expect(result.resultKind).toBe('UPLOADED_NEW')
    expect(result.uploadTransfers).toBe(1)
    expect(uploaded).toHaveLength(1)
  })

  it('keeps scanning failures silent and still performs the requested upload', async () => {
    const { sourcePath, service, uploaded } = await setup({
      remoteIndexEnabled: true,
      githubRequest: async () => ({ status: 403, json: null }),
    })

    const result = await service.uploadLocalFile({ filePath: sourcePath })

    expect(result.ok).toBe(true)
    expect(uploaded).toHaveLength(1)
  })

  it('merges concurrent uploads of the same content into one remote write', async () => {
    const gate: { release: (() => void) | null } = { release: null }
    const uploads: string[][] = []
    const { sourcePath, service } = await setup({
      loadPicGo: async () => {
        class SlowPicGo {
          setConfig(): void {}
          unsetConfig(): void {}
          async upload(files?: string[]): Promise<unknown> {
            uploads.push(files ?? [])
            await new Promise<void>(resolve => { gate.release = resolve })
            return [{ imgUrl: 'https://example.test/images/ok.png' }]
          }
        }
        return SlowPicGo as unknown as PicGoConstructorLike
      },
    })

    const first = service.uploadLocalFile({ filePath: sourcePath })
    const deadline = Date.now() + 5000
    while (!gate.release && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    const second = service.uploadLocalFile({ filePath: sourcePath })
    gate.release?.()
    const [a, b] = await Promise.all([first, second])

    if (!a.ok || !b.ok) throw new Error('expected both callers to succeed')
    expect(uploads).toHaveLength(1)
    expect(b.url).toBe(a.url)
  })

  it('does not reuse a recorded URL after the repository configuration changes', async () => {
    const first = await setup({
      result: [{ imgUrl: 'https://raw.githubusercontent.com/octocat/image-bed/main/images/ok.png' }],
    })
    const uploadedFirst = await first.service.uploadLocalFile({ filePath: first.sourcePath })
    if (!uploadedFirst.ok) throw new Error('expected the first upload')

    const settingsB = makeSettings({
      remoteProfiles: [{ ...PROFILE, owner: 'other-user' }],
      defaultRemoteProfileId: PROFILE.remoteProfileId,
    })
    const loaderB = fakeLoader([{ imgUrl: 'https://example.test/images/new.png' }])
    let reads = 0
    const serviceB = new ImageUploadService({
      githubRequest: destinationRequest(() => ++reads === 1 ? 404 : SOURCE_BYTES),
      fetchImpl: async () => new Response(new Uint8Array(SOURCE_BYTES)),
      paths: first.paths,
      assets: first.assets,
      tasks: first.tasks,
      credentials: fakeCredentials(),
      readSettings: () => settingsB,
      loadPicGo: loaderB.loader,
      remoteIndexEnabled: false,
    })

    const second = await serviceB.uploadLocalFile({ filePath: first.sourcePath })
    if (!second.ok) throw new Error('expected a new upload for the changed repository')
    expect(second.resultKind).toBe('UPLOADED_NEW')
    expect(loaderB.uploaded).toHaveLength(1)
  })
})

it('does not publish a replaced image under the original hash after staging', async () => {
  let original = '', calls = 0
  const h = await setup({loadPicGo: async () => {
    await fs.writeFile(original,'changed while preparing transfer')
    return class {
      setConfig() {}
      async upload() { calls++; return [{imgUrl:'https://example.test/images/result.png'}] }
    }
  }})
  original = h.sourcePath
  const result = await h.service.uploadLocalFile({filePath:original})
  expect(calls).toBe(0)
  expect(result).toMatchObject({ok:false,errorCode:'STAGING_FAILED'})
  expect(await fs.readFile(original,'utf8')).toBe('changed while preparing transfer')
  expect(await fs.readdir(h.paths.stagingRoot)).toEqual([])
  expect(await h.tasks.list()).toContainEqual(expect.objectContaining({status:'failed'}))
})

it('does not hand a stale URL to the editor if the image changes during remote content verification', async () => {
  const fake = fakeGitHub({ 'images/old.png': SOURCE_BYTES })
  let source = ''
  const h = await setup({ remoteIndexEnabled: true, githubRequest: async request => {
    await fs.writeFile(source, 'new image')
    return fake(request)
  } })
  source = h.sourcePath
  const result = await h.service.uploadLocalFile({ filePath: source })
  expect(result.ok).toBe(false)
  expect(h.uploaded).toHaveLength(0)
  expect(await fs.readFile(source, 'utf8')).toBe('new image')
})

it('cancels while loading PicGo without dispatching and releases the staged copy', async () => {
  const controller = new AbortController()
  const picgo = fakeLoader([{imgUrl:'https://example.test/result.png'}])
  const h = await setup({loadPicGo:async()=>{controller.abort();return picgo.loader()}})
  const input = { filePath:h.sourcePath, signal:controller.signal }
  expect(await h.service.uploadLocalFile(input)).toMatchObject({ok:false,errorCode:'UPLOAD_CANCELLED'})
  expect(picgo.uploaded).toHaveLength(0)
  expect(await h.tasks.list()).toMatchObject([{status:'cancelled',attempt:0}])
  expect(await fs.readdir(h.paths.stagingRoot)).toEqual([])
  expect((await h.service.uploadLocalFile({filePath:h.sourcePath})).ok).toBe(true)
  expect(picgo.uploaded).toHaveLength(1)
})

it('retains a completed remote result but never hands the late URL to a cancelled editor', async () => {
  const controller = new AbortController()
  const picgo = fakeLoader([{imgUrl:'https://example.test/result.png'}],()=>controller.abort())
  const h = await setup({loadPicGo:picgo.loader})
  const result = await h.service.uploadLocalFile({filePath:h.sourcePath,signal:controller.signal})
  expect(result).toMatchObject({ok:false,errorCode:'UPLOAD_CANCELLED'})
  expect(result).not.toHaveProperty('url')
  expect(await h.tasks.list()).toMatchObject([{status:'succeeded',attempt:1}])
  expect(await fs.readdir(h.paths.stagingRoot)).toEqual([])
})

it.each(['return','throw'])('redacts before clipping PicGo %s errors for both notices and task history', async mode => {
  const error = new Error('x'.repeat(187)+SECRET+' end')
  const h = await setup({loadPicGo:async()=>class {
    setConfig() {}
    async upload() { if (mode==='throw') throw error; return error }
  }})
  const result = await h.service.uploadLocalFile({filePath:h.sourcePath})
  expect(result.ok).toBe(false)
  for (const output of [result, await h.tasks.list()]) {
    expect(JSON.stringify(output)).not.toContain(SECRET.slice(0,10))
    expect(JSON.stringify(output)).toContain('*** end')
  }
})

it.each(['private','internal','unknown'])('stops a legacy %s gallery with no visibility setting before staging', async visibility => {
  const h = await setup({ metadata: { visibility, private:visibility !== 'unknown' } })
  const result = await h.service.uploadLocalFile({filePath:h.sourcePath})
  expect(result).toMatchObject({ok:false,errorCode:'REMOTE_UNVERIFIED'})
  expect(h.uploaded).toHaveLength(0)
  expect(await h.assets.list()).toHaveLength(0)
})

it('never publishes a blob webpage or records a committed but unreadable image', async () => {
  const h = await setup({result:[{imgUrl:'https://github.com/octocat/image-bed/blob/main/a.png'}],
    fetchImpl: async url => { expect(url).toMatch(/^https:\/\/raw[.]githubusercontent[.]com\/octocat\/image-bed\/main\/images\//); return new Response('<html>', { headers:{'content-type':'text/html'} }) }})
  const result = await h.service.uploadLocalFile({filePath:h.sourcePath})
  expect(h.uploaded).toHaveLength(1)
  expect(result).toMatchObject({ok:false,errorCode:'REMOTE_UNVERIFIED',message:expect.stringContaining('已上传')})
  expect((await h.assets.list())[0].remoteLocations).toHaveLength(0)
})

it.each([true,false])('checks Agent create-only links anonymously before indexing (identical=%s)', async identical => {
  const seen: string[] = []
  const h = await setup({ fetchImpl: async (url, init) => {
    seen.push(url)
    expect(init?.credentials).toBe('omit')
    return new Response(identical ? SOURCE_BYTES : SOURCE_BYTES.map(() => 0))
  } })
  const sha256 = createHash('sha256').update(SOURCE_BYTES).digest('hex')
  const result = await h.service.uploadLocalFile({ filePath: h.sourcePath, originalFilename:'agent.png', strategy:'original-name',
    createOnly: { sha256, branch:'main', profileId:PROFILE.remoteProfileId, remotePath:'images/agent-' + sha256.slice(0,8) + '.png',
      async put() { return { link:'https://github.com/octocat/image-bed/blob/main/images/agent.png', blob:'a'.repeat(40) } } } })
  const link = 'https://raw.githubusercontent.com/octocat/image-bed/main/images/agent-' + sha256.slice(0,8) + '.png'
  expect(seen).toEqual([link])
  expect(result.ok).toBe(identical)
  if (result.ok) expect(result.url).toBe(link)
  else expect(result.assetId).toBeNull()
  expect(h.uploaded).toHaveLength(0)
})
