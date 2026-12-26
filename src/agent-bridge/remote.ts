import * as path from 'path'
import { githubCli } from '../image-management/github-cli-request'
import { GitHubResources, locateRepositoryImage, publicImageLink, repositoryName, shareIndex, validProfile } from '../image-management/github-resources'
import type { RemoteItem, Repository } from '../image-management/github-resources'
import { buildUploadFileName, joinRemotePath } from '../image-management/image-upload-naming'
import type { ImageCredentialStore } from '../image-management/image-credential-store'
import type { ImageSettings } from '../image-management/image-settings'
import type { ImageUploadService } from '../image-management/image-upload-service'
import type { ImageDownloadService } from '../image-management/image-download-service'
import type { MarkdownImageReference } from '../image-management/image-asset-model'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import { pickFolderNative } from '../infrastructure/folder-picker'
import { inspect, single } from '../image-management/image-validation'
import { identity, readVerified, sha } from './local-target'
import { opaque, Refusal } from './document'
import type { Args } from './protocol'
import type { TaskContext, TaskPlan } from './tasks'

interface RemotePorts {
  settings(): ImageSettings; ready(): boolean; credentials: ImageCredentialStore
  upload?: ImageUploadService; download?: ImageDownloadService
}
type Ref = MarkdownImageReference
export interface RemoteServices {
  upload: boolean; download: boolean
  plan(args: Args, lease: SourceLease, refs: Ref[], image: (r: Ref) => ReturnType<typeof inspect>): TaskPlan
}
const guard = (condition: unknown) => { if (!condition) throw new Refusal('ACCESS_UNVERIFIED') }
const describe = (r: Repository) => [repositoryName(r.profile), r.branch, r.profile.remoteDirectory || '/', r.private ? '私有' : '公开'].join(' · ')
function locate(raw:string,repos:Repository[]) {
  try { return locateRepositoryImage(raw,repos) } catch { throw new Refusal('ACCESS_UNVERIFIED') }
}
export function remoteServices(ports: RemotePorts): RemoteServices | undefined {
  if (!ports.ready() || ports.credentials.backend === 'unavailable') return
  const settings = ports.settings(), configured = settings.remoteProfiles.filter(validProfile)
  if (!settings.enabled || !settings.initialized || !configured.length || configured.length > 12) return
  const policy = JSON.stringify(settings)
  return {
    upload: !!ports.upload && settings.uploadService === 'github', download: !!ports.download,
    plan(args, lease, refs, image) {
      const gallery = args.scope === 'github', uploading = args.action === 'upload', downloading = args.action === 'download'
      const sharing = !gallery && !uploading && !downloading
      const profiles = sharing ? configured : configured.filter(p => p.visibility !== 'private')
      if (!profiles.length) throw new Refusal('ACCESS_UNVERIFIED')
      const name = 'share-' + opaque() + '.md'
      let repos: Repository[] = [], items: RemoteItem[] = [], selected: boolean[] = [], destination = -1
      let folder = '', stamp = '', cli = false
      const chosen = () => items.filter((_,i) => selected[i])
      const check = (ctx: TaskContext) => {
        ctx.check(); guard(ports.ready() && JSON.stringify(ports.settings()) === policy)
        if (folder && identity(folder, true) !== stamp) throw new Refusal('TARGET_UNSAFE')
      }
      const api = (ctx: TaskContext) => new GitHubResources(ports.credentials, ctx.signal, () => check(ctx), undefined, downloading ? 'anonymous' : cli, !sharing)
      const files = uploading ? refs.map(r => {
        if (!r.resolved.fsPath) throw new Refusal('INVALID_REQUEST')
        const data = image(r)
        const originalFilename = 'image-' + opaque().slice(0,12) + '.' + (data.format === 'svg+xml' ? 'svg' : data.format)
        const filename = buildUploadFileName({ originalFilename, sha256: data.hash, strategy: 'original-name' })
        return { digest: data.hash, originalFilename, filename, size: data.bytes.length }
      }) : []
      const load = async (ctx: TaskContext, list: boolean) => {
        const client = api(ctx), found: Repository[] = [], entries: RemoteItem[] = []
        for (const profile of profiles) {
          const repo = await client.repository(profile).catch(error => {
            if (!sharing && error instanceof Error && error.message === 'GALLERY_NOT_PUBLIC') return undefined
            throw error
          })
          if (!repo) continue
          found.push(repo)
          if (list) entries.push(...await client.list(repo))
          if (entries.length > 512) throw new Refusal('LIMIT_EXCEEDED')
          ctx.progress(found.length, profiles.length)
        }
        check(ctx); guard(found.length); repos = found; items = entries; selected = entries.map(() => false)
      }
      const remotePath = (repo: Repository, child: string) => joinRemotePath(repo.profile.remoteDirectory, child) ?? ''
      const downloads = () => refs.map(r => locate(r.resolved.remoteUrl ?? '', repos))
      return {
        preview() {
          const dest = repos[destination], subset = chosen()
          const lines = ['仅访问下列已配置的 GitHub 位置。', ...profiles.map(p => repositoryName(p) + ' · ' + (p.branch || '默认分支') + ' · ' + (p.remoteDirectory || '/'))]
          const auth = downloading ? '匿名只读' : cli ? 'GitHub CLI 当前账号' : '图床凭据'
          if (gallery) return { title: '查询远端图库', lines: [...lines, '查询文件索引，只向客户端返回分组、类别、大小及可见性。', '使用：' + auth],
            canRun: true, cli: !cli && !!githubCli() }
          const title = sharing ? '聚合分享清单' : uploading ? '上传图片' : '下载图片'
          if (!repos.length) return { title, lines: [...lines, sharing ? '将读取目录和可见性，之后选择条目与发布位置。' : '先核对仓库和分支，不传输图片。'], canRun: false, prepare: downloading ? '匿名查询公开图库' : '用图床凭据查询', cli: !downloading && !!githubCli() }
          if (downloading) return { title, lines: [auth, '下载到：' + (folder || '请选择目录'), '将创建图片文件并更新资产索引；同名不覆盖，不改正文。仅下载已验证的公开图片。',
            ...downloads().map(d => describe(d.repo) + ' / ' + d.file)], folder: true, canRun: !!folder }
          const destinations = repos.map(r => describe(r) + (r.writable ? '' : '（只读）'))
          const base = { title, destinations, destination }
          const heading = [auth, '选择目标仓库（新建，不覆盖）：', ...(dest ? [describe(dest)] : [])]
          if (uploading) return { ...base, canRun: !!dest?.writable, lines: [...heading,
            '将上传原始图片并更新资产索引；不改正文。公开仓库中的新文件对所有人可见。',
            ...files.map((f,i) => '第 ' + refs[i].startLine + ' 行 · ' + refs[i].resolved.fsPath + ' → ' + f.filename + ' · ' + f.size + ' 字节')] }
          const conflict = dest && !dest.private && subset.some(f => f.repo.private)
          return { ...base, lines: [...heading, name, '发布 ' + subset.length + ' 个链接，不复制原文件。清单读者和已授权客户端可见仓库及路径，原文件访问权限不变。',
            ...(conflict ? ['私有资源不能列入公开清单。'] : [])], choices: items.map(f => describe(f.repo) + ' / ' + f.path), selected: selected.slice(),
            canRun: !!dest?.writable && !!subset.length && subset.length <= 64 && !conflict }
        },
        async configure(option, i, ctx) {
          if (option === 'prepare' && !repos.length) {
            cli = i === 1
            if (gallery) return
            await load(ctx, sharing)
            if (downloading) downloads()
          } else if (option === 'directory' && downloading) {
            folder = i === 1 ? path.dirname(path.normalize(lease.key)) : await pickFolderNative({ description: '下载图片到本地目录', initialDirectory: path.dirname(lease.key) }) ?? ''
            stamp = folder ? identity(folder, true) : ''
          } else if (option === 'destination' && repos[i]) destination = i
          else if (option === 'toggle' && items[i]) selected[i] = !selected[i]
        },
        async run(ctx) {
          const client = api(ctx)
          check(ctx)
          if (gallery) {
            await load(ctx, true)
            ctx.verified({ result: 'LIST_VERIFIED' })
            return { items: items.map(item => ({ kind: item.kind, bytes: item.size, group: repos.indexOf(item.repo), state: item.repo.private ? 'private' : 'public' })) }
          }
          const dest = repos[destination]
          if (sharing) {
            const subset = chosen(), done = new Set<Repository>()
            ctx.progress(0, subset.length)
            for (const [i, item] of subset.entries()) {
              if (!done.has(item.repo)) {
                const now = await client.recheck(item.repo)
                guard(now.commit === item.repo.commit)
                done.add(item.repo)
              }
              ctx.progress(i, subset.length)
            }
            const index = Buffer.from(shareIndex(dest, subset), 'utf8')
            const receipt = await client.create(dest, remotePath(dest, name), index, ctx.effect)
            ctx.verified({ result: 'MANIFEST_VERIFIED', bytes: index.length })
            return { link: receipt.link }
          }
          const current = () => { try { check(ctx); return true } catch { return false } }
          const planned = downloading ? downloads() : []
          for (const [i, ref] of refs.entries()) {
            check(ctx); ctx.progress(i, refs.length)
            if (uploading) {
              const spec = files[i], target = remotePath(dest, spec.filename)
              if (!target || image(ref).hash !== spec.digest || !ports.upload) throw new Refusal('RESOURCE_CHANGED')
              const selectedSettings = { ...settings, defaultRemoteProfileId: dest.profile.remoteProfileId,
                remoteProfiles: [{ ...dest.profile, branch: dest.branch }] }
              const result = await ports.upload.uploadLocalFile({ settings: selectedSettings, filePath: ref.resolved.fsPath!,
                originalFilename: spec.originalFilename, strategy: 'original-name', signal: ctx.signal, current,
                revalidatePolicy: async () => current(), createOnly: {
                  sha256: spec.digest, branch: dest.branch, profileId: dest.profile.remoteProfileId, remotePath: target,
                  async put() {
                    const data = image(ref); guard(data.hash === spec.digest)
                    return client.create(dest, target, data.bytes, () => { guard(image(ref).hash === spec.digest); ctx.effect() })
                  },
                } })
              if (!result.ok || result.remotePath !== target || result.uploadTransfers !== 1) throw new Refusal('TASK_FAILED')
              ctx.verified({ result: 'UPLOAD_VERIFIED', bytes: spec.size, sha256: spec.digest })
            } else {
              const { repo, file } = planned[i]
              const now = await client.recheck(repo)
              guard(now.commit === repo.commit)
              const { bytes } = await client.read(repo, file)
              const data = inspect(bytes)
              guard(!!ports.download && !!folder)
              ctx.effect()
              const result = await ports.download!.download({ url: publicImageLink(repo, file), originalFilename: 'image-' + data.hash.slice(0,16) + '.' + data.format,
                placement: 'custom', customDirectory: folder, signal: ctx.signal, current, revalidatePolicy: async () => current(),
                verifiedBlob: { bytes: new Uint8Array(bytes), sha256: data.hash } })
              if (!result.ok || !result.filePath || result.sha256 !== data.hash ||
                sha(new Uint8Array(readVerified(result.filePath, single, folder))) !== data.hash) throw new Refusal('RESOURCE_CHANGED')
              ctx.verified({ result: result.resultKind, bytes: bytes.length, sha256: data.hash })
            }
            ctx.progress(i + 1, refs.length)
          }
        },
      }
    },
  }
}
