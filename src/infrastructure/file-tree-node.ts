import * as fs from 'fs'
import * as path from 'path'
import { frontMatterCloser, frontMatterOpener } from './markdown-source-blocks'

export function normalizedCompare(p: string): string {
  return p.replace(/\\+$/, '').toLowerCase()
}

function treeNodes(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('#file-library-tree .file-library-node'))
}

export function findTreeNodeByExactPath(root: ParentNode, absolutePath: string): HTMLElement | null {
  const wanted = normalizedCompare(absolutePath)
  for (const node of treeNodes(root)) {
    const p = node.getAttribute('data-path')
    if (p && normalizedCompare(p) === wanted) return node
  }
  return null
}

interface ListItem { path: string; summary?: string }
interface FileListView {
  appendItemToView(item: ListItem, ...args: unknown[]): HTMLElement | undefined
  update(path: string, summary?: string): void
  getItem(path: string): ListItem | undefined
  findElemFromPath(path: string, exact: boolean): ArrayLike<HTMLElement>
}
interface SummaryHost {
  option?: { appVersion?: string }
  editor?: { library?: { fileList?: FileListView } }
  bundle?: { filePath?: string; savedContent?: string }
  getMountFolder?(): string
}

const previewLimit = 16 * 1024

/** Typora normally supplies 601 bytes, or only 200 characters on save. */
function bodyLines(prefix: string) {
  const lines = prefix.slice(0, previewLimit).split(/\r\n?|\n/)
  if (!frontMatterOpener.test(lines[0])) return
  const result: string[] = []
  let body = false
  for (let i = 1; i < lines.length && result.length < 2; i++) {
    if (!body) { body = frontMatterCloser.test(lines[i]); continue }
    const line = lines[i].trim()
    if (!line || /^(?:---+|===+)$/.test(line)) continue
    const title = /^#{1,6}[ \t]+/.exec(line)
    if (title && result.length) continue
    const text = line.slice(title?.[0].length ?? 0, 1024).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__|\x60|\*)(.+?)\1/g, '$2').trim()
    if (text) result.push(text.slice(0, 500))
  }
  return result
}

/** Only extend a truncated native preview, never read the whole document. */
async function longerPrefix(root: string, file: string, prefix: string) {
  const relative = path.relative(root, file)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !/\.(md|markdown)$/i.test(file) ||
      await fs.promises.realpath(file) !== file) return
  const handle = await fs.promises.open(file, 'r')
  try {
    const bytes = new Uint8Array(previewLimit)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    const source = new TextDecoder().decode(bytes.subarray(0, bytesRead))
    if (source.startsWith(prefix.replace(/^\uFEFF/, '').replace(/\uFFFD$/, ''))) return bodyLines(source)
  } finally { await handle.close() }
}

/** Project onto native rows only; leave Typora's original summary and sort keys intact. */
export function bindFileListSummaries(host: unknown): () => void {
  const file = host as SummaryHost
  const list = file?.editor?.library?.fileList
  if (file?.option?.appVersion !== '1.6.7' || !list || typeof list.appendItemToView !== 'function' ||
      typeof list.update !== 'function' || typeof list.getItem !== 'function' || typeof list.findElemFromPath !== 'function') return () => {}
  const { appendItemToView, update } = list
  const paint = (row: HTMLElement | undefined, name: string, raw?: string, fromList = true) => {
    if (!raw || !/^\uFEFF?---/.test(raw) || row?.dataset.path !== name) return
    const box = row.querySelector<HTMLElement>(':scope > .file-list-item-summary')
    if (!box) return
    const saved = fromList && file.bundle?.filePath === name ? file.bundle.savedContent : undefined
    const source = raw.length <= 601 && saved?.startsWith(raw) ? saved : raw
    const lines = bodyLines(source)
    if (!lines) return
    const show = (parts: string[]) => box.replaceChildren(parts[0] ?? '', ...(parts[1] ? [document.createElement('br'), parts[1]] : []))
    show(lines)
    if (!fromList || lines.length === 2 || source === saved || raw.length > 601) return
    // A save notice is 200 characters; a file preview can lose a BOM and a partial UTF-8 character.
    if (raw.length !== 200 && new TextEncoder().encode(raw).length < 601 - 6) return
    const root = file.getMountFolder?.(), marker = box.firstChild
    if (root) void longerPrefix(root, name, raw).then(more => {
      if (more && more.length > lines.length && box.firstChild === marker && row.dataset.path === name && list.appendItemToView === append) show(more)
    }).catch(() => { /* Missing or changed file: keep only confirmed body text. */ })
  }
  const append: FileListView['appendItemToView'] = function (this: FileListView, item, ...args) {
    const row = appendItemToView.call(this, item, ...args)
    if (row && item) paint(row, item.path, item.summary)
    return row
  }
  const refresh: FileListView['update'] = function (this: FileListView, name, raw) {
    update.call(this, name, raw)
    if (raw && /^\uFEFF?---/.test(raw)) paint(this.findElemFromPath(name, true)[0], name, raw, false)
  }
  const existing = (restore: boolean) => {
    for (const row of document.querySelectorAll<HTMLElement>('#file-library-list-children .file-list-item[data-path]')) {
      const name = row.dataset.path!, raw = list.getItem(name)?.summary
      if (restore) { if (raw && /^\uFEFF?---/.test(raw)) update.call(list, name, raw) }
      else paint(row, name, raw)
    }
  }
  list.appendItemToView = append
  list.update = refresh
  existing(false)
  return () => {
    if (list.appendItemToView === append) list.appendItemToView = appendItemToView
    if (list.update === refresh) { list.update = update; existing(true) }
  }
}
