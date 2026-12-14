import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { pathToFileURL } from 'url'
import { spawn } from 'child_process'
import type { Readable, Writable } from 'stream'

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
  const executable = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
    .flatMap(base => base ? ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe']
      .map(name => path.join(base, name)) : []).find(file => fs.existsSync(file))
  if (!executable) throw Error('完整长图需要安装 Microsoft Edge 或 Chrome')
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'inkchapter-render-'))
  const file = path.join(dir, 'page.html')
  try {
    await fs.promises.writeFile(file, html, { flag: 'wx' })
    const child = spawn(executable, ['--headless=new', '--no-first-run', '--no-default-browser-check',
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

async function assemble(parts: Shot[]) {
  if (parts.length === 1) return [parts[0].bytes]
  const height = parts.reduce((sum, shot) => sum + shot.height, 0)
  const width = parts[0].width
  if (height > 30000 || width * height > 64000000) {
    if (!confirm(`长图超过单张安全尺寸，是否按顺序保存为 ${parts.length} 张无重叠 PNG？`)) return []
    return parts.map(p => p.bytes)
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('长图内存不足，请按章节分段导出')
  let y = 0
  try {
    for (const shot of parts) {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(shot.bytes)], {type: 'image/png'}))
      try { ctx.drawImage(bitmap, 0, y); y += bitmap.height } finally { bitmap.close() }
    }
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!blob || y !== height) throw Error('长图编码失败')
    return [Buffer.from(await blob.arrayBuffer())]
  } finally { canvas.width = canvas.height = 0 }
}

type Options = Record<string, unknown>
interface ImageExporter {
  exportToImage(options: Options): unknown
  exportToHTML(options: Options): Promise<string>
  onExportSuccess(type: string, file: string, options: Options): void
}
interface Bridge { invoke(name: string, options: object): Promise<{ filePath?: string }> }

export function bindPngCapture(api: ImageExporter | undefined, source: () => { key: string; markdown: string },
  notify: (message: string) => void) {
  const bridge = (globalThis as { JSBridge?: Bridge }).JSBridge
  if (!bridge || !api?.exportToImage) return () => {}
  const original = api.exportToImage
  const own = Object.getOwnPropertyDescriptor(api, 'exportToImage')
  let active = true, running = false
  const wrapped = async (options: Options) => {
    if (!options?.inkchapterSnapshot) return original.call(api, options)
    if (running) return notify('长图正在导出')
    running = true
    try {
      const initial = source()
      const current = () => {
        if (!active) return false
        const live = source()
        return live.key === initial.key && live.markdown === initial.markdown
      }
      const { filePath } = await bridge.invoke('dialog.showSaveDialog', {
        defaultPath: initial.key ? path.join(path.dirname(initial.key), path.parse(initial.key).name + '.png') : 'InkChapter.png',
        filters: [{name: 'PNG', extensions: ['png']}],
      })
      if (!filePath || !current()) return
      if (fs.existsSync(filePath)) throw Error('目标已存在，请选择新文件名')
      const html = await api.exportToHTML({ ...options, forPrint: true, forImage: true })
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
        html,body{min-height:0!important;height:auto!important;overflow:visible!important;width:100%!important;padding:0!important;border:0!important}
        html body.typora-export #write{zoom:1!important;box-sizing:border-box!important;width:100%!important;min-width:0!important;max-width:none!important}
        #write :is(pre,.CodeMirror,.CodeMirror-scroll,.CodeMirror-sizer,figure,table){min-width:0!important;max-width:100%!important;box-sizing:border-box!important}
        #write .CodeMirror-scroll{margin:0!important;padding:0!important}
        #write .CodeMirror-sizer{border-right:0!important}`
      doc.head.append(style)
      const parts = await render('<!doctype html>' + doc.documentElement.outerHTML, Number(options.imageWidth), Number(options.inkchapterScale), current)
      const files = await assemble(parts)
      if (!files.length || !current()) return
      const names = files.map((_, i) => files.length === 1 ? filePath : filePath.replace(/\.png$/i, '') + `-${String(i+1).padStart(3,'0')}.png`)
      if (names.some(name => fs.existsSync(name))) throw Error('分段目标已存在，请选择新文件名')
      for (const [i, bytes] of files.entries()) {
        if (!current()) throw Error(`文档已变化，已保存 ${i} 张，请重新导出`)
        await fs.promises.writeFile(names[i], new Uint8Array(bytes), {flag:'wx'})
      }
      api.onExportSuccess('image', names[0], options)
    } catch (error) { notify((error as NodeJS.ErrnoException).code ? '长图写入失败，请检查文件名及权限' : (error as Error).message) }
    finally { running = false; document.body.classList.remove('ty-show-notification') }
  }
  api.exportToImage = wrapped
  return () => {
    active = false
    if (api.exportToImage !== wrapped) return
    if (own) Object.defineProperty(api, 'exportToImage', own)
    else Reflect.deleteProperty(api, 'exportToImage')
  }
}
