/**
 * Caption Store — sidecar persistence for Caption System V1.
 *
 * Persistent source of truth for table/figure/code caption records.
 * Mirrors the paragraph-layout-store pattern (one file per document, keyed by
 * normalized relative document key), but keeps captions fully isolated from
 * paragraph-indent overrides.
 *
 * Sidecar files: <vault>/.typora/inkchapter/captions/<safeKey>.json
 *
 * Caption records store ONLY the user title (never "图 3 xxx"); numbering is
 * resolved at render time. See caption-system.ts for the canonical model.
 */

import * as fs from 'fs'
import { readCaptionFile, commitCaptionFile } from '../infrastructure/settings-transaction'
import { generateDocumentKey } from '../infrastructure/document-key'
import { fileKey } from '../infrastructure/document-file-watch'
import * as path from 'path'
import { emitRuntimeAudit } from '../core/forensic-log-sink'
import type { CaptionRecord } from './caption-system'

// ── Schema ─────────────────────────────────────────────────────────────

export interface CaptionStoreDocument {
  schemaVersion: number
  documentKey?: string
  documentPath: string
  updatedAt: number
  captions: CaptionRecord[]
}

const CURRENT_SCHEMA_VERSION = 1

// ── Vault path resolution ──────────────────────────────────────────────

let captionVaultRootOverride: string | null = null
/** Set vault root for testing. Overrides all other sources. */
export function setCaptionVaultRootForTesting(root: string): void {
  captionVaultRootOverride = root
}

/** Clear the test-only vault root override (after tests). */
export function clearCaptionVaultRootForTesting(): void {
  captionVaultRootOverride = null
}

function resolveVaultRoot(): string | null {
  if (captionVaultRootOverride) return captionVaultRootOverride
  const root = (globalThis as unknown as Record<string, unknown>).__inkchapter_vault_root__
  return typeof root === 'string' ? root : null
}

function getCaptionSidecarDir(vault = resolveVaultRoot()): string | null {
  if (vault) return path.join(vault, '.typora', 'inkchapter', 'captions')
  // Test fallback only when an explicit test override is set; otherwise disable.
  if (captionVaultRootOverride) {
    return path.join(require('os').tmpdir(), 'inkchapter-captions-test')
  }
  return null
}

function getCaptionSidecarPath(documentKey: string, vault?: string): string | null {
  const dir = getCaptionSidecarDir(vault)
  if (!dir) return null
  return path.join(dir, `${captionSidecarFileName(documentKey)}.json`)
}

