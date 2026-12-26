import * as fs from 'fs'
import * as path from 'path'
import { pickFolderNative } from '../infrastructure/folder-picker'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import { opaque, Refusal } from './document'
import { identity, readVerified, sha } from './local-target'
import type { NumberedFormat } from './protocol'
import type { TaskPlan } from './tasks'

export interface NumberingPorts {
  numbering(kind: NumberedFormat): { owner: object; render(markdown: string): string } | undefined
  exportRevision(): string
}
/** Render the same copy as the UI without calling its file-writing command. */
export function numberedPlan(kind: NumberedFormat, lease: SourceLease, ports: NumberingPorts): TaskPlan {
  const { markdown, key } = lease
  if (markdown.length > 524288) throw new Refusal('LIMIT_EXCEEDED')
  const revision = ports.exportRevision(), service = ports.numbering(kind)
  if (!service) throw new Refusal('CAPABILITY_UNAVAILABLE')
  const copy = service.render(markdown)
  if (!copy || copy.length > 524288 || Buffer.from(copy).toString() !== copy) throw new Refusal('LIMIT_EXCEEDED')
  const relative = 'InkChapter-' + opaque().slice(0,12) + '-' + kind.slice(0,-3) + '.md'
  const original = path.dirname(path.normalize(key))
  let folder = '', stamp = ''
  const target = () => path.join(folder,relative)
  return {
    preview: () => ({ title: kind === 'heading-md' ? '导出标题编号副本' : '导出全部编号副本', folder: true,
      lines: ['仅补齐缺失编号，保留已有编号。新建 Markdown 文件，不保存原稿，不复制图片。',
        folder ? target() : '请选择本地输出目录。',
        ...(folder && path.relative(original,folder) ? ['其他目录中的副本可能无法显示相对链接图片。'] : [])], canRun: !!folder }),
    async configure(option,index) {
      if (option !== 'directory') return
      folder = index === 1 ? original : await pickFolderNative({ initialDirectory: original, description: '选择编号副本目录' }) ?? ''
      stamp = folder ? identity(folder,true) : ''
    },
    async run(ctx) {
      ctx.check()
      if (!folder) throw new Refusal('TARGET_UNSAFE')
      if (ctx.beforeEffect) await ctx.beforeEffect()
      ctx.check()
      const active = ports.numbering(kind)
      if (!active) throw new Refusal('CAPABILITY_UNAVAILABLE')
      if (active.owner !== service.owner || ports.exportRevision() !== revision || active.render(markdown) !== copy)
        throw new Refusal('STALE_PLAN')
      ctx.check()
      const file = target()
      if (identity(folder,true) !== stamp || fs.existsSync(file)) throw new Refusal('TARGET_UNSAFE')
      const fd = fs.openSync(file,'wx')
      try {
        ctx.effect()
        fs.writeFileSync(fd,copy,'utf8')
      } finally { fs.closeSync(fd) }
      const bytes = readVerified(file,524288 * 4,folder)
      if (identity(folder,true) !== stamp || !bytes.equals(new Uint8Array(Buffer.from(copy)))) throw new Refusal('OUTCOME_UNKNOWN')
      ctx.check()
      ctx.verified({ result:'FILE_VERIFIED', relative, bytes:bytes.length, sha256:sha(new Uint8Array(bytes)) })
    },
  }
}
