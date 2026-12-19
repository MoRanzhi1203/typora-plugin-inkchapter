import { takePngDestination } from './export-destination'
import { consumeExportRedraw, exportMutationQueue, type RedrawHost } from './export-toc-redraw'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { pathToFileURL } from 'url'
import { execFile, spawn } from 'child_process'
import type { Readable, Writable } from 'stream'
import { createDeflate, inflateSync } from 'zlib'
import { pipeline } from 'stream/promises'
import { writePngExclusive } from './exclusive-export'

type Geometry = { width: number; height: number }
type Stripe = { y: number; height: number }
type Shot = Geometry & { bytes: Buffer }

export function captureSlices(width: number, height: number, scale = 1): Stripe[] {
  if (![1, 2, 3].includes(scale) || width % scale || height % scale)
    throw Error('截图尺寸与导出倍率不匹配')
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0) ||
      width > 12000 || height > 250000 || width * height > 240000000)
    throw Error('长图超过安全上限，请按章节分段导出')
  // CDP takes CSS coordinates; rounding a fractional clip can repeat a device row.
  const step = scale * Math.floor(Math.min(8000, 24000000 / width) / scale)
  const result = []
  for (let y = 0; y < height; y += step) result.push({ y, height: Math.min(step, height - y) })
  return result
}

export async function captureSnapshot(width: number, measure: () => Promise<Geometry>,
  capture: (part: Stripe) => Promise<Shot>, scale = 1) {
  const { width: actual, height } = await measure()
  if (actual !== width) throw Error('导出内容超出设定宽度，请检查宽表格或公式')
  const parts: Shot[] = []
  for (const part of captureSlices(width, height, scale)) {
    const shot = await capture(part)
    if (shot.width !== width || shot.height !== part.height || !shot.bytes.length)
      throw Error('截图范围不完整，已取消导出')
    const after = await measure()
    if (after.width !== width || after.height !== height) throw Error('排版发生变化，请等待文档加载完成后重试')
    parts.push(shot)
  }
  return parts
}

