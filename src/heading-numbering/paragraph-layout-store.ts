/**
 * Paragraph Layout Sidecar Store
 *
 * Persistent Source of Truth for paragraph indent overrides.
 * Replaces the deprecated <!-- inkchapter:paragraph-indent=2 --> HTML comment
 * marker approach (R34: HTML COMMENT PERSISTENCE = NOT VIABLE).
 *
 * Sidecar files are stored in: <vault>/.typora/inkchapter/paragraph-layout/
 * One file per document, keyed by normalized relative path.
 */

import { sourceBlocks } from '../infrastructure/markdown-source-blocks'
import { createHash, randomBytes } from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import { emitRuntimeAudit } from '../core/forensic-log-sink'

// ── Schema ─────────────────────────────────────────────────────────────

export type ParagraphIndentMode = 'force-indent' | 'force-flush' | 'auto'

export interface ParagraphAnchor {
  /** Last known 0-based ordinal among content paragraphs. */
  lastKnownOrdinal: number
  /** SHA256-like hash of normalized paragraph text (empty for new/empty targets). */
  textHash?: string
  /** Occurrence index when multiple paragraphs have the same textHash. */
  occurrence?: number
  /** Hash of previous content paragraph text (for disambiguation). */
  beforeHash?: string
  /** Hash of next content paragraph text (for disambiguation). */
  afterHash?: string
}

export interface ParagraphIndentOverrideRecord {
  id: string
  mode: ParagraphIndentMode
  anchor: ParagraphAnchor
  /** Whether this anchor is temporary (empty target) and needs promotion. */
  temporary?: boolean
}

export interface ParagraphLayoutDocument {
  documentKey?: string
  schemaVersion: number
  documentPath: string
  updatedAt: number
  paragraphOverrides: ParagraphIndentOverrideRecord[]
}

const CURRENT_SCHEMA_VERSION = 1

/**
 * Paragraph Indent V2 — ONE semantic owner per paragraph.
 *
 * A record's anchor is its persisted business identity. Two records with an
 * identical anchor describe the SAME paragraph, so only one may survive a load
 * (otherwise a restarted session keeps appending a new `temporary` record for a
 * paragraph whose provisional record could never be re-bound, growing the
 * sidecar forever and violating `DUPLICATE_OVERRIDE_RECORDS = 0`).
 *
 * Dedupe happens at LOAD time only, where no live canonical binding exists yet,
 * so it can never detach a record that the running editor still owns. A stable
 * record wins over a `temporary` one; otherwise the newest (last) wins.
 *
 * Pure: no I/O, no mutation of the input array.
 */
export function dedupeParagraphOverrides(
  records: ParagraphIndentOverrideRecord[],
  prefer: 'stable' | 'newest' = 'stable',
): ParagraphIndentOverrideRecord[] {
  const byAnchor = new Map<string, ParagraphIndentOverrideRecord>()
  for (const record of records) {
    const anchor = record.anchor
    const key = [
      anchor.lastKnownOrdinal,
      anchor.textHash ?? '',
      anchor.occurrence ?? '',
      anchor.beforeHash ?? '',
      anchor.afterHash ?? '',
    ].join('|')
    const previous = byAnchor.get(key)
    if (!previous) {
      byAnchor.set(key, record)
      continue
    }
    if (prefer === 'newest') {
      // SAVE path: the newest record is the one the running editor just wrote
      // (CREATE_NEW appends), so it is also the live owner. Dropping it would
      // detach the live semantic from the sidecar.
      byAnchor.set(key, record)
      continue
    }
    if (previous.temporary === true && record.temporary !== true) {
      byAnchor.set(key, record)
    } else if (previous.temporary !== true && record.temporary === true) {
      continue
    } else {
      byAnchor.set(key, record) // same kind → newest wins
    }
  }
  return Array.from(byAnchor.values())
}

// ── Helpers ────────────────────────────────────────────────────────────

/** Simple text hash for paragraph identity. */
export function hashText(text: string): string {
  let h = 0
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) - h) + text.charCodeAt(i)
    h |= 0
  }
  return 'h' + (h >>> 0).toString(36)
}

/** Normalize paragraph text for comparison. */
function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

