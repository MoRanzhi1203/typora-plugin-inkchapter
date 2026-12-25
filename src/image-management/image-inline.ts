import * as nodeFs from 'fs'
import * as path from 'path'
import { buildLineSpans } from '../document-utilities/document-markdown-literal-exclusion-v1'
import { inlineDocumentIssue, paragraphEnd } from './image-source-insertion'
import { sameBytes, imageFormat, exceedsInlineLimit, inlineParagraphError, inlineParagraphLimit, single, inspect, decodeInlineImage, validateImageData } from './image-validation'
export { decodeInlineImage, validateImageData, inspectImageBytes } from './image-validation'
import { readImageBytes } from './image-signature'
import { githubErrorMessage, privateConversion } from './github-connection-test'
import { migrationPathExists } from './migration-path-exists'
import { applySourcePatches } from '../infrastructure/document-source-transaction'
import { parseMarkdownImageReferences, type MarkdownImageReference } from './image-asset-model'
import { detachedImageToken, encodeImageFilePath, relativeMarkdownImagePath } from './image-reference-rewrite'

const fs = nodeFs.promises
const total = 32 * 1024 * 1024

async function localImagePathExists(file: string, directory = false) {
  try { return await migrationPathExists(file, directory) }
  catch { throw Error('图片路径不可用或包含重定向，请选择本地文件和目录') }
}

export async function readLocal(file: string, identities?: Map<string, nodeFs.BigIntStats>, inline = false) {
  return inspect(await localBytes(file, identities, inline))
}

export class MissingLocalImage extends Error {}

async function localBytes(file: string, identities?: Map<string, nodeFs.BigIntStats>, inline = false) {
  if (/^(?:\\\\|\/\/)/.test(file)) throw Error('请先将网络文件复制到本地')
  if (!await localImagePathExists(file)) throw new MissingLocalImage('本地图片缺失或路径已变化')
  const data = await readImageBytes(file, identities, inline)
  return Buffer.from(data.buffer, data.byteOffset, data.byteLength)
}

async function removeOwnedIncompleteFile(
  file: string,
  owned: { dev: bigint; ino: bigint },
  expected: Buffer,
): Promise<void> {
  try {
    const before = await fs.lstat(file, { bigint: true })
    if (!before.isFile() || before.dev !== owned.dev || before.ino !== owned.ino) return
    const bytes = await fs.readFile(file)
    if (bytes.length > expected.length || bytes.some((value, index) => value !== expected[index])) return
    const after = await fs.lstat(file, { bigint: true })
    if (after.isFile() && after.dev === owned.dev && after.ino === owned.ino) await fs.unlink(file)
  } catch { /* A replaced or inaccessible path is not ours to remove. */ }
}

export function imageObjectName(image: ReturnType<typeof inspect>, alternate = false) {
  const extension = image.format === 'jpeg' ? 'jpg' : image.format === 'svg+xml' ? 'svg' : image.format
  return image.hash + (alternate ? '-copy.' : '.') + extension
}

export async function extract(dir: string, image: ReturnType<typeof inspect>, current: () => boolean, reused?: () => void, alternate = false) {
  // Reject redirected ancestors before mkdir: realpath alone would silently
  // authorize a different gallery, including one reached through a junction.
  if (/^(?:\\\\|\/\/)/.test(dir)) throw Error('请先选择本地图库目录')
  if (!await localImagePathExists(dir, true)) {
    if (!current()) throw Error('文档已变化或任务已取消')
    await fs.mkdir(dir, { recursive: true })
  }
  if (!current()) throw Error('文档已变化或任务已取消')
  if (!await localImagePathExists(dir, true)) throw Error('图库路径已变化')
  const root = await fs.realpath(dir)
  if (!current()) throw Error('文档已变化或任务已取消')
  const dest = path.join(root, imageObjectName(image, alternate))
  const verify = async () => {
    // The source is already validated. Compare its bytes, including for existing files.
    const saved = await localBytes(dest)
    if (!sameBytes(saved, image.bytes))
      throw Error('提取目标冲突或校验失败')
    if (!current()) throw Error('文档已变化或任务已取消')
  }
  let handle: Awaited<ReturnType<typeof fs.open>>
  try { handle = await fs.open(dest, 'wx') }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    if (!current()) throw Error('文档已变化或任务已取消')
    await verify()
    reused?.()
    return dest
  }
  let owned: { dev: bigint; ino: bigint } | undefined
  try {
    const stat = await handle.stat({ bigint: true })
    owned = { dev: stat.dev, ino: stat.ino }
    if (!current()) throw Error('文档已变化或任务已取消')
    await handle.writeFile(new Uint8Array(image.bytes))
    await handle.sync()
    if (!current()) throw Error('文档已变化或任务已取消')
  } catch (error) {
    await handle.close().catch(() => {})
    if (owned) await removeOwnedIncompleteFile(dest, owned, image.bytes)
    throw error
  }
  await handle.close()
  await verify()
  return dest
}