// A fresh, non-interactive Chromium page has no editor scroll position, user
// profile or network debugging port. Clip coordinates are document pixels.
async function render(html: string, width: number, scale: number, current: () => boolean) {
  // A desktop launcher can omit both ProgramFiles variables. Only consider
  // absolute installation roots, never a browser relative to the document.
  const drive = path.parse(process.env.SystemRoot || 'C:\\Windows').root
  const executable = [process.env['ProgramFiles(x86)'] || path.join(drive, 'Program Files (x86)'),
    process.env.ProgramFiles || path.join(drive, 'Program Files'), process.env.LOCALAPPDATA]
    .flatMap(base => base && path.isAbsolute(base) ? ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe']
      .map(name => path.join(base, name)) : []).find(file => fs.existsSync(file))
  if (!executable) throw Error('完整长图需要安装 Microsoft Edge 或 Chrome')
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'inkchapter-render-'))
  const file = path.join(dir, 'page.html')
  try {
    await fs.promises.writeFile(file, html, { flag: 'wx' })
    const child = spawn(executable, ['--headless=new', '--hide-scrollbars', '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--disable-background-networking', '--remote-debugging-pipe',
      '--user-data-dir=' + path.join(dir, 'profile'), 'about:blank'],
    { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
    const writer = child.stdio[3] as Writable
    const reader = child.stdio[4] as Readable
    const pending = new Map<number, { resolve: (value: any) => void; reject: (err: Error) => void }>()
    let id = 0, sessionId: string | undefined, buffer = '', closed = false
    const fail = () => {
      closed = true
      for (const task of pending.values()) task.reject(Error('独立排版进程已退出'))
      pending.clear()
    }
    const exit = new Promise<void>(resolve => child.once('close', () => { fail(); resolve() }))
    child.on('error', fail)
    writer.on('error', fail)
    reader.on('error', fail)
    reader.setEncoding('utf8')
    reader.on('data', (chunk: string) => {
      const messages = chunk.split('\0')
      buffer += messages.shift()
      for (const next of messages) {
        try {
          const message = JSON.parse(buffer)
          const task = pending.get(message.id)
          pending.delete(message.id)
          if (message.error) task?.reject(Error('浏览器无法完成页面截图'))
          else task?.resolve(message.result)
        } catch { fail() }
        buffer = next
      }
    })
    const send = (method: string, params: object = {}) => new Promise<any>((resolve, reject) => {
      if (closed || !current()) return reject(Error('文档已变化或排版进程退出'))
      const key = ++id
      const timer = setTimeout(() => { pending.delete(key); reject(Error('等待导出资源超时')) }, 45000)
      pending.set(key, { resolve: v => { clearTimeout(timer); resolve(v) }, reject: e => { clearTimeout(timer); reject(e) } })
      writer.write(JSON.stringify({ id: key, method, params, sessionId }) + '\0')
    })
    try {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
      sessionId = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
      await send('Emulation.setDeviceMetricsOverride', { width: width / scale, height: 600, deviceScaleFactor: scale, mobile: false })
      const href = pathToFileURL(file).href
      await send('Page.enable')
      await send('Page.navigate', { url: href })
      const evaluate = async (expression: string) => {
        const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
        if (result.exceptionDetails) throw Error('图片或公式未完成加载，已停止导出')
        return result.result.value
      }
      for (let n = 0; n < 100; n++) {
        const ready = await evaluate(`location.href===${JSON.stringify(href)} && document.readyState==='complete'`)
          .catch(() => false)
        if (ready) break
        if (n === 99) throw Error('导出页面未就绪')
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      await evaluate(`(async()=>{
        if (!document.querySelector('#write')) throw Error();
        for (const el of document.querySelectorAll('#write *')) {
          if (['fixed','sticky'].includes(getComputedStyle(el).position))
            el.style.setProperty('position','static','important');
        }
        await document.fonts.ready;
        await Promise.all([...document.images].map(img=>{img.loading='eager';return img.decode()}));
        await window.MathJax?.startup?.promise;
        await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
      })()`)
      return await captureSnapshot(width,
        () => evaluate(`(()=>{
          const root=document.querySelector('#write'), box=root.getBoundingClientRect();
          const text=document.createRange();text.selectNodeContents(root);
          const right=Math.max(box.right,text.getBoundingClientRect().right);
          return {width:Math.ceil(right)*${scale},height:Math.ceil(Math.max(box.bottom,text.getBoundingClientRect().bottom))*${scale}};
        })()`),
        async part => {
          const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true,
            fromSurface: true, clip: { x: 0, y: part.y / scale, width: width / scale, height: part.height / scale, scale: 1 } })
          const bytes = Buffer.from(data, 'base64')
          return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), bytes }
        }, scale)
    } finally {
      if (!closed) {
        writer.end(JSON.stringify({ id: ++id, method: 'Browser.close' }) + '\0')
        const timeout = setTimeout(() => child.kill(), 4000)
        await exit
        clearTimeout(timeout)
      }
    }
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function crc32(bytes: Buffer) {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer) {
  const name = Buffer.from(type, 'ascii')
  const result = Buffer.alloc(12 + data.length)
  result.writeUInt32BE(data.length, 0)
  name.copy(result as never, 4)
  data.copy(result as never, 8)
  result.writeUInt32BE(crc32(result.subarray(4, 8 + data.length)), 8 + data.length)
  return result
}