/** FNV-1a 32-bit — stable, dependency-free bucket for collision-free file names. */
function hashDocumentKey(documentKey: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < documentKey.length; i++) {
    hash ^= documentKey.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/**
 * `<sanitized-basename>-<hash>.json`. The sanitizer alone maps `a/b.md` and
 * `a_b.md` to the same file, so the hash of the full documentKey disambiguates.
 */
function captionSidecarFileName(documentKey: string): string {
  const base = documentKey.split(/[/\\]/).pop() ?? documentKey
  const safeBase = base.replace(/[/\\:*?"<>|]/g, '_').slice(0, 80) || 'document'
  return `${safeBase}-${hashDocumentKey(documentKey)}`
}

/** Pre-hash layout (`<safeKey>.json`) — read-only fallback for existing vaults. */
function getLegacyCaptionSidecarPath(documentKey: string, vault?: string): string | null {
  const dir = getCaptionSidecarDir(vault)
  if (!dir) return null
  return path.join(dir, `${documentKey.replace(/[/\\:*?"<>|]/g, '_')}.json`)
}

function isValidCaptionRecord(value: unknown): value is CaptionRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.captionId === 'string' && record.captionId !== ''
    && typeof record.documentKey === 'string'
    && typeof record.title === 'string'
    && typeof record.type === 'string'
    && record.targetAnchor !== null && typeof record.targetAnchor === 'object'
    && typeof record.createdAt === 'number'
    && typeof record.updatedAt === 'number'
}

// ── Load / Save ────────────────────────────────────────────────────────

export function loadCaptionStore(documentKey: string, vault?: string): CaptionRecord[] | null {
  try {
    const filePath = getCaptionSidecarPath(documentKey, vault)
    if (!filePath) {
      emitRuntimeAudit('CAPTION-REHYDRATE', {
        documentKey,
        decision: 'DISABLED',
        reason: 'vault root unknown — sidecar unavailable',
      }, 'warn')
      return null
    }
    if (!fs.existsSync(filePath)) {
      const legacyPath = getLegacyCaptionSidecarPath(documentKey, vault)
      if (!legacyPath || !fs.existsSync(legacyPath)) return null
      // Pre-hash layout: read it once; the next save writes the hashed name.
      emitRuntimeAudit('CAPTION-REHYDRATE', {
        documentKey,
        decision: 'LEGACY_SIDECAR',
        reason: 'loaded pre-hash sidecar name',
      }, 'info')
      return readCaptionSidecar(legacyPath, documentKey)
    }
    return readCaptionSidecar(filePath, documentKey)
  } catch (e) {
    emitRuntimeAudit('CAPTION-REHYDRATE', {
      documentKey,
      decision: 'ERROR',
      reason: String(e),
    }, 'error')
    return null
  }
}

function readCaptionSidecar(filePath: string, documentKey: string): CaptionRecord[] | null {
  const raw = fs.readFileSync(filePath, 'utf8')
  const data = JSON.parse(raw) as CaptionStoreDocument
  if (!data || data.schemaVersion !== CURRENT_SCHEMA_VERSION || !Array.isArray(data.captions)) {
    emitRuntimeAudit('CAPTION-REHYDRATE', {
      documentKey,
      decision: 'INVALID_SCHEMA',
      reason: 'schema mismatch or missing captions array',
    }, 'warn')
    return null
  }
  // Legacy sanitized paths can collide (a/b.md and a_b.md). A filename
  // is not proof of ownership, including for the newer hashed layout.
  if (data.documentKey != null && data.documentKey !== documentKey) return null
  const valid = data.captions.filter(isValidCaptionRecord)
  if (valid.some(record => record.documentKey !== documentKey)) return null
  if (valid.length !== data.captions.length) {
    emitRuntimeAudit('CAPTION-REHYDRATE', {
      documentKey,
      decision: 'DROPPED_INVALID_RECORDS',
      dropped: data.captions.length - valid.length,
      kept: valid.length,
    }, 'warn')
  }
  return valid
}

export function saveCaptionStore(
  documentKey: string,
  documentPath: string,
  captions: CaptionRecord[],
  vault = resolveVaultRoot(),
): boolean {
  if (!documentKey || documentKey.trim() === '') {
    emitRuntimeAudit('CAPTION-CLEANUP', {
      decision: 'BLOCKED',
      reason: 'empty documentKey — write prevented',
    }, 'warn')
    return false
  }
  if (captions.some(record => record.documentKey !== documentKey)) {
    emitRuntimeAudit('CAPTION-SAVE', { decision: 'BLOCKED', reason: 'DOCUMENT_MISMATCH' }, 'warn')
    return false
  }
  if (!vault) {
    emitRuntimeAudit('CAPTION-CLEANUP', {
      documentKey,
      decision: 'DISABLED',
      reason: 'vault root unknown — write blocked',
    }, 'warn')
    return false
  }
  const filePath = getCaptionSidecarPath(documentKey,vault)
  if (!filePath) return false
  const doc: CaptionStoreDocument = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    documentKey,
    documentPath,
    updatedAt: Date.now(),
    captions,
  }
  try {
    const root = path.resolve(vault), name = path.basename(filePath)
    const previous = readCaptionFile(root,name)
    if (previous) parseStoredCaptions(previous.text,documentKey,false)
    commitCaptionFile(root,name,previous?.key,JSON.stringify(doc),() => {})
    return true
  } catch (e) {
    emitRuntimeAudit('CAPTION-SAVE', { documentKey, decision:'ERROR', reason:String(e) }, 'error')
    return false
  }
}

function parseStoredCaptions(text: string, key: string, legacy: boolean) {
  const data: CaptionStoreDocument = JSON.parse(text)
  if (!data || data.schemaVersion !== CURRENT_SCHEMA_VERSION || !Array.isArray(data.captions) ||
      (data.documentKey != null ? data.documentKey !== key : !data.captions.length || !legacy) ||
      data.captions.length > 2048 || new Set(data.captions.map(r => r.captionId)).size !== data.captions.length ||
      data.captions.some(r => !isValidCaptionRecord(r) || r.documentKey !== key || r.targetAnchor.type !== r.type ||
        !['code','figure','table'].includes(r.type) || !Number.isSafeInteger(r.targetAnchor.ordinal) || r.targetAnchor.ordinal < 0)) throw Error('INVALID_CAPTIONS')
  return data
}

/** Unlike tolerant projection loading, an edit must never discard invalid or foreign records. */
export function captionSnapshot(root: string, file: string, key: string) {
  if (!key || !path.isAbsolute(file) || !path.isAbsolute(root) || generateDocumentKey(file,root) !== key ||
      path.relative(root,file).split(path.sep).includes('..') || path.isAbsolute(path.relative(root,file)) ||
      fileKey(fs.realpathSync.native(file)) !== fileKey(file) || !fs.lstatSync(file).isFile()) throw Error('DOCUMENT_MISMATCH')
  const name = captionSidecarFileName(key) + '.json'
  const legacy = path.basename(getLegacyCaptionSidecarPath(key,root)!)
  const current = readCaptionFile(root,name), original = current ?? readCaptionFile(root,legacy)
  const data = original && parseStoredCaptions(original.text,key,!current)
  const version = original ? (current ? 'current:' : 'legacy:') + original.key : 'empty'
  return { version, records:data?.captions ?? [],
    commit(captions: CaptionRecord[], check: () => void) {
      if (captions.length > 2048 || captions.some(r => r.documentKey !== key)) throw Error('INVALID_CAPTIONS')
      const result: CaptionStoreDocument = { ...data, schemaVersion:CURRENT_SCHEMA_VERSION, documentKey:key, documentPath:file, updatedAt:Date.now(), captions }
      commitCaptionFile(root,name,current?.key,JSON.stringify(result),() => {
        check()
        if (captionSnapshot(root,file,key).version !== version) throw Error('STALE_CAPTIONS')
      })
    } }
}
