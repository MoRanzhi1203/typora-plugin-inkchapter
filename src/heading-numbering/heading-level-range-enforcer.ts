/**
 * Heading Level Range Enforcer — unified enforcement engine.
 *
 * Responsibilities:
 * - canCreateHeading(): permission-check gate for all heading-creation entry points
 * - preserveBlockedAtxHeadingAsText(): escape hashes so they render as plain text
 * - Post-hoc correction: revert out-of-range headings created by Typora's native
 *   shortcuts (which cannot be intercepted), by watching DOM mutations
 * - Paste interception: after paste, detect & convert out-of-range ATX lines
 * - Demotion interception: block heading demotion past the max level
 * - Notices: user-friendly prompts for blocked operations
 *
 * Design principle:
 *   Typora's native heading shortcuts (Ctrl+1..6) are NOT interceptable
 *   via the community framework API.  We therefore use a post-hoc strategy:
 *   detect the DOM change, validate the heading level, and revert if
 *   out-of-range.  This is the only reliable approach given API constraints.
 */

import type { HeadingLevel, MaxHeadingLevel } from './heading-types'
import * as logger from '../core/logger'
import { editSourceLines } from '../infrastructure/document-source-transaction'
import type { DocumentBinding } from '../infrastructure/document-binding'

// ── Public API ────────────────────────────────────────────────────────

/**
 * Check whether a heading of `requestedLevel` can be created given the
 * current effective `maxLevel`.
 *
 * This is the single gate used by all entry points.
 */
export function canCreateHeading(
  requestedLevel: HeadingLevel,
  effectiveMaxLevel: MaxHeadingLevel,
): boolean {
  return requestedLevel <= effectiveMaxLevel
}

/**
 * Preserve a blocked ATX heading line as plain text by escaping the leading
 * hash characters.
 *
 * Input:   `##### H5标题`
 * Output:  `\#\#\#\#\# H5标题`
 *
 * The escaped line renders as plain text (not a heading).
 *
 * Requirements:
 * - Hash count preserved exactly
 * - Spaces preserved
 * - Heading text preserved (including inline code, links, etc.)
 * - No auto-numbering written
 * - No double-escaping (already-escaped hashes left alone)
 * - Code-block lines and non-line-start hashes unaffected
 */
