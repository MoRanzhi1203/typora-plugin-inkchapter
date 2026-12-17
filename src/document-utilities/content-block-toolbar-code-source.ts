/**
 * 内容块工具栏 — 围栏代码源文本解析（纯函数，只读）。
 *
 * 仅在 CodeMirror 实例不可用时作为回退：按围栏在文档中的顺序（与
 * `pre.md-fences` 的 DOM 顺序一致）取出**源文本**。
 *
 * 语义与 Typora CodeMirror 的 `getValue()` 对齐：
 * - 不含围栏标记（``` / ~~~）与语言信息串；
 * - 行间用 `\n`，**不含**闭合围栏前的最后一个换行；
 * - 保留前导空格、制表符、内部空行、Unicode 与行尾空白。
 * 绝不使用渲染后 DOM 的 `innerText`（含行号/CodeMirror 脚手架）。
 */

import { quotePrefixLength, sourceBlocks } from '../infrastructure/markdown-source-blocks'
import { buildLineSpans } from './document-markdown-literal-exclusion-v1'

export interface FencedCodeBlock {
  nested: boolean
  /** 语言信息串（已 trim，可含 mermaid 等附加参数）。 */
  info: string
  /** 源文本（与 CodeMirror doc 值同构）。 */
  text: string
  /** 起始围栏所在行（0 基）。 */
  lineStart: number
  /** 结束围栏所在行（未闭合时为最后一行）。 */
  lineEnd: number
  /** 是否找到闭合围栏。 */
  closed: boolean
  /**
   * B1 §B1-04 — raw source text of the SAME content lines with their original
   * line endings preserved (`\r` retained on CRLF lines). `text` stays the
   * CodeMirror-convention LF value; this field is used ONLY by CB007 to decide
   * whether a block mixes CRLF and LF.
   */
  rawText?: string
}

export interface FenceSourceLookup {
  found: boolean
  /** 围栏源文本；found=false 时为 null。 */
  text: string | null
  block: FencedCodeBlock | null
}

/** Use the same protected ranges and closing rules as the source transaction.
 * Quoted/list fences occupy an ordinal even when they are not writable. */
export function parseFencedCodeBlocks(markdown: string): FencedCodeBlock[] {
  const lines = buildLineSpans(markdown)
  const blocks: FencedCodeBlock[] = []
  for (const block of sourceBlocks(lines.map(line => line.text)).values()) {
    if (!block.fence) continue
    const { info, quoteDepth, listWidth, indent } = block.fence
    const content: string[] = []
    const raw: string[] = []
    const end = block.closed ? block.end : block.end + 1
    for (let i = block.start + 1; i < end; i++) {
      const line = lines[i]
      if (line.start === markdown.length) break
      const prefixLength = quotePrefixLength(line.text, quoteDepth) + listWidth
      let start = prefixLength
      while (start < prefixLength + indent && line.text[start] === ' ') start++
      const body = line.text.slice(start)
      content.push(body)
      raw.push(body, markdown.slice(line.contentEnd, line.end))
    }
    blocks.push({
      info, text: content.join('\n'), rawText: raw.join(''),
      lineStart: block.start, lineEnd: block.end, closed: block.closed, nested: block.nested,
    })
  }
  return blocks
}

/** 按 DOM 顺序取出第 `ordinal` 个围栏的源文本。 */
export function lookupFenceSource(markdown: string, ordinal: number, renderedCount?: number): FenceSourceLookup {
  if (!Number.isInteger(ordinal) || ordinal < 0) return { found: false, text: null, block: null }
  const blocks = parseFencedCodeBlocks(markdown)
  if (renderedCount != null && blocks.length !== renderedCount) return { found: false, text: null, block: null }
  const block = blocks[ordinal] ?? null
  if (!block) return { found: false, text: null, block: null }
  return { found: true, text: block.text, block }
}

/**
 * 从活动代码块元素读取 CodeMirror 的真实源文本（只读）。
 *
 * 为什么优先于 Markdown 解析：语言栏位于 PRE 内部后，部分环境的 Markdown
 * 序列化会把 PRE 的渲染文本（行号占位、语言栏文字）当作代码内容并压成一行。
 * CodeMirror 的 `getValue()` 是文档模型权威，且与复制功能使用同一来源。
 */
export function readFenceSourceFromElement(element: HTMLElement | null | undefined): string | null {
  try {
    const wrapper = element?.querySelector('.CodeMirror') as
      (HTMLElement & { CodeMirror?: { getValue?: () => string } }) | null
    const value = wrapper?.CodeMirror?.getValue?.()
    return typeof value === 'string' ? value : null
  } catch {
    return null
  }
}

/** 目标围栏在编辑器根内的序号（与 Markdown 围栏顺序一致）。 */
export function codeFenceOrdinal(element: HTMLElement, editorRoot: HTMLElement): number {
  try {
    return Array.from(editorRoot.querySelectorAll<HTMLElement>('pre.md-fences')).indexOf(element)
  } catch {
    return -1
  }
}

/**
 * 代码源文本的内容签名（FNV-1a 32 位，十六进制）。
 *
 * 诊断在某一行号上成立，只对生成它的那份源文本有效；显示层用同一签名验证
 * “当前 CM 内容 == 诊断内容”，防止旧异步结果盖在新内容上。
 */
export function codeContentSignature(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `${text.length.toString(16)}-${hash.toString(16).padStart(8, '0')}`
}