function decodePng(shot: Shot) {
  if (!shot.bytes.subarray(0, 8).equals(pngSignature as never)) throw Error('截图不是有效 PNG，已取消导出')
  let offset = 8, ended = false, header: Buffer | undefined
  const beforeData: Buffer[] = [], imageData: Buffer[] = []
  while (offset + 12 <= shot.bytes.length) {
    const length = shot.bytes.readUInt32BE(offset)
    const end = offset + 12 + length
    if (end > shot.bytes.length) throw Error('PNG 截图数据不完整，已取消导出')
    const type = shot.bytes.toString('ascii', offset + 4, offset + 8)
    const data = shot.bytes.subarray(offset + 8, offset + 8 + length)
    if (crc32(shot.bytes.subarray(offset + 4, end - 4)) !== shot.bytes.readUInt32BE(end - 4))
      throw Error('PNG 截图校验失败，已取消导出')
    if (type === 'IHDR') {
      if (offset !== 8) throw Error('PNG 截图文件头异常，已取消导出')
      header = Buffer.from(data as never)
    }
    else if (type === 'IDAT') imageData.push(data)
    else if (!imageData.length && type !== 'IEND') beforeData.push(Buffer.from(shot.bytes.subarray(offset, end) as never))
    offset = end
    if (type === 'IEND') {
      ended = length === 0 && offset === shot.bytes.length
      break
    }
  }
  if (!ended || !header || header.length !== 13 || !imageData.length || header.readUInt32BE(0) !== shot.width ||
      header.readUInt32BE(4) !== shot.height || header[8] !== 8 || header[10] !== 0 || header[11] !== 0 || header[12] !== 0)
    throw Error('PNG 截图格式不支持无损拼接，已取消导出')
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number | undefined>)[header[9]]
  if (!channels) throw Error('PNG 截图颜色格式不支持无损拼接，已取消导出')
  const stride = 1 + shot.width * channels
  const expected = shot.height * stride
  const pixels = inflateSync(Buffer.concat(imageData as never) as never, { maxOutputLength: expected })
  if (pixels.length !== expected)
    throw Error('PNG 截图行数据不完整，已取消导出')
  for (let offset = 0; offset < expected; offset += stride) {
    if (pixels[offset] > 4) throw Error('PNG 截图行滤镜无效，已取消导出')
  }
  // Each stripe was encoded with an all-zero previous row. At a seam Up
  // becomes None, Paeth becomes Sub, and Average uses half the decoded left.
  if (pixels[0] === 2) pixels[0] = 0
  else if (pixels[0] === 4) pixels[0] = 1
  else if (pixels[0] === 3) {
    pixels[0] = 0
    for (let i = 1 + channels; i < stride; i++) pixels[i] += pixels[i - channels] >>> 1
  }
  return { header, beforeData, pixels }
}

export async function stitchPng(parts: Shot[]) {
  if (!parts.length) throw Error('没有可拼接的 PNG 截图')
  const height = parts.reduce((sum, shot) => sum + shot.height, 0)
  const chunks: Buffer[] = [pngSignature]
  // One zlib stream for every row. Backpressure bounds decoded data to a stripe;
  // never concatenate a second, full-resolution copy of the uncompressed image.
  async function* rows() {
    let format: Buffer | undefined
    for (const part of parts) {
      const { header, beforeData, pixels } = decodePng(part)
      header.writeUInt32BE(height, 4)
      if (!format) {
        format = header
        chunks.push(pngChunk('IHDR', header), ...beforeData)
      } else if (!format.equals(header as never)) {
        throw Error('PNG 截图格式不一致，已取消导出')
      }
      yield pixels
    }
  }
  await pipeline(rows(), createDeflate(), async (data: AsyncIterable<Buffer>) => {
    for await (const bytes of data) chunks.push(pngChunk('IDAT', bytes))
  })
  chunks.push(pngChunk('IEND', Buffer.alloc(0)))
  return Buffer.concat(chunks as never)
}

async function assemble(parts: Shot[]) {
  const height = parts.reduce((sum, shot) => sum + shot.height, 0)
  const width = parts[0].width
  if (parts.length === 1 || height > 30000 || width * height > 64000000) {
    if (parts.length > 1 && !confirm(`长图超过单张安全尺寸，是否按顺序保存为 ${parts.length} 张无重叠 PNG？`)) return []
    for (const part of parts) decodePng(part)
    return parts.map(p => p.bytes)
  }
  return [await stitchPng(parts)]
}