export function preserveBlockedAtxHeadingAsText(
  rawLine: string,
  requestedLevel: number,
): string {
  // Already escaped? Leave alone
  if (/^\\#/.test(rawLine)) return rawLine

  const hashLen = rawLine.match(/^(#{1,6})(\s|$)/)
  if (!hashLen || hashLen[0].length - (hashLen[2]?.length ?? 0) < 1) return rawLine

  const hashes = hashLen[1]
  const rest = rawLine.slice(hashes.length)

  // Only escape if the hash count matches the blocked level
  if (hashes.length !== requestedLevel) return rawLine

  // Escape: one backslash before each hash (`\#\#\#\#\#`).
  // PA-ESCAPE-01 — the old code prefixed an extra `\`, producing `\\#\#\#...`,
  // which renders as a literal `\` plus the hashes → visible corruption.
  return hashes.replace(/#/g, '\\#') + rest
}

/**
 * Convert a pasted line that would be an out-of-range ATX heading into
 * safe plain text (same as preserveBlockedAtxHeadingAsText but validates level).
 */
export function preserveBlockedPastedLine(
  line: string,
  maxLevel: number,
): string | null {
  const match = line.match(/^(#{1,6})\s+(.+)/)
  if (!match) return null

  const level = match[1].length
  if (level <= maxLevel) return null

  return preserveBlockedAtxHeadingAsText(line, level)
}

/**
 * Parse a heading line to get its level.  Returns 0 if not a heading.
 */
export function parseHeadingLevel(line: string): number {
  const match = line.match(/^(#{1,6})(\s|$)/)
  if (!match) return 0
  return match[1].length
}

// ── Phase 2: Post-hoc enforcer for the HeadingNumberingService ───────

/**
 * PA-FENCE-01 — mark every line that must never be rewritten as a heading.
 *
 * Only backtick fences were recognized before, so `##### x` inside a `~~~`
 * fence (valid CommonMark and rendered as code by Typora) was escaped to plain
 * text, silently mangling the user's Markdown. This mask also protects
 * indented code blocks, block-scalar YAML front matter and unclosed fences
 * (everything after them stays protected).
 */
export function computeProtectedLineMask(lines: readonly string[]): boolean[] {
  const mask: boolean[] = new Array(lines.length).fill(false)
  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0
  // HTML block / display-math state: `#`-looking lines inside them are not
  // Markdown ATX headings and must never be escaped.
  let htmlTerminator: string | null = null
  let htmlBlankTerminated = false
  let mathOpen = false

  // YAML front matter: only when it starts on line 1 and is closed.
  if (lines.length > 1 && /^---\s*$/.test(lines[0])) {
    for (let i = 1; i < lines.length; i++) {
      if (/^(---|\.\.\.)\s*$/.test(lines[i])) {
        for (let j = 0; j <= i; j++) mask[j] = true
        break
      }
    }
  }

  for (let i = 0; i < lines.length; i++) {
    if (mask[i]) continue
    const line = lines[i]

    // Continue an open HTML block (comment / CDATA / declaration / tag block).
    if (htmlTerminator !== null) {
      mask[i] = true
      if (htmlBlankTerminated) {
        if (line.trim() === '') {
          htmlTerminator = null
          htmlBlankTerminated = false
        }
      } else if (line.includes(htmlTerminator)) {
        htmlTerminator = null
      }
      continue
    }
    // Continue an open $$ display-math block.
    if (mathOpen) {
      mask[i] = true
      if (line.includes('$$')) mathOpen = false
      continue
    }

    if (fenceChar !== null) {
      mask[i] = true
      const close = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)
      if (close != null && close[1][0] === fenceChar && close[1].length >= fenceLen) {
        fenceChar = null
        fenceLen = 0
      }
      continue
    }

    const open = line.match(/^ {0,3}(`{3,}|~{3,})/)
    if (open != null) {
      fenceChar = open[1][0] as '`' | '~'
      fenceLen = open[1].length
      mask[i] = true
      continue
    }

    const html = detectHtmlBlockStart(line)
    if (html != null) {
      mask[i] = true
      if (!html.inlineClosed) {
        htmlTerminator = html.terminator
        htmlBlankTerminated = html.terminator === 'blank'
      }
      continue
    }

    const math = /^ {0,3}\$\$(.*)$/.exec(line)
    if (math != null) {
      mask[i] = true
      if (!math[1].includes('$$')) mathOpen = true
      continue
    }

    // Indented code block (4+ spaces / tab) — never an ATX heading.
    if (/^( {4,}|\t)/.test(line)) mask[i] = true
  }

  return mask
}

/**
 * CommonMark HTML block opener detection (0-3 space indent). The returned
 * terminator closes the block; `blank` means "until the next blank line".
 */
function detectHtmlBlockStart(line: string): { terminator: string; inlineClosed: boolean } | null {
  const trimmed = line.replace(/^ {0,3}/, '')
  if (trimmed.startsWith('<!--')) {
    return { terminator: '-->', inlineClosed: trimmed.indexOf('-->', 4) >= 0 }
  }
  if (trimmed.startsWith('<?')) {
    return { terminator: '?>', inlineClosed: trimmed.indexOf('?>', 2) >= 0 }
  }
  if (trimmed.startsWith('<![CDATA[')) {
    return { terminator: ']]>', inlineClosed: trimmed.indexOf(']]>', 9) >= 0 }
  }
  if (trimmed.startsWith('<!')) {
    return { terminator: '>', inlineClosed: trimmed.indexOf('>', 2) >= 0 }
  }
  const rawTag = /^<\/?(script|pre|style|textarea)\b/i.exec(trimmed)
  if (rawTag != null) {
    const close = `</${rawTag[1].toLowerCase()}>`
    return { terminator: close, inlineClosed: trimmed.toLowerCase().indexOf(close, 1) >= 0 }
  }
  if (/^<\/?[A-Za-z][A-Za-z0-9-]*(?:\s|\/?>|$)/.test(trimmed)) {
    return { terminator: 'blank', inlineClosed: false }
  }
  return null
}

export interface EnforcerCallbacks {
  /** Get current effective max level. */
  getEffectiveMaxLevel: () => HeadingLevel
  /** Stable document/workspace generation token used to cancel delayed cross-document writes. */
  getDocumentEpoch?: () => string | number
  getDocumentBinding?: () => DocumentBinding
  getSourceRevision?: () => number
  /** Get raw markdown content. */
  getMarkdown: () => string
  /** Replace editor content with undo support. */
  reloadContent: (markdown: string) => void
  /** Show notice to user. */
  showNotice: (message: string) => void
}

export class HeadingLevelRangeEnforcer {
  private callbacks: EnforcerCallbacks
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  /** Set of heading levels that have already shown a notice this session. */
  private noticedLevelsThisSession: Set<number> = new Set()

  constructor(callbacks: EnforcerCallbacks) {
    this.callbacks = callbacks
  }

  dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
  }

  // ── Unified check ────────────────────────────────────────────────

  canCreateHeading(level: HeadingLevel): boolean {
    return canCreateHeading(level, this.callbacks.getEffectiveMaxLevel() as MaxHeadingLevel)
  }

  getBlockedNotice(level: HeadingLevel): string {
    const max = this.callbacks.getEffectiveMaxLevel()
    return `当前文档有效标题范围为 H1 – H${max}，不能创建 H${level}。`
  }

  // ── Post-hoc DOM correction ──────────────────────────────────────

  /** The observer needs the pre-edit mirror even if a limit is enabled after binding. */
  captureSource(observing = false): string | null {
    try {
      if (!observing && this.callbacks.getEffectiveMaxLevel() >= 6) return null
      return this.callbacks.getMarkdown() ?? null
    } catch { return null }
  }

  enforceAfterMutation(before: string | null, added: readonly HTMLElement[]): void {
    if (!added.length) return
    this.scheduleCorrection(before, added)
  }

  enforceAfterPaste(before: string | null): void {
    this.scheduleCorrection(before, null)
  }

  private scheduleCorrection(before: string | null, added: readonly HTMLElement[] | null): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = null
    if (before == null) return
    const stillCurrent = this.captureTarget()
    const after = this.captureSource()
    if (after == null || after === before || !stillCurrent()) return
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (!stillCurrent() || this.captureSource() !== after) return
      const max = this.callbacks.getEffectiveMaxLevel()
      const corrected = this.correctBlockedHeadings(before, after, max, added)
      if (!corrected) return
      this.callbacks.showNotice(`${added ? '新建标题中' : '粘贴内容中'}有 ${corrected} 个标题超出 H1–H${max}，已作为普通文本保留。`)
    }, added ? 80 : 100)
  }

  /** Capture the document before the host processes a paste, and its revision
   * only afterwards: the paste itself is expected to change the revision. */
  captureTarget(includeRevision = true): () => boolean {
    const { getDocumentBinding, getDocumentEpoch, getSourceRevision } = this.callbacks
    try {
      const binding = getDocumentBinding?.()
      const epoch = getDocumentEpoch?.()
      const revision = includeRevision ? getSourceRevision?.() : undefined
      if ((getDocumentBinding && (!binding?.editorPath || binding.mismatch)) ||
          (getDocumentEpoch && epoch == null) ||
          (includeRevision && getSourceRevision && revision == null)) return () => false
      const editorPath = binding?.editorPath
      return () => {
        try {
          const current = getDocumentBinding?.()
          return !current?.mismatch && current?.editorPath === editorPath && getDocumentEpoch?.() === epoch
            && (!includeRevision || getSourceRevision?.() === revision)
        } catch { return false }
      }
    } catch { return () => false }
  }

  private correctBlockedHeadings(before: string, md: string, maxLevel: HeadingLevel,
    added: readonly HTMLElement[] | null): number {
    const previous = before.split(/\r\n|\r|\n/)
    const lines = md.split(/\r\n|\r|\n/)
    let start = 0, end = lines.length, oldEnd = previous.length
    while (start < end && lines[start] === previous[start]) start++
    while (start < end && start < oldEnd && lines[end - 1] === previous[oldEnd - 1]) { end--; oldEnd-- }
    if (start === end) return 0
    const protectedMask = computeProtectedLineMask(lines)
    // A repeated line can be either the old or the new occurrence. Without
    // unique ownership it is safer to leave both untouched.
    const existing = new Set(previous.filter(line => parseHeadingLevel(line) > maxLevel))
    const edits = new Map<number, string>()
    for (let i = start; i < end; i++) {
      const line = lines[i]
      if (protectedMask[i] || existing.has(line)) continue
      const next = preserveBlockedPastedLine(line, maxLevel)
      if (next == null || next === line) continue
      const level = parseHeadingLevel(line)
      // Inserting text into an old title does not create a new heading.
      if (i === start && start < oldEnd && parseHeadingLevel(previous[start]) === level) continue
      if (added && !added.some(el => el.isConnected && el.parentElement?.id === 'write' &&
          el.tagName === 'H' + level && el.textContent?.trim() === line.slice(level).trim())) continue
      edits.set(i, next)
    }
    if (!edits.size) return 0
    try {
      this.callbacks.reloadContent(editSourceLines(md, edits))
      return edits.size
    } catch {
      logger.warn('[enforcer] 标题纠正未获写入确认，已停止')
      return 0
    }
  }

  // ── Demotion interception ─────────────────────────────────────────

  /**
   * Check if a heading demotion (levelUp) would exceed the max level.
   * Call BEFORE allowing the demotion.
   *
   * @param currentLevel - Current heading level
   * @returns { allowed: boolean, blockedLevel?: number }
   */
  checkDemotion(currentLevel: number): { allowed: boolean; blockedLevel?: number } {
    const maxLevel = this.callbacks.getEffectiveMaxLevel()
    const targetLevel = currentLevel + 1

    if (targetLevel > 6) return { allowed: true, blockedLevel: undefined } // already max
    if (targetLevel <= maxLevel) return { allowed: true, blockedLevel: undefined }

    return { allowed: false, blockedLevel: targetLevel }
  }

  /**
   * Show demotion-blocked notice (throttled: once per level per session).
   */
  showDemotionBlockedNotice(blockedLevel: number): void {
    const max = this.callbacks.getEffectiveMaxLevel()
    const key = blockedLevel + 10 // offset to avoid collision with create-notices

    if (!this.noticedLevelsThisSession.has(key)) {
      this.noticedLevelsThisSession.add(key)
      this.callbacks.showNotice(
        `当前文档有效标题范围为 H1 – H${max}，H${blockedLevel - 1} 不能降为 H${blockedLevel}。`,
      )
    }
  }

  /** Reset session notices (e.g. when range changes). */
  resetNotices(): void {
    this.noticedLevelsThisSession.clear()
  }
}
