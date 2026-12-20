/**
 * 把当前 DOM 图片映射回 Markdown 中的唯一引用，并只替换目标地址。
 *
 * 身份策略：远程 URL / 本地绝对路径 + 同 URL 出现序号；绝不单独使用
 * alt、文件名或图号确定资产。引用式只分离目标标记，保留共享定义、alt、图号、
 * 图名与文档其它内容。
 */

import * as path from 'path'
import {
  parseMarkdownImageReferences,
  resolveImageDestination,
  type MarkdownImageReference,
} from './image-asset-model'
import { buildImageDestination } from './image-path-codec'

/** Same text for the standalone clipboard and authorized paged copies. */
export function inlineImageMarkdown(alt:string,uri:string) {
  return `![${alt.replace(/[[\]\\]/g, '\\$&')}](${uri})`
}

export type ReferenceSelectionReason =
  | 'NO_REFERENCE'
  | 'UNSUPPORTED_SYNTAX'

export interface ReferenceSelection {
  reference: MarkdownImageReference | null
  reason?: ReferenceSelectionReason
}

function normalizeLocal(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function candidatesFor(rawDestinations: Array<string | null | undefined>): string[] {
  return rawDestinations
    .map(value => (typeof value === 'string' ? value.trim() : ''))
    .filter(Boolean)
}

/**
 * 选择当前图片对应的引用。
 * `occurrenceIndex` = 当前图片在“同一远程 URL/同一本地路径”的图片中的序号。
 */
export function selectMarkdownImageReference(input: {
  markdown: string
  documentPath: string
  rawDestinations: Array<string | null | undefined>
  occurrenceIndex: number
}): ReferenceSelection {
  const candidates = candidatesFor(input.rawDestinations)
  if (candidates.length === 0) return { reference: null, reason: 'NO_REFERENCE' }

  const references = parseMarkdownImageReferences(input.markdown, input.documentPath)
  const documentDir = path.dirname(input.documentPath)
  const matched = references.filter(reference => candidates.some(candidate => {
    if (reference.rawDestination === candidate) return true
    const resolved = resolveImageDestination(candidate, documentDir)
    if (resolved.remoteUrl && reference.resolved.remoteUrl === resolved.remoteUrl) return true
    if (resolved.fsPath && reference.resolved.fsPath
      && normalizeLocal(resolved.fsPath) === normalizeLocal(reference.resolved.fsPath)) return true
    return false
  }))
  if (matched.length === 0) return { reference: null, reason: 'NO_REFERENCE' }

  const index = input.occurrenceIndex
  if (!Number.isInteger(index) || !matched[index]) return { reference: null, reason: 'NO_REFERENCE' }
  return { reference: matched[index] }
}

/** An ordinary link can share a definition even when only one image uses it. */
export function referenceTitle(markdown: string, ref: MarkdownImageReference): string | null {
  const tail = markdown.slice(ref.destinationEnd).split(/[\r\n]/, 1)[0]
  const title = (markdown[ref.destinationStart - 1] === '<' ? tail.slice(1) : tail).trim()
  if (!title) return ''
  return /^(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^()\r\n]*\))$/.test(title) ? title : null
}

/** Keep the original escaped label and leave the shared definition untouched. */
export function detachedImageToken(markdown: string, ref: MarkdownImageReference, destination: string): string | null {
  if (ref.syntax !== 'markdown-reference' || /[\r\n]/.test(destination) ||
      markdown.slice(ref.destinationStart, ref.destinationEnd) !== ref.rawDestination) return null
  const token = markdown.slice(ref.tokenStart, ref.tokenEnd)
  const match = /^(!\[((?:\\.|[^\[\]\\\r\n])*)\])(?:\[(?:\\.|[^\]\\\r\n])*\])?$/.exec(token)
  const title = referenceTitle(markdown, ref)
  if (!match || match[2].replace(/\\([[\]\\])/g, '$1') !== ref.altText || title == null) return null
  return match[1] + '(' + destination + (title ? ' ' + title : '') + ')'
}

/** 只替换目标图片；返回 null 表示范围不可用。 */
export function rewriteReferenceDestination(
  markdown: string,
  reference: MarkdownImageReference,
  newDestination: string,
): string | null {
  const start = reference.destinationStart
  const end = reference.destinationEnd
  if (start < 0 || end <= start || end > markdown.length) return null
  if (markdown.slice(start, end) !== reference.rawDestination || /[\r\n]/.test(newDestination)) return null
  if (newDestination === reference.rawDestination) return markdown
  const destination = reference.syntax === 'html-img'
    ? newDestination
    : buildImageDestination(newDestination)
  if (reference.syntax === 'markdown-reference') {
    const token = detachedImageToken(markdown, reference, destination)
    return token == null ? null : markdown.slice(0,reference.tokenStart) + token + markdown.slice(reference.tokenEnd)
  }
  return markdown.slice(0, start) + destination + markdown.slice(end)
}

/**
 * 引用改写的真实结果。
 *
 * `ALREADY_LINKED` 表示当前 Markdown 已经指向目标地址：此时 **不得** 重写正文
 * （否则会制造无意义的撤销步骤，并可能扰动 alt / 图名 / 图号）。
 */
export type ReferenceRewriteOutcome =
  | { kind: 'REWRITTEN'; markdown: string }
  | { kind: 'ALREADY_LINKED'; markdown: string }

/** 应用一次引用改写，并区分「已正确」与「真的改写」。 */
export function applyReferenceDestination(
  markdown: string,
  reference: MarkdownImageReference,
  newDestination: string,
): ReferenceRewriteOutcome | null {
  const next = rewriteReferenceDestination(markdown, reference, newDestination)
  if (next == null) return null
  return next === markdown
    ? { kind: 'ALREADY_LINKED', markdown }
    : { kind: 'REWRITTEN', markdown: next }
}

/** Encode a raw filesystem path exactly once, including Markdown and HTML delimiters
 * left untouched by encodeURIComponent. Preserve the Windows volume separator. */
export function encodeImageFilePath(raw: string): string {
  return raw.replace(/\\/g, '/').split('/').map((part, i) =>
    i === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part)
      .replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29')).join('/')
}

/** Prefer a relative URL; another volume requires a file URL. */
export function relativeMarkdownImagePath(documentPath: string, filePath: string): string {
  const paths = /^(?:[a-z]:[\\/]|\\\\)/i.test(documentPath) ? path.win32 : path
  const relative = paths.relative(paths.dirname(documentPath), filePath).replace(/\\/g, '/')
  if (paths.isAbsolute(relative)) {
    const absolute = paths.normalize(filePath).replace(/\\/g, '/')
    const encoded = encodeImageFilePath(absolute)
    return (absolute.startsWith('//') ? 'file:' : 'file:///') + encoded
  }
  return encodeImageFilePath(relative || paths.basename(filePath))
}