export type InlineOperation = 'embed' | 'extract' | 'share' | 'relative' | 'absolute' | 'migrate'

/** Resolve the insertion by the actual changed range, not the first equal URL. */
export function insertedLocalImages(previous: string, next: string, file: string): string[] {
  let start = 0
  while (start < previous.length && start < next.length && previous[start] === next[start]) start++
  let end = next.length, oldEnd = previous.length
  while (end > start && oldEnd > start && next[end - 1] === previous[oldEnd - 1]) { end--; oldEnd-- }
  if (!next.slice(start, end).match(/!\[|<img\b/i)) return []
  // A replacement can also be an undo, a move, or a path edit. Only act on
  // complete added tokens; a repeated destination alone says nothing about identity.
  if (oldEnd !== start && previous.slice(start, oldEnd).trim()) return []
  const refs = parseMarkdownImageReferences(next, file)
  const counts = new Map<string, number>()
  for (const ref of refs) {
    const key = ref.resolved.fsPath?.toLowerCase()
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return refs.filter(r => r.resolved.fsPath && counts.get(r.resolved.fsPath.toLowerCase()) === 1 &&
    r.tokenStart >= start && r.tokenEnd <= end)
    .map(r => r.referenceId)
}

export async function inlineFileTokens(files: readonly File[], current: () => boolean,
  validate = validateImageData, staging = false): Promise<string[]> {
  let used = 0
  const tokens = []
  for (const file of files) {
    if (!current()) throw Error('文档已变化，已取消插入')
    if (!file.size || file.size > single || (used += file.size) > total * .75)
      throw Error('图片超过内嵌限制')
    if (!staging && exceedsInlineLimit(file.size)) throw Error(inlineParagraphError)
    const bytes = Buffer.from(await file.arrayBuffer()), format = imageFormat(bytes)
    if (bytes.length !== file.size) throw Error('插入图片大小已变化')
    const mime = `image/${format}`
    if (file.type && file.type.toLowerCase() !== mime) throw Error('图片内容与类型不一致')
    const uri = `data:${mime};base64,${bytes.toString('base64')}`
    await validate(uri)
    if (!current()) throw Error('文档已变化，已取消插入')
    const name = file.name.replace(/\.[^.]*$/, '').replace(/[\r\n[\]\\<>]/g,' ').trim()
    const token = `![${name || '图片'}](${uri})`
    const issue = !staging && inlineDocumentIssue(token,[0])
    if (issue) throw Error(issue)
    tokens.push(token)
  }
  return tokens
}

/** Bind to a unique top-level plain paragraph. Never guess offsets for a
 * selection, a formatted block, a repeated paragraph or a source-mode edit. */
export function imageInsertionPoint(markdown: string, paragraph: HTMLElement) {
  const root = paragraph.parentElement
  if (!root || root.id !== 'write' || paragraph.tagName !== 'P') throw Error('请在普通正文段落中插入')
  const text = (paragraph.textContent ?? '').replace(/\u200b/g,'')
  if (paragraph.querySelector('img, a, code, em, strong, del, input, [mdtype], [contenteditable="false"]'))
    throw Error('请在普通正文段落中插入')
  if (!text && paragraph === root.lastElementChild) return markdown.length
  const lines = buildLineSpans(markdown)
  const matches = lines.filter(line => line.text === text)
  const line = matches[0]
  if (matches.length === 1 && paragraphEnd(markdown,lines,line.index) !== null &&
      !Array.from(root.children).some(other => other !== paragraph && other.tagName === 'P' &&
        other.textContent?.replace(/\u200b/g, '') === text)) return line.contentEnd
  throw Error('请在文末空段或独立普通段落末尾插入图片')
}

export function bindInlineFiles(enabled: () => boolean,
  insert: (files: File[], paragraph: HTMLElement) => Promise<void>, warn: (message: string) => void) {
  const handle = (event: ClipboardEvent | DragEvent) => {
    if (!event.isTrusted || event.defaultPrevented || !(event.target instanceof Element) ||
        !event.target.closest('#write') || event.target.closest('input,textarea,.CodeMirror') || !enabled()) return
    const drop = 'dataTransfer' in event
    const data = drop ? event.dataTransfer : event.clipboardData
    const files = Array.from(data?.files ?? [])
    if (!files.length || !files.every(f => /^image\//i.test(f.type) || /\.(?:png|webp|gif|jpe?g|svg)$/i.test(f.name))) return
    event.preventDefault()
    event.stopImmediatePropagation()
    const selection = document.getSelection()
    const node = drop ? event.target : selection?.anchorNode
    const p = (node instanceof Element ? node : node?.parentElement)?.closest('p')
    if (!p || (!drop && (!selection?.isCollapsed || !selection.rangeCount))) return warn('请先定位到正文段落末尾')
    if (!drop && selection) {
      const tail = selection.getRangeAt(0).cloneRange()
      tail.setEnd(p,p.childNodes.length)
      if (tail.toString().replace(/\u200b/g,'')) return warn('请移至段落末尾再粘贴图片')
    }
    void insert(files,p).catch(e => warn((e as Error).message))
  }
  window.addEventListener('paste',handle,true)
  window.addEventListener('drop',handle,true)
  return () => {
    window.removeEventListener('paste',handle,true)
    window.removeEventListener('drop',handle,true)
  }
}

export class RemoteImageReadError extends Error {
  constructor(line: number, cause: unknown, url = '') {
    const blocked = cause instanceof Error && cause.message === 'PRIVATE_CONVERSION'
    super('第 ' + line + ' 行：' + (blocked ? '' : '远端图片读取失败。') +
      (githubErrorMessage(cause) ?? '请核对链接和网络。' +
        (/^https:\/\/(?:raw\.githubusercontent\.com|(?:api\.)?github\.com)\//i.test(url) ? privateConversion : '')))
    this.privateSource = blocked
  }
  readonly privateSource: boolean
}

export interface ImageReadOptions {
  privateSource?: (url: string) => boolean
  readFallback?: (url: string) => Promise<(ReturnType<typeof inspect> & { sourceFile?: string }) | undefined>
  readRemote?: (url: string) => Promise<ReturnType<typeof inspect>>
  /** Scoped bridge reads are checked against the document directory on every pass. */
  readImage?: (file:string) => ReturnType<typeof inspect>
  current: () => boolean; progress?: (done: number, count: number) => void
  validate?: (uri: string) => Promise<void>
}

/** Read each address once within this operation. Content and object identity stay separate. */
export async function readImageBatch(selected: readonly MarkdownImageReference[], input: ImageReadOptions,
  inline = false, allowRemote = true) {
  const check = () => { if (!input.current()) throw Error('文档已变化或任务已取消') }
  const assets = new Map<string, ReturnType<typeof inspect>>()
  let recoveryBytes = 0
  const recovered = new Map<string, ReturnType<typeof inspect>>()
  const expectedFiles = new Map<string, string>()
  const recoveredUrls = new Set<string>()
  const recoveredFiles = new Map<string,string>()
  const fallback = async (url: string) => {
    check()
    const copy = await input.readFallback?.(url)
    check()
    if (copy) recoveredUrls.add(url)
    if (copy?.sourceFile) expectedFiles.set(copy.sourceFile, copy.hash)
    return copy
  }
  // Preflight every restricted URL locally before allowing any network access or writes.
  if (input.privateSource) for (const ref of selected) {
    const { kind, decoded } = ref.resolved
    if (kind !== 'remote' || recovered.has(decoded) || !input.privateSource(decoded)) continue
    const copy = await fallback(decoded)
    if (!copy) throw new RemoteImageReadError(ref.startLine, Error('PRIVATE_CONVERSION'))
    recoveryBytes += copy.bytes.length
    if (recoveryBytes > total) throw Error('图片总量超过限制，请使用资源包')
    recovered.set(decoded, copy)
  }
  const outputs = new Map<string, { uri: string; image: ReturnType<typeof inspect>; refs: MarkdownImageReference[] }>()
  const entries: Array<{ ref: MarkdownImageReference; image: ReturnType<typeof inspect> }> = []
  let decoded = 0
  const errors: string[] = []
  for (const [i, ref] of selected.entries()) {
    check()
    try {
      const { fsPath, kind, decoded: raw } = ref.resolved
      const remote = kind === 'remote' && allowRemote && (input.readRemote || recovered.has(raw))
      if (!fsPath && kind !== 'data' && !remote) throw Error('请先下载远程图片或修复引用')
      const key = fsPath ?? raw
      let image = assets.get(key)
      if (!image) {
        if (fsPath) {
          try { image = input.readImage?.(fsPath) ?? await readLocal(fsPath, undefined, inline) }
          catch (error) {
            if (input.readImage || !(error instanceof MissingLocalImage)) throw error
            const copy = await input.readFallback?.(fsPath)
            if (!copy?.sourceFile || copy.sourceFile === fsPath) throw error
            recoveredFiles.set(fsPath,copy.sourceFile)
            image = copy
          }
        } else if (remote) {
          try { image = recovered.get(raw) ?? await input.readRemote!(raw) }
          catch (error) {
            image = await fallback(raw)
            if (!image) throw new RemoteImageReadError(ref.startLine, error, raw)
          }
        } else image = decodeInlineImage(raw)
        check()
        if (fsPath) expectedFiles.set(recoveredFiles.get(fsPath) ?? fsPath, image.hash)
        decoded += image.bytes.length
        if (decoded > total) throw Error('图片总量超过限制，请使用资源包')
        const previous = outputs.get(image.hash)
        if (previous) {
          if (!sameBytes(previous.image.bytes, image.bytes))
            throw Error('图片摘要相同但内容不同，已停止转换')
        } else {
          if (inline && kind !== 'data' && exceedsInlineLimit(image.bytes.length)) throw Error(inlineParagraphError)
          const uri = inline || input.validate ? `data:image/${image.format};base64,${image.bytes.toString('base64')}` : ''
          await input.validate?.(uri)
          outputs.set(image.hash, { uri: inline ? uri : '', image, refs:[] })
        }
        if (previous) image = previous.image
        assets.set(key, image)
      }
      entries.push({ ref, image })
      outputs.get(image.hash)!.refs.push(ref)
    } catch (e) {
      // No write can proceed after a failed read. Avoid retrying repeated URLs or exposing transport details.
      if (e instanceof RemoteImageReadError) throw e
      if (e instanceof MissingLocalImage && input.readFallback && !input.readImage)
        throw new MissingLocalImage('第 ' + ref.startLine + ' 行：本地图片缺失，未找到可核验的副本。请恢复原文件或重新选择图片。')
      const reason = (e as NodeJS.ErrnoException).code ? '文件无法读取' : (e as Error).message
      errors.push(`第 ${ref.startLine} 行：${reason}`)
      if (decoded > total || errors.length >= 8) break
    }
    input.progress?.(i + 1, selected.length)
  }
  if (errors.length) throw Error(errors.join('；'))
  check()
  // Dialogs, image decoding and indexing all yield control. Re-read the
  // actual files before committing, not just the path or an earlier index row.
  const verifyAssets = async (revalidate?: () => Promise<boolean>) => {
    const identities = new Map<string, nodeFs.BigIntStats>()
    for (const [filePath, digest] of expectedFiles) {
      check()
      if ((input.readImage?.(filePath) ?? await readLocal(filePath, identities)).hash !== digest) throw Error('图片内容已变化，原引用未修改')
    }
    check()
    if (revalidate && !await revalidate()) throw Error('文档或图库配置已变化，原引用未修改')
    for (const file of recoveredFiles.keys()) {
      if (!expectedFiles.has(file) && nodeFs.lstatSync(file,{throwIfNoEntry:false})) throw Error('原图片路径已变化，请重新检查')
    }
    verifyIdentities(identities)
    check()
  }
  return { entries, outputs, expectedFiles, recoveredUrls, recoveredFiles, verifyAssets, check }
}

function verifyIdentities(identities: Map<string,nodeFs.BigIntStats>) {
  // A later read or policy refresh can outlive the file we just hashed.
  // Compare the open handle's identity with the path without yielding again.
  for (const [filePath, before] of identities) {
    const now = nodeFs.lstatSync(filePath, { bigint: true })
    if (!now.isFile() || now.dev !== before.dev || now.ino !== before.ino || now.size !== before.size ||
        now.mtimeNs !== before.mtimeNs || now.ctimeNs !== before.ctimeNs)
      throw Error('图片内容已变化，原引用未修改')
  }
}

/** Only target locators and hashes live as long as the corresponding native history entry. */
export async function verifyImageTargets(targets: ReadonlyMap<string,string>, current: () => boolean,
  remote?: ImageReadOptions['readRemote']) {
  const identities = new Map<string,nodeFs.BigIntStats>()
  for (const [locator,digest] of targets) {
    if (!current()) return false
    const image = path.isAbsolute(locator) ? await readLocal(locator,identities) : await remote?.(locator)
    if (image?.hash !== digest) return false
  }
  verifyIdentities(identities)
  return current()
}

export async function convertImageReferences(input: ImageReadOptions & {
  markdown: string; file: string; action: InlineOperation | 'cloud' | 'save'; directory?: string
  upload?: (image: ReturnType<typeof inspect>, beforeWrite: () => Promise<void>) => Promise<string>
  targets?: readonly string[]; target?: string
  approveExtraction?: (references: number, unique: number, bytes: number) => boolean
  beforeCopy?: () => Promise<boolean>
}) {
  const { markdown, file, action, directory } = input
  if (Buffer.byteLength(markdown) > total) throw Error('文档超过 32 MiB，请使用资源包')
  if (action === 'save' && (!input.targets?.length || !input.readImage || !input.beforeCopy)) throw Error('缺少保存目标或授权')
  if (action === 'cloud' && (!input.targets?.length || !input.upload)) throw Error('请选择图片并连接云端图库')
  const refs = parseMarkdownImageReferences(markdown, file)
  const targets = input.targets && new Set(input.targets)
  const inline = action === 'embed' || action === 'share'
  const selected = refs.filter(r => targets ? targets.has(r.referenceId) : input.target ? r.referenceId === input.target : action === 'extract'
    ? r.resolved.kind === 'data' : action === 'embed' || action === 'migrate' ? !!r.resolved.fsPath : true)
  if (input.target && selected.length !== 1) throw Error('图片引用已变化')
  if (input.targets && selected.length !== input.targets.length) throw Error('所选图片引用已变化')
  if (action === 'extract' && !targets && selected.some(r => r.resolved.kind !== 'data')) throw Error('不是内嵌图片')
  const { entries, outputs, expectedFiles, verifyAssets, check } = await readImageBatch(selected, input, inline,
    !!targets && ['extract','migrate','embed','cloud'].includes(action))
  const patches: Array<{ start: number; before: string; after: string }> = []
  const redoTargets = new Map<string,string>()
  const pending: Array<{ ref: MarkdownImageReference; image: ReturnType<typeof inspect> }> = []
  let used = Buffer.byteLength(markdown)
  const replace = (r: MarkdownImageReference, dest: string) => {
    // Shared definitions may also be used by ordinary links. Detach just the image.
    const detach = r.syntax === 'markdown-reference'
    const start = detach ? r.tokenStart : r.destinationStart
    const before = markdown.slice(start, detach ? r.tokenEnd : r.destinationEnd)
    if (!detach && before !== r.rawDestination) throw Error('图片位置不匹配')
    const after = detach ? detachedImageToken(markdown, r, dest) : dest
    if (after == null) throw Error('引用式图片标题或标记过于复杂，无法安全转换')
    if (after === before) return
    used += Buffer.byteLength(after) - Buffer.byteLength(before)
    if (used > total) throw Error('转换后超过 32 MiB，请使用资源包')
    patches.push({ start, before, after })
  }
  for (const {ref, image} of entries) {
    const { fsPath, kind } = ref.resolved
    if (action === 'extract' || action === 'migrate' || action === 'cloud' || action === 'save') pending.push({ ref, image })
    else if (action === 'relative' || action === 'absolute') {
      if (!fsPath) throw Error('请先提取内嵌图片')
      const value = action === 'relative' ? path.relative(path.dirname(file), fsPath) : fsPath
      if (action === 'relative' && path.isAbsolute(value)) throw Error('跨卷无法使用相对路径')
      if (!expectedFiles.has(fsPath)) throw Error('原图片缺失，请先恢复副本或转换引用')
      redoTargets.set(fsPath,image.hash)
      replace(ref, encodeImageFilePath(value))
    } else if (kind !== 'data' || (ref.syntax === 'markdown-reference' && action !== 'share')) replace(ref, outputs.get(image.hash)!.uri)
  }
  if (pending.length && input.approveExtraction) {
    const distinct = new Map(pending.map(({ image }) => [image.hash, image.bytes.length]))
    if (!input.approveExtraction(pending.length, distinct.size, [...distinct.values()].reduce((a,b) => a+b, 0)))
      throw Error(action === 'migrate' ? '已取消迁移，原引用未变' : '已取消提取')
  }
  if (pending.length && expectedFiles.size) await verifyAssets()
  if (action === 'cloud') {
    const uploaded = new Map<string, string>()
    for (const { ref, image } of pending) {
      check()
      let url = uploaded.get(image.hash)
      if (!url) {
        url = await input.upload!(image, () => verifyAssets(input.beforeCopy))
        check()
        const parsed = new URL(url)
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || /[\s<>"()]/.test(url))
          throw Error('云端图片地址无效')
        uploaded.set(image.hash, url)
      }
      redoTargets.set(url,image.hash)
      replace(ref, url)
    }
    pending.length = 0
  }
  const files = new Map<string, string>()
  for (const { ref, image } of pending) {
    check()
    if (!directory) throw Error('未配置可用的图片目录')
    if (!files.has(image.hash) && input.beforeCopy && !await input.beforeCopy())
      throw Error('文档、磁盘或图库配置已变化，已停止复制')
    const dest = files.get(image.hash) ?? await extract(directory, image, input.current)
    redoTargets.set(dest,image.hash)
    expectedFiles.set(dest, image.hash)
    files.set(image.hash, dest)
    if (action !== 'save') replace(ref, relativeMarkdownImagePath(file, dest))
  }
  check()
  const result = applySourcePatches(markdown, patches)
  if (action === 'save') await verifyAssets()
  else if (pending.length) {
    const after = parseMarkdownImageReferences(result, file)
    if (after.length !== refs.length) throw Error('迁移后引用数量不一致')
    const indices = new Map(refs.map((r,i) => [r.referenceId,i]))
    const verified = new Set<string>()
    for (const {ref,image} of pending) {
      const target = after[indices.get(ref.referenceId)!]?.resolved.fsPath
      const expected = files.get(image.hash)!
      if (!target) throw Error('无法解析迁移后的图片位置')
      const key = `${image.hash}\0${target}`
      if (verified.has(key)) continue
      check()
      const destination = await fs.realpath(expected)
      const actual = await fs.realpath(target)
      if (destination !== actual) {
        const sourceStat = await fs.stat(actual, {bigint:true})
        const targetStat = await fs.stat(destination, {bigint:true})
        if (!sourceStat.ino || sourceStat.dev !== targetStat.dev || sourceStat.ino !== targetStat.ino)
          throw Error('迁移后图片路径回读不一致')
      }
      verified.add(key)
    }
    await verifyAssets()
  }
  if (action === 'embed' && patches.length && result.length > inlineParagraphLimit) {
    // The parsed references are in source order. An indirect image is detached
    // at its own token, never at a shared definition elsewhere in the document.
    let shift = 0
    const issue = inlineDocumentIssue(result,patches.map(p => {
      const offset = p.start + shift
      shift += p.after.length - p.before.length
      return offset
    }))
    if (issue) throw Error(issue)
  }
  if (action === 'share') {
    const after = parseMarkdownImageReferences(result, file)
    const issue = inlineDocumentIssue(result,after.map(r => r.tokenStart))
    if (issue) throw Error(issue)
    if (after.length !== refs.length || after.some(r => r.resolved.kind !== 'data')) throw Error('分享副本仍有外部图片')
  }
  return { markdown: result, verifyAssets, redoTargets, count: selected.length, changed: patches.length, files: [...files.values()],
    delta: used - Buffer.byteLength(markdown), unique: outputs.size }
}
