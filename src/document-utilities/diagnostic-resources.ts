import * as fs from 'fs'
import * as path from 'path'

const VISIBLE_TAG_TOKEN_RE = /^\(\s*([\d]+(?:\.[\d]+)*-\d+|\d+)\s*\)$/

/**
 * Read-only formula visible-tag token extraction (projection invariant check).
 * Mirrors the bounded logic of the existing Formula projection authority:
 * scans rendered MathJax leaf text for `(1.1-1)`-style tokens. It never
 * derives business state and never mutates anything.
 */
export function extractFormulaVisibleTagTokens(host: HTMLElement): string[] {
  const tokens: string[] = []
  for (const mjx of Array.from(host.querySelectorAll<HTMLElement>('mjx-container'))) {
    for (const el of Array.from(mjx.querySelectorAll<HTMLElement>('*'))) {
      if (el.children.length !== 0) continue
      const text = (el.textContent ?? '').replace(/\u00A0/g, ' ').trim()
      const m = VISIBLE_TAG_TOKEN_RE.exec(text)
      if (m) tokens.push(m[1])
      if (tokens.length >= 6) return tokens
    }
  }
  return tokens
}

function isLocalRelative(target: string): boolean {
  if (!target) return false
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return false
  if (target.startsWith('#')) return false
  return true
}

/**
 * Phase 7R.3.11.8B.7.6 — resource base authority: the ACTIVE DOCUMENT's
 * directory (dirname(currentMarkdownFile)). Relative Markdown destinations are
 * resolved against it — NEVER against vaultRoot / cwd / plugin root. Falls
 * back to the vault root only when no active document path exists.
 */
export function resourceBaseDir(activeFilePath: string | null, vaultRoot: string | null): string | null {
  if (activeFilePath) return path.dirname(activeFilePath)
  return vaultRoot
}

/**
 * PERFORMANCE — local resource existence cache.
 *
 * Applies to the diagnostics recompute path only (image / link targets). That
 * recompute runs on every editor mutation, so this used to issue one
 * synchronous `fs.existsSync` per resource per keystroke — a blocking disk stat
 * on the renderer thread (worst on Windows / network drives).
 *
 * Results are cached by resolved absolute path for a short TTL: one typing
 * burst never stats the same path twice, while a created/deleted asset is still
 * observed within the freshness window.
 */
const RESOURCE_EXISTENCE_TTL_MS = 2000
const RESOURCE_EXISTENCE_CACHE_MAX_ENTRIES = 2000
const resourceExistenceCache = new Map<string, { exists: boolean; checkedAt: number }>()

function cachedPathExists(absolutePath: string): boolean {
  const now = Date.now()
  const hit = resourceExistenceCache.get(absolutePath)
  if (hit && now - hit.checkedAt < RESOURCE_EXISTENCE_TTL_MS) return hit.exists
  let exists = false
  try {
    exists = fs.existsSync(absolutePath)
  } catch {
    exists = false
  }
  if (resourceExistenceCache.size >= RESOURCE_EXISTENCE_CACHE_MAX_ENTRIES) {
    resourceExistenceCache.clear()
  }
  resourceExistenceCache.set(absolutePath, { exists, checkedAt: now })
  return exists
}

export function imageLocalPath(img: HTMLElement, baseDir: string | null): string | null {
  const src = img.getAttribute('src') ?? ''
  if (!src) return null
  if (/^https?:\/\//i.test(src)) return null // remote — never a "missing local file"
  let candidate: string | null = null
  if (src.startsWith('file://')) {
    // file:///D:/... and file://D:/... → strip scheme and any leading slash.
    try { candidate = decodeURIComponent(src.slice('file://'.length).replace(/^\/+/, '')) } catch { return null }
  } else if (path.isAbsolute(src)) {
    candidate = src
  } else if (baseDir) {
    candidate = path.resolve(baseDir, src)
  }
  if (!candidate) return null
  try {
    return cachedPathExists(candidate) ? null : candidate
  } catch {
    return null
  }
}

export function linkTargetMissing(target: string, baseDir: string | null): boolean {
  if (!isLocalRelative(target) || !baseDir) return false
  try {
    const resolved = path.resolve(baseDir, target)
    return !cachedPathExists(resolved)
  } catch {
    return false
  }
}

/** Best-effort fenced code language from the canonical code host. */
export function codeLanguageOf(el: HTMLElement): string | null {
  const cls = String(el.className || '')
  const m = cls.match(/(?:^|\s)language-([A-Za-z0-9_+-]+)/)
  if (m) return m[1]
  return el.getAttribute('data-lang') ?? el.getAttribute('lang') ?? null
}