type Options = Record<string, unknown>
interface ImageExporter {
  exportToImage(options: Options): unknown
  exportToHTML(options: Options): Promise<string>
  showExportDialog?(type: string, options: Options, filters?: { name: string; extensions: string[] }[]): Promise<string | null>
  recordLastExport(options: Options, file: string): unknown
  onExportSuccess(type: string, file: string, options: Options): void
}

// Some Windows builds expose only a fire-and-forget exportToImage proxy.
// Use the same system dialog mechanism as the directory picker; neither the
// document path nor the selected filename is ever interpreted as a command.
function chooseWindowsPng(key: string): Promise<string | null> {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$picker = New-Object System.Windows.Forms.SaveFileDialog',
    "$picker.Title = '墨章：导出 PNG'",
    "$picker.Filter = 'PNG (*.png)|*.png'",
    "$picker.DefaultExt = 'png'",
    '$picker.OverwritePrompt = $false', // The exporter rejects existing paths and creates with wx.
    '$picker.InitialDirectory = $env:INKCHAPTER_PNG_DIR',
    '$picker.FileName = $env:INKCHAPTER_PNG_NAME',
    'if ($picker.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($picker.FileName) }',
    '$picker.Dispose()',
  ].join('; ')
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return new Promise((resolve, reject) => {
    execFile(shell, ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], {
      windowsHide: true, timeout: 300000, encoding: 'utf8',
      env: { ...process.env, INKCHAPTER_PNG_DIR: path.isAbsolute(key) ? path.dirname(key) : '',
        INKCHAPTER_PNG_NAME: (path.isAbsolute(key) ? path.parse(key).name : 'document') + '.png' },
    }, (error, value) => {
      if (error) reject(Error('无法打开 PNG 保存对话框，请检查系统权限'))
      else resolve(value || null)
    })
  })
}