// ── Vault path resolution ──────────────────────────────────────────────

function resolveVaultRoot(): string | null {
  // Try to derive from the active document path
  // This is set by the service during initialization
  const root = (globalThis as unknown as Record<string, unknown>).__inkchapter_vault_root__
  return typeof root === 'string' ? root : null
}

let vaultRootOverride: string | null = null
/** Set vault root for testing. Overrides all other sources. */
export function setVaultRootForTesting(root: string): void {
  vaultRootOverride = root
}

let productionVaultRoot: string | null = null
/** Inject vault root for production use. Called by HeadingNumberingService on init. */
export function injectProductionVaultRoot(root: string): void {
  productionVaultRoot = root
  // Also set globalThis for other modules (trace, forensic)
  ;(globalThis as unknown as Record<string, unknown>).__inkchapter_vault_root__ = root
}

function getVaultRoot(): string | null {
  if (vaultRootOverride) return vaultRootOverride
  if (productionVaultRoot) return productionVaultRoot
  return resolveVaultRoot()
}

function getSidecarDir(): string | null {
  const vault = getVaultRoot()
  return vault ? path.join(vault, '.typora', 'inkchapter', 'paragraph-layout') : null
}

// Separate full-key records from legacy names, which flattened slashes to underscores.
function layoutPath(dir: string, key: string): string {
  if (/^[a-z0-9-]{1,80}$/.test(key) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(key)) {
    return path.join(dir, key + '.json')
  }
  return path.join(dir, 'by-key', createHash('sha256').update(key).digest('hex') + '.json')
}

