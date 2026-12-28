import * as fs from 'fs'
import * as path from 'path'
import { editor } from 'typora'
import { pickFolderNative } from '../infrastructure/folder-picker'
import { withPngDestination } from '../infrastructure/export-destination'
import { opaque, Refusal } from './document'
import { identity, readVerified, sha } from './local-target'
import { nativeFormats, type NativeFormat } from './protocol'
import type { TaskContext, TaskPlan } from './tasks'

type Options = Record<string, unknown>
interface NativeExporter {
  export: { exportToHTML(options: Options): Promise<string>; exportToImage(options: Options): unknown
    onExportSuccess(type: string, output: string, ...args: unknown[]): unknown }
  localSettingBridge: { loadExportOption(options: Options): Options }
}
const commands = () => (window as unknown as { ClientCommand?: { export(options: Options): void } }).ClientCommand
export function availableFormats(installed: (format: NativeFormat) => boolean) {
  const host = editor as unknown as NativeExporter
  return nativeFormats.filter(f => installed(f) && typeof host?.localSettingBridge?.loadExportOption === 'function' &&
    (f === 'html' ? host.export?.exportToHTML : f === 'png' ? host.export?.exportToImage : commands()?.export))
}
export function validExport(format: NativeFormat, data: Buffer) {
  switch (format) {
    case 'pdf': return data.toString('ascii', 0, 5) === '%PDF-' && data.subarray(-1024).includes('%%EOF')
    case 'docx': return data.length >= 4 && data.readUInt32LE(0) === 0x04034b50 && data.includes('word/document.xml') &&
      data.includes('[Content_Types].xml') && data.subarray(-65557).includes('PK\x05\x06')
    case 'png': return data.length > 44 && data.subarray(0,8).toString('hex') === '89504e470d0a1a0a' &&
      data.toString('ascii',12,16) === 'IHDR' && data.toString('ascii',data.length-8,data.length-4) === 'IEND'
    case 'html': return /<html[\s>]/i.test(data.toString('utf8',0,4096)) && /<\/html>/i.test(data.subarray(-4096).toString())
  }
}
// The Windows host supports an explicit path in repeat mode only, which prompts
// even for a new file. Use Save As and bind only this export's random suggestion.
// Never answer overwrite prompts or change the host's warning preference.
function saveAsTarget(format: 'docx' | 'pdf', staged: string, authorize: () => Promise<void>) {
  type Invoke = (method: string, args?: unknown, ...rest: unknown[]) => unknown
  const bridge = (window as unknown as { JSBridge?: { invoke: Invoke } }).JSBridge
  if (!bridge || typeof bridge.invoke !== 'function') throw new Refusal('CAPABILITY_UNAVAILABLE')
  const original = bridge.invoke, descriptor = Object.getOwnPropertyDescriptor(bridge,'invoke')
  const nonce = path.join(path.dirname(staged),'.suggest-' + opaque())
  let live = true, claimed = false, failure: unknown
  const invoke: Invoke = function(this:unknown,method,args,...rest) {
    const request = args as { defaultPath?: unknown; filters?: { extensions?: unknown[] }[] } | undefined
    const suggestion = request?.defaultPath
    if (!live || method !== 'dialog.showSaveDialog' || typeof suggestion !== 'string' || path.dirname(suggestion) !== nonce)
      return original.call(this,method,args,...rest)
    if (claimed || path.extname(suggestion).toLowerCase() !== '.' + format || request?.filters?.[0]?.extensions?.[0] !== format) {
      failure = new Refusal('TARGET_UNSAFE')
      return Promise.resolve({ canceled:true })
    }
    claimed = true
    return authorize().then(() => {
      if (!live || failure) throw new Refusal('TARGET_UNSAFE')
      return { canceled:false,filePath:staged }
    }).catch(error => { failure = error; return { canceled:true } })
  }
  bridge.invoke = invoke
  return {
    suggestion: path.join(nonce,'document.' + format),
    check() { if (failure) throw failure },
    release() {
      live = false
      if (bridge.invoke !== invoke) return
      if (descriptor) Object.defineProperty(bridge,'invoke',descriptor)
      else Reflect.deleteProperty(bridge,'invoke')
    },
  }
}
let running = false
async function exportFile(format: NativeFormat, file: string, staged: string, ctx: TaskContext) {
  const host = editor as unknown as NativeExporter
  const options = { type: format === 'png' ? 'image' : format, allowPerFileSetting: false }
  const directory = path.dirname(file), stamp = identity(directory, true)
  const check = () => {
    ctx.check()
    if (identity(directory, true) !== stamp) throw new Refusal('TARGET_UNSAFE')
  }
  const unused = () => {
    check()
    if (fs.existsSync(file)) throw new Refusal('TARGET_UNSAFE')
    return file
  }
  let pngParts = 0
  if (format === 'html') {
    const html = await host.export.exportToHTML(host.localSettingBridge.loadExportOption(options))
    if (ctx.beforeEffect) await ctx.beforeEffect()
    fs.writeFileSync(unused(), html, { flag: 'wx' })
  } else if (format === 'png') {
    const loaded = host.localSettingBridge.loadExportOption(options)
    if (!loaded.inkchapterSnapshot) throw new Refusal('CAPABILITY_UNAVAILABLE')
    const release = withPngDestination(loaded, Object.assign(unused,{
      check, beforePart: ctx.beforeEffect, complete: (count: number) => { pngParts = count },
    }))
    try { await host.export.exportToImage(loaded) } finally { release() }
  } else {
    // Both paths stage into a fresh directory; the reviewed file is always created exclusively.
    const command = commands(), api = host.export, original = api.onExportSuccess
    if (!command || !original) throw new Refusal('CAPABILITY_UNAVAILABLE')
    const descriptor = Object.getOwnPropertyDescriptor(api, 'onExportSuccess')
    let completed = false
    const finish: typeof original = function(type, output, ...rest) {
      const result = original.call(api,type,output,...rest)
      if (typeof output === 'string' && !path.relative(output,staged) && type === (format === 'docx' ? 'pandoc' : 'pdf')) completed = true
      return result
    }
    const target = ctx.beforeEffect && saveAsTarget(format,staged,async () => {
      await ctx.beforeEffect!()
      unused()
      if (fs.readdirSync(directory).length) throw new Refusal('TARGET_UNSAFE')
    })
    try {
      api.onExportSuccess = finish
      unused()
      if (fs.existsSync(staged)) throw new Refusal('TARGET_UNSAFE')
      command.export({ ...options, path: target?.suggestion ?? staged, overwrite: !target })
      const deadline = Date.now() + 90000
      while (!completed && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 200)); target?.check(); check()
      }
      if (!completed) throw new Refusal('OUTCOME_UNKNOWN')
      const before = identity(staged,false,directory)
      const data = readVerified(staged,128 * 1024 * 1024,directory)
      if (!validExport(format,data)) throw new Refusal('OUTCOME_UNKNOWN')
      if (ctx.beforeEffect) await ctx.beforeEffect()
      fs.writeFileSync(unused(),new Uint8Array(data),{ flag:'wx' })
      if (before !== identity(staged,false,directory)) throw new Refusal('RESOURCE_CHANGED')
      fs.unlinkSync(staged)
    } finally {
      target?.release()
      if (api.onExportSuccess === finish) {
        if (descriptor) Object.defineProperty(api,'onExportSuccess',descriptor)
        else Reflect.deleteProperty(api,'onExportSuccess')
      }
    }
  }
  check()
  const files = fs.readdirSync(directory).sort()
  if (format === 'png' && (files.length !== pngParts || files.some((name,i) => name !==
      (pngParts === 1 ? 'document.png' : 'document-' + String(i + 1).padStart(3,'0') + '.png')))) throw new Refusal('OUTCOME_UNKNOWN')
  if (!files.length || files.length > 128 || files.some(n => n !== path.basename(file) &&
    !(format === 'png' && /^document-\d{3}\.png$/.test(n)))) throw new Refusal('OUTCOME_UNKNOWN')
  for (const name of files) {
    const data = readVerified(path.join(directory, name), 128 * 1024 * 1024, directory)
    if (!validExport(format, data)) throw new Refusal('OUTCOME_UNKNOWN')
    ctx.verified({ result: 'FILE_VERIFIED', ...(ctx.beforeEffect && { relative: path.basename(directory) + '/' + name }), bytes: data.length, sha256: sha(new Uint8Array(data)) })
  }
}
export function exportPlan(format: NativeFormat, file: string, enabled: () => boolean, guard?:(output:string)=>void): TaskPlan {
  const name = 'InkChapter-' + opaque().slice(0, 12)
  let folder = '', stamp = ''
  const target = () => path.join(folder, name, 'document.' + format)
  const temporary = '.render-' + opaque() + '.' + format
  const staged = () => path.join(folder, name, temporary)
  return {
    preview: () => ({ title: '导出 ' + (format === 'docx' ? 'Word' : format.toUpperCase()), folder: true,
      lines: ['按当前文稿排版，可能加载文中图片。新建独立目录；不覆盖、不保存原稿。',
        folder ? target() : '请选择本地输出目录。', ...(format === 'png' ? ['超长图片可能分段输出。'] :
          folder && (format === 'pdf' || format === 'docx') ? [
            'Typora 可能询问“覆盖上次导出”。请仅在路径与下方新建目录内的临时文件一致且文件不存在时确认，否则取消。',
            staged(), '核验后新建最终文件并清理临时文件。取消或中断可能保留临时文件，请先核对再重试。',
          ] : [])], canRun: !!folder }),
    async configure(option, index) {
      if (option !== 'directory') return
      if (guard && index !== 1) throw new Refusal('PERMISSION_DENIED')
      folder = index === 1 ? path.dirname(path.normalize(file)) : await pickFolderNative({ initialDirectory: path.dirname(file), description: '选择导出目录（将在其中新建独立文件夹）' }) ?? ''
      stamp = folder ? identity(folder, true) : ''
    },
    async run(ctx) {
      if (!enabled()) throw new Refusal('CAPABILITY_UNAVAILABLE')
      if (running) throw new Refusal('TASK_BUSY')
      if (!folder || identity(folder, true) !== stamp) throw new Refusal('TARGET_UNSAFE')
      running = true
      try {
        if (ctx.beforeEffect) await ctx.beforeEffect()
        ctx.check()
        if (identity(folder, true) !== stamp) throw new Refusal('TARGET_UNSAFE')
        if (guard && !ctx.beforeEffect) throw new Refusal('PERMISSION_DENIED')
        guard?.(target())
        fs.mkdirSync(path.join(folder, name)); ctx.effect()
        const beforeEffect = ctx.beforeEffect
        await exportFile(format, target(), staged(), guard && beforeEffect ? { ...ctx,
          beforeEffect: async () => { await beforeEffect(); guard(target()) },
        } : ctx)
        guard?.(target())
      } finally { running = false }
    },
  }
}