export function bindPngCapture(api: ImageExporter | undefined, source: () => { key: string; markdown: string; generation: number; revision: number },
  notify: (message: string) => void,
  begin?: () => { progress(text: string): void; error(text: string): void; cancel(text: string): void; close(): void },
  choose = process.platform === 'win32' ? chooseWindowsPng : undefined,
  run?: (work: () => Promise<unknown>) => Promise<unknown>, redraw?: RedrawHost) {
  if (!api?.exportToImage || (!api.showExportDialog && !choose) || !api.recordLastExport) return () => {}
  const original = api.exportToImage
  const own = Object.getOwnPropertyDescriptor(api, 'exportToImage')
  let active = true, running = false
  const queue = redraw && exportMutationQueue()
  let stopRedraw: (() => void) | undefined
  const wrapped = (options: Options) => run && options?.inkchapterSnapshot
    ? run(() => capture(options)) : capture(options)
  const capture = async (options: Options) => {
    if (!options?.inkchapterSnapshot) return original.call(api, options)
    if (running) return notify('长图正在导出')
    running = true
    let task: ReturnType<NonNullable<typeof begin>> | undefined
    try {
      const initial = source()
      let revision = initial.revision
      stopRedraw = consumeExportRedraw(queue, redraw, () => {
        try {
          const live = source()
          if (active && live.generation === initial.generation && live.key === initial.key &&
              live.markdown === initial.markdown && live.revision === initial.revision + 1) revision = live.revision
        } catch { /* Keep original revision: the next check will cancel. */ }
      })
      const current = () => {
        if (!active) return false
        try {
          const live = source()
          return live.generation === initial.generation && live.revision === revision &&
            live.key === initial.key && live.markdown === initial.markdown
        } catch { return false }
      }
      const destination = takePngDestination(options)
      const filePath = destination ? destination() : api.showExportDialog
        ? await api.showExportDialog('png', options, [{name: 'PNG', extensions: ['png']}])
        : await choose!(initial.key)
      if (!filePath) return
      if (!current()) { if (active) notify('文档已变化，长图导出已取消'); return }
      if (!path.isAbsolute(filePath) || !/\.png$/i.test(filePath)) throw Error('请选择 PNG 文件路径')
      task = begin?.()
      if (fs.existsSync(filePath)) throw Error('目标已存在，请选择新文件名')
      api.recordLastExport(options, filePath)
      const html = await api.exportToHTML({ ...options, forPrint: true, forImage: true })
      if (!current()) return task?.cancel('文档已变化，长图导出已取消')
      const doc = new DOMParser().parseFromString(html, 'text/html')
      doc.querySelectorAll('script,iframe,object,embed,base,meta[http-equiv="refresh"]').forEach(el => el.remove())
      if (initial.key) {
        for (const image of Array.from(doc.images)) {
          const src = image.getAttribute('src')
          if (src && !/^(?:https?:|data:|file:)/i.test(src))
            image.src = new URL(src.replace(/\\/g, '/'), pathToFileURL(initial.key).href).href
        }
      }
      const policy = doc.createElement('meta')
      policy.httpEquiv = 'Content-Security-Policy'
      policy.content = "default-src 'none'; img-src data: file: https: http:; style-src 'unsafe-inline' file:; font-src data: file:"
      doc.head.prepend(policy)
      const style = doc.createElement('style')
      style.textContent = `*{animation:none!important;transition:none!important;scroll-behavior:auto!important}
        html,body{margin:0!important;min-height:0!important;height:auto!important;overflow:visible!important;width:100%!important;padding:0!important;border:0!important}
        html body.typora-export #write{zoom:1!important;box-sizing:border-box!important;width:100%!important;min-width:0!important;max-width:none!important}
        #write :is(pre,.CodeMirror,.CodeMirror-scroll,.CodeMirror-sizer,figure,table){min-width:0!important;max-width:100%!important;box-sizing:border-box!important}
        #write .CodeMirror-scroll{margin:0!important;padding:0!important}
        #write .CodeMirror-sizer{border-right:0!important}`
      doc.head.append(style)
      const parts = await render('<!doctype html>' + doc.documentElement.outerHTML, Number(options.imageWidth), Number(options.inkchapterScale), current)
      task?.progress('正在合成长图')
      const files = await assemble(parts)
      if (!current()) return task?.cancel('文档已变化，长图导出已取消')
      if (!files.length) throw Error('未生成长图')
      const names = files.map((_, i) => files.length === 1 ? filePath : filePath.replace(/\.png$/i, '') + `-${String(i+1).padStart(3,'0')}.png`)
      if (names.some(name => fs.existsSync(name))) throw Error('分段目标已存在，请选择新文件名')
      const authorized = () => {
        if (!current()) return false
        try { destination?.check?.(); return true } catch { return false }
      }
      for (const [i, bytes] of files.entries()) {
        if (destination?.beforePart) await destination.beforePart()
        destination?.check?.()
        if (!current()) throw Error(`文档已变化，已保存 ${i} 张，请重新导出`)
        await writePngExclusive(names[i], new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), authorized)
      }
      destination?.complete?.(names.length)
      api.onExportSuccess('image', names[0], options)
    } catch (error) {
      const message = (error as NodeJS.ErrnoException)?.code ? '长图写入失败，请检查文件名及权限' : error instanceof Error ? error.message : '长图导出失败'
      if (task) task.error(message)
      else if (active) notify(message)
    } finally {
      stopRedraw?.(); stopRedraw = undefined
      running = false
      // Typora owns its own export result and any unrelated notification.
      task?.close()
    }
  }
  api.exportToImage = wrapped
  return () => {
    active = false
    queue?.observer.disconnect()
    stopRedraw?.()
    if (api.exportToImage !== wrapped) return
    if (own) Object.defineProperty(api, 'exportToImage', own)
    else Reflect.deleteProperty(api, 'exportToImage')
  }
}