function legacyLayoutPath(dir: string, key: string): string {
  return path.join(dir, key.replace(/[/\\:*?"<>|]/g, '_') + '.json')
}

function matchesDocument(key: string, documentPath: string): boolean {
  const vault = getVaultRoot()
  if (!vault || typeof documentPath !== 'string' || !documentPath.trim() || documentPath === 'unknown') return false
  const saved = path.resolve(vault, documentPath)
  return saved === path.resolve(vault, key) || (!path.extname(key) && saved === path.resolve(vault, key + '.md'))
}

function ownsLayout(data: ParagraphLayoutDocument, key: string, dir: string, file: string): boolean {
  if (data.schemaVersion !== CURRENT_SCHEMA_VERSION || !Array.isArray(data.paragraphOverrides)) return false
  if (data.documentKey != null) return data.documentKey === key && file === layoutPath(dir, key)
  return file === legacyLayoutPath(dir, key) && matchesDocument(key, data.documentPath)
}

function regularFile(file: string): boolean {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return false
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unexpected paragraph layout file')
  return true
}

function verifyLayoutDirectory(dir: string): void {
  const vault = getVaultRoot()
  if (!vault) throw new Error('Missing layout vault')
  for (let current = path.resolve(dir); current !== path.resolve(vault); current = path.dirname(current)) {
    if (path.dirname(current) === current) throw new Error('Invalid layout directory')
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw new Error('Unexpected layout directory')
  }
}

// ── Load / Save ────────────────────────────────────────────────────────

export function loadParagraphLayout(documentKey: string): ParagraphLayoutDocument | null {
  try {
    const dir = getSidecarDir()
    if (!dir || !documentKey.trim()) return null
    const vault = getVaultRoot()
    const primary = layoutPath(dir, documentKey)
    verifyLayoutDirectory(path.dirname(primary))
    const filePath = regularFile(primary) ? primary : legacyLayoutPath(dir, documentKey)
    if (!regularFile(filePath)) {
      emitRuntimeAudit('SIDECAR-ACTUAL-LOAD', {
        documentKey,
        vaultRoot: vault ?? 'unknown',
        storageRoot: dir,
        absolutePath: filePath,
        exists: false,
        recordCount: 0,
        source: 'physical',
        backend: 'filesystem',
      })
      return null
    }
    const raw = fs.readFileSync(filePath, 'utf8')
    const data = JSON.parse(raw) as ParagraphLayoutDocument
    if (!ownsLayout(data, documentKey, dir, filePath)) {
      emitRuntimeAudit('SIDECAR-ACTUAL-LOAD', {
        documentKey,
        vaultRoot: vault ?? 'unknown',
        absolutePath: filePath,
        exists: true,
        recordCount: 0,
        source: 'physical',
        backend: 'filesystem (invalid schema)',
      })
      return null
    }
    emitRuntimeAudit('SIDECAR-ACTUAL-LOAD', {
      documentKey,
      vaultRoot: vault ?? 'unknown',
      storageRoot: dir,
      absolutePath: filePath,
      exists: true,
      recordCount: data.paragraphOverrides.length,
      source: 'physical',
      backend: 'filesystem',
    })
    const deduped = dedupeParagraphOverrides(data.paragraphOverrides)
    if (deduped.length !== data.paragraphOverrides.length) {
      emitRuntimeAudit('SIDECAR-DUPLICATE-OVERRIDE-COLLAPSED', {
        documentKey,
        absolutePath: filePath,
        recordCountBefore: data.paragraphOverrides.length,
        recordCountAfter: deduped.length,
        droppedCount: data.paragraphOverrides.length - deduped.length,
      })
      data.paragraphOverrides = deduped
    }
    return data
  } catch (e) {
    emitRuntimeAudit('SIDECAR-ACTUAL-LOAD', {
      documentKey,
      error: String(e),
    })
    return null
  }
}

// Bind queued edits to the physical record observed before debounce, including legacy layouts.
export function paragraphLayoutRevision(key: string): string | null {
  try {
    const dir = getSidecarDir()
    if (!dir || !key.trim()) return null
    const primary = layoutPath(dir, key)
    verifyLayoutDirectory(path.dirname(primary))
    const file = regularFile(primary) ? primary : legacyLayoutPath(dir, key)
    return regularFile(file)
      ? file + ':' + createHash('sha256').update(new Uint8Array(fs.readFileSync(file))).digest('hex')
      : primary + ':absent'
  } catch {
    return null
  }
}

export function saveParagraphLayout(
  documentKey: string,
  documentPath: string,
  overrides: ParagraphIndentOverrideRecord[],
  expectedRevision?: string | null,
  commitMigration?: () => 'verified' | 'unchanged' | 'uncertain',
): boolean {
  const dir = getSidecarDir()
  if (!dir || !documentKey.trim() || !matchesDocument(documentKey, documentPath)) return false
  const filePath = layoutPath(dir, documentKey)
  const folder = path.dirname(filePath)
  let ownedTemp: string | undefined
  try {
    const unchanged = () => expectedRevision === undefined || (expectedRevision !== null && paragraphLayoutRevision(documentKey) === expectedRevision)
    if (!unchanged()) return false
    verifyLayoutDirectory(folder)
    fs.mkdirSync(folder, { recursive: true })
    const before = regularFile(filePath) ? fs.readFileSync(filePath, 'utf8') : null
    if (before != null && !ownsLayout(JSON.parse(before), documentKey, dir, filePath)) return false
    const doc: ParagraphLayoutDocument = {
      schemaVersion: CURRENT_SCHEMA_VERSION, documentKey, documentPath, updatedAt: Date.now(),
      paragraphOverrides: dedupeParagraphOverrides(overrides, 'newest'),
    }
    const serialized = JSON.stringify(doc, null, 2)
    const pending = filePath + '.' + randomBytes(12).toString('hex') + '.tmp'
    const fd = fs.openSync(pending, 'wx')
    ownedTemp = pending
    try {
      fs.writeFileSync(fd, serialized, 'utf8')
    } finally {
      fs.closeSync(fd)
    }
    if ((regularFile(filePath) ? fs.readFileSync(filePath, 'utf8') : null) !== before) return false
    if (!unchanged()) return false
    fs.renameSync(pending, filePath)
    ownedTemp = undefined
    if (commitMigration) {
      const stillOurs = () => {
        verifyLayoutDirectory(folder)
        return regularFile(filePath) && fs.readFileSync(filePath, 'utf8') === serialized
      }
      if (!stillOurs()) return false
      const result = commitMigration()
      if (result !== 'verified') {
        // Roll back only our own publication and only if the buffer was not changed.
        if (result === 'unchanged' && stillOurs()) {
          if (before === null) fs.unlinkSync(filePath)
          else {
            const rollback = fs.openSync(pending, 'wx')
            ownedTemp = pending
            try { fs.writeFileSync(rollback, before, 'utf8') } finally { fs.closeSync(rollback) }
            if (!stillOurs()) return false
            fs.renameSync(pending, filePath)
            ownedTemp = undefined
          }
        }
        emitRuntimeAudit('SIDECAR-MIGRATION-UNVERIFIED', { documentKey, result }, 'warn')
        return false
      }
    }
    emitRuntimeAudit('SIDECAR-ACTUAL-WRITE', { documentKey, absolutePath: filePath, recordCount: doc.paragraphOverrides.length })
    return true
  } catch {
    emitRuntimeAudit('SIDECAR-ACTUAL-WRITE', { documentKey, source: 'blocked' }, 'warn')
    return false
  } finally {
    if (ownedTemp) {
      try { fs.unlinkSync(ownedTemp) } catch { /* Only clean up our own staging file. */ }
    }
  }
}

// ── Anchor Creation ────────────────────────────────────────────────────

/** Collect all content paragraphs from editor root (excl. headings, code, etc.). */
export function collectContentParagraphs(editorRoot: HTMLElement): HTMLElement[] {
  const result: HTMLElement[] = []
  const all = editorRoot.querySelectorAll<HTMLElement>('p')
  for (let i = 0; i < all.length; i++) {
    const p = all[i]
    // Exclude paragraphs inside excluded contexts
    if (p.closest('pre, code, .md-codeblock, li, blockquote, table, .md-math-block, mjx-container')) continue
    result.push(p)
  }
  return result
}

/**
 * Create a stable paragraph anchor from the paragraph's context
 * within a list of all content paragraphs.
 */
export function createParagraphAnchor(
  paragraphIndex: number,
  allParagraphs: HTMLElement[],
): ParagraphAnchor {
  const p = allParagraphs[paragraphIndex]
  const text = p?.textContent ?? ''
  const normalized = normalizeText(text)
  const textHash = normalized ? hashText(normalized) : undefined

  // Count occurrence of this textHash among all paragraphs
  let occurrence = 1
  if (textHash) {
    for (let i = 0; i < paragraphIndex; i++) {
      const prevText = normalizeText(allParagraphs[i]?.textContent ?? '')
      if (hashText(prevText) === textHash) occurrence++
    }
  }

  // Neighbor hashes
  const beforePara = paragraphIndex > 0 ? allParagraphs[paragraphIndex - 1] : null
  const afterPara = paragraphIndex < allParagraphs.length - 1 ? allParagraphs[paragraphIndex + 1] : null
  const beforeText = beforePara ? normalizeText(beforePara.textContent ?? '') : ''
  const afterText = afterPara ? normalizeText(afterPara.textContent ?? '') : ''

  return {
    lastKnownOrdinal: paragraphIndex,
    textHash,
    occurrence: textHash ? occurrence : undefined,
    beforeHash: beforeText ? hashText(beforeText) : undefined,
    afterHash: afterText ? hashText(afterText) : undefined,
  }
}

// ── Anchor Resolution ──────────────────────────────────────────────────

export interface AnchorResolveResult {
  index: number
  confidence: 'exact' | 'high' | 'medium' | 'fallback'
}

/**
 * Resolve a paragraph anchor to a paragraph index in the current document.
 * Returns null if ambiguous or not found.
 *
 * Resolution priority:
 * 1. textHash + occurrence unique match
 * 2. textHash + neighbor hashes
 * 3. neighbor hashes + ordinal proximity
 * 4. lastKnownOrdinal fallback
 */
export function resolveParagraphAnchor(
  anchor: ParagraphAnchor,
  allParagraphs: HTMLElement[],
): AnchorResolveResult | null {
  if (allParagraphs.length === 0) return null

  // Level 1: exact textHash + occurrence
  if (anchor.textHash) {
    let matchOccurrence = 0
    let matchIndex = -1
    for (let i = 0; i < allParagraphs.length; i++) {
      const text = normalizeText(allParagraphs[i]?.textContent ?? '')
      if (hashText(text) === anchor.textHash) {
        matchOccurrence++
        if (matchOccurrence === (anchor.occurrence ?? 1)) {
          matchIndex = i
        }
      }
    }
    if (matchIndex >= 0) {
      return { index: matchIndex, confidence: 'exact' }
    }
    // textHash exists but 0 matches — paragraph was edited or deleted.
    // Don't fall back to ordinal; text content changed too much.
    // But do try neighbor hashes if available.
    if (!anchor.beforeHash && !anchor.afterHash) {
      return null
    }
  }

  // Level 2/3: neighbor hashes + ordinal proximity
  if (anchor.beforeHash || anchor.afterHash) {
    let bestIdx = -1
    let bestScore = 0
    for (let i = 0; i < allParagraphs.length; i++) {
      const beforePara = i > 0 ? allParagraphs[i - 1] : null
      const afterPara = i < allParagraphs.length - 1 ? allParagraphs[i + 1] : null
      let score = 0
      if (anchor.beforeHash && beforePara) {
        if (hashText(normalizeText(beforePara.textContent ?? '')) === anchor.beforeHash) score += 2
      }
      if (anchor.afterHash && afterPara) {
        if (hashText(normalizeText(afterPara.textContent ?? '')) === anchor.afterHash) score += 2
      }
      // bonus for ordinal proximity
      if (Math.abs(i - anchor.lastKnownOrdinal) <= 2) score += 1
      if (score > bestScore) { bestScore = score; bestIdx = i }
    }
    if (bestIdx >= 0 && bestScore >= 2) {
      return { index: bestIdx, confidence: bestScore >= 5 ? 'high' : 'medium' }
    }
  }

  // Level 4: lastKnownOrdinal fallback — ONLY when textHash was never provided
  if (!anchor.textHash) {
    const ordinal = anchor.lastKnownOrdinal
    if (ordinal >= 0 && ordinal < allParagraphs.length) {
      return { index: ordinal, confidence: 'fallback' }
    }
  }

  return null
}

// ── PF5: Historical Rehydrate Identity Isolation ───────────────────────

export type HistoricalRehydrateIdentityDecision =
  | 'ACCEPT_STRONG_IDENTITY'
  | 'REJECT_TEXT_ONLY_COLLISION'
  | 'REJECT_AMBIGUOUS_DUPLICATE_TEXT'

export interface HistoricalRehydrateIdentityResult {
  decision: HistoricalRehydrateIdentityDecision
  reason: string
  neighborCorroborated: boolean
  duplicateTextCount: number
}

/**
 * Gate whether a PERSISTED_HISTORICAL anchor may rehydrate to a paragraph.
 *
 * Text-only equality is NEVER sufficient identity proof. A historical anchor
 * is only accepted when its structural neighborhood (beforeHash/afterHash)
 * corroborates — OR when the document has a single paragraph (unambiguous).
 *
 * This prevents a stale historical record from colliding with a newly-created
 * session-born paragraph that merely shares the same visible text.
 */
export function evaluateHistoricalRehydrateIdentity(
  anchor: ParagraphAnchor,
  resolvedIndex: number,
  allParagraphs: HTMLElement[],
): HistoricalRehydrateIdentityResult {
  const hasBefore = anchor.beforeHash !== undefined
  const hasAfter = anchor.afterHash !== undefined

  let duplicateTextCount = 0
  if (anchor.textHash) {
    for (const p of allParagraphs) {
      if (hashText(normalizeText(p.textContent ?? '')) === anchor.textHash) duplicateTextCount++
    }
  }

  // Single-paragraph document: text-only match is unambiguous (no neighbor exists).
  if (allParagraphs.length === 1) {
    return {
      decision: 'ACCEPT_STRONG_IDENTITY',
      reason: 'single-paragraph document — text-only match is unambiguous',
      neighborCorroborated: true,
      duplicateTextCount,
    }
  }

  // Text-only anchor (no structural neighborhood recorded) → never sufficient.
  if (!hasBefore && !hasAfter) {
    if (duplicateTextCount > 1) {
      return {
        decision: 'REJECT_AMBIGUOUS_DUPLICATE_TEXT',
        reason: 'duplicate text without structural neighborhood',
        neighborCorroborated: false,
        duplicateTextCount,
      }
    }
    return {
      decision: 'REJECT_TEXT_ONLY_COLLISION',
      reason: 'text-only identity without structural neighborhood',
      neighborCorroborated: false,
      duplicateTextCount,
    }
  }

  const beforeMatches = !hasBefore || (
    resolvedIndex > 0 &&
    hashText(normalizeText(allParagraphs[resolvedIndex - 1]?.textContent ?? '')) === anchor.beforeHash
  )
  const afterMatches = !hasAfter || (
    resolvedIndex < allParagraphs.length - 1 &&
    hashText(normalizeText(allParagraphs[resolvedIndex + 1]?.textContent ?? '')) === anchor.afterHash
  )
  const neighborCorroborated = beforeMatches && afterMatches

  if (!neighborCorroborated) {
    return {
      decision: 'REJECT_TEXT_ONLY_COLLISION',
      reason: 'text matched but structural neighborhood mismatch',
      neighborCorroborated: false,
      duplicateTextCount,
    }
  }

  return {
    decision: 'ACCEPT_STRONG_IDENTITY',
    reason: 'structural neighborhood corroborated',
    neighborCorroborated: true,
    duplicateTextCount,
  }
}

// ── Candidate Resolution ──────────────────────────────────────────────
// Returns ALL candidate paragraphs with scores, NOT just the best.
// Caller must detect ties and ambiguity.

export interface ParagraphAnchorCandidate {
  index: number
  score: number
  confidence: 'exact' | 'high' | 'medium' | 'fallback'
  textHashMatch: boolean
  neighborScore: number
  ordinalProximityBonus: number
}

/**
 * Resolve ALL candidate paragraphs for an anchor, ranked by score.
 * Does NOT pick a winner — the caller must detect equal-score ties and
 * treat them as ambiguous.
 *
 * Scoring:
 *   textHash + occurrence match → score=100 (exact)
 *   beforeHash match → +2
 *   afterHash match → +2
 *   ordinal proximity ≤2 → +1
 *   ordinal-only fallback → score=1 (fallback)
 */
export function resolveParagraphAnchorCandidates(
  anchor: ParagraphAnchor,
  allParagraphs: HTMLElement[],
): ParagraphAnchorCandidate[] {
  if (allParagraphs.length === 0) return []

  const candidates: ParagraphAnchorCandidate[] = []

  // Level 1: textHash + occurrence match
  if (anchor.textHash) {
    let matchOccurrence = 0
    for (let i = 0; i < allParagraphs.length; i++) {
      const text = normalizeText(allParagraphs[i]?.textContent ?? '')
      if (hashText(text) === anchor.textHash) {
        matchOccurrence++
        if (matchOccurrence === (anchor.occurrence ?? 1)) {
          candidates.push({
            index: i,
            score: 100,
            confidence: 'exact',
            textHashMatch: true,
            neighborScore: 0,
            ordinalProximityBonus: 0,
          })
        }
      }
    }
    // If textHash exists and found a match (or at least one textHash match existed),
    // we have our best candidate. Don't fall back to neighbors unless textHash
    // has ZERO matches and neighbors exist.
    if (candidates.length > 0) return candidates
    // textHash exists but 0 matches — fall through to neighbor scoring
    if (!anchor.beforeHash && !anchor.afterHash) return []
  }

  // Level 2/3: neighbor hashes + ordinal proximity — score ALL paragraphs
  for (let i = 0; i < allParagraphs.length; i++) {
    const beforePara = i > 0 ? allParagraphs[i - 1] : null
    const afterPara = i < allParagraphs.length - 1 ? allParagraphs[i + 1] : null
    let neighborScore = 0
    if (anchor.beforeHash && beforePara) {
      if (hashText(normalizeText(beforePara.textContent ?? '')) === anchor.beforeHash)
        neighborScore += 2
    }
    if (anchor.afterHash && afterPara) {
      if (hashText(normalizeText(afterPara.textContent ?? '')) === anchor.afterHash)
        neighborScore += 2
    }
    const ordinalBonus = Math.abs(i - anchor.lastKnownOrdinal) <= 2 ? 1 : 0
    const totalScore = neighborScore + ordinalBonus

    if (totalScore >= 2) {
      candidates.push({
        index: i,
        score: totalScore,
        confidence: totalScore >= 5 ? 'high' : 'medium',
        textHashMatch: false,
        neighborScore,
        ordinalProximityBonus: ordinalBonus,
      })
    }
  }

  // Level 4: lastKnownOrdinal fallback — ONLY when textHash was never provided
  if (!anchor.textHash && candidates.length === 0) {
    const ordinal = anchor.lastKnownOrdinal
    if (ordinal >= 0 && ordinal < allParagraphs.length) {
      candidates.push({
        index: ordinal,
        score: 1,
        confidence: 'fallback',
        textHashMatch: false,
        neighborScore: 0,
        ordinalProximityBonus: 0,
      })
    }
  }

  // Sort by score descending
  candidates.sort((a, b) => b.score - a.score)

  return candidates
}

/**
 * Update anchor with current paragraph context (for auto-repair after resolve).
 */
export function updateParagraphAnchor(
  anchor: ParagraphAnchor,
  paragraphIndex: number,
  allParagraphs: HTMLElement[],
): ParagraphAnchor {
  return createParagraphAnchor(paragraphIndex, allParagraphs)
}

// ── Legacy Marker Migration ────────────────────────────────────────────

const INDENT_MARKER_PATTERN = /<!--[ \t]*inkchapter:paragraph-indent=2[ \t]*-->/

/**
 * Migrate legacy <!-- inkchapter:paragraph-indent=2 --> markers
 * from Markdown source to sidecar overrides. Returns the cleaned Markdown
 * and the generated override records.
 */
export function migrateLegacyIndentMarkers(markdown: string): {
  cleanMarkdown: string
  overrides: ParagraphIndentOverrideRecord[]
  migrated: boolean
} {
  if (!markdown || !INDENT_MARKER_PATTERN.test(markdown)) {
    return { cleanMarkdown: markdown, overrides: [], migrated: false }
  }

  // Retain every separator and all non-marker bytes, including Markdown hard breaks.
  const parts = markdown.split(/(\r\n|\r|\n)/)
  const lines = parts.filter((_, index) => index % 2 === 0)
  const blocks = sourceBlocks(lines)
  const overrides: ParagraphIndentOverrideRecord[] = []
  const occurrences = new Map<string, number>()
  let ordinal = 0
  let changed = false
  const isBody = (line: string) => !!line.trim() && !/^(?: {4}| {0,3}\t| {0,3}(?:#{1,6}(?:\s|$)|[-*+>|<]|\d+[.)]\s|~{3,}|\x60{3,}|\$\$|!\[))/.test(line)
  for (let i = 0; i < lines.length; i++) {
    const block = blocks.get(i)
    const marker = block?.kind === 'html' && block.end === i && !block.nested
      ? INDENT_MARKER_PATTERN.exec(lines[i]) : null
    let target = lines[i]
    if (block) {
      if (!marker || marker.index !== 0) {
        i = block.end
        continue
      }
      target = lines[i].slice(marker[0].length)
      if (!target.trim()) {
        let next = i + 1
        while (next < lines.length && !lines[next].trim()) next++
        if (next < lines.length && (blocks.has(next) || !isBody(lines[next]))) continue
        parts[2 * i] = ''
        if (2 * i + 1 < parts.length) parts[2 * i + 1] = ''
        changed = true
        if (next === lines.length) break
        i = next
        target = lines[i]
      } else {
        if (!isBody(target)) continue
        parts[2 * i] = target
        changed = true
      }
    }
    if (!isBody(target)) continue
    const textHash = hashText(normalizeText(target))
    const occurrence = (occurrences.get(textHash) ?? 0) + 1
    occurrences.set(textHash, occurrence)
    if (marker) {
      overrides.push({
        id: 'legacy-' + overrides.length,
        mode: 'force-indent',
        anchor: { lastKnownOrdinal: ordinal, textHash, occurrence },
      })
    }
    ordinal++
  }
  return { cleanMarkdown: parts.join(''), overrides, migrated: changed }
}
