/**
 * R08 — Numbering persistence settings (global default + per-document override)
 * and the ownership ledger, stored inside the existing plugin settings document.
 *
 * Ownership is keyed by a STABLE structural identity, never by the rendered
 * number text and never by an invisible HTML comment inside the Markdown. A
 * document that left the workspace loses its ledger but is still recoverable
 * from the source itself (the scanner + adoption preview).
 */

import type {
  HeadingNumberOwnershipRecord,
  NumberingPersistenceSettings,
} from './heading-number-persistence'

type PersistenceOrigin = 'NEW_DEFAULT' | 'LEGACY_DEFAULT' | 'EXPLICIT_USER_SETTING' | 'DOCUMENT_OVERRIDE' | 'INHERITED_SETTING' | 'UNKNOWN_ORIGIN'

export interface NumberingPersistenceConfig {
  persistenceRevision?: 2
  globalOrigin?: PersistenceOrigin
  documentOrigins?: Record<string, PersistenceOrigin>
  schemaVersion: 1
  global: NumberingPersistenceSettings
  /** Per-document partial overrides (keyed by document key). */
  documentOverrides: Record<string, Partial<NumberingPersistenceSettings>>
  /** Ownership ledger: document key → identity → record. */
  ownership: Record<string, Record<string, HeadingNumberOwnershipRecord>>
  /**
   * `adaptiveNumberingStyle` was EXPLICITLY changed by the user (global scope).
   *
   * A default-filled `'plugin'` is NOT a user choice: without this flag the
   * effective behavior follows the document's own reliably detected format
   * (explicit document format > detected format > global default). A document
   * override that carries the field is explicit by construction.
   */
  adaptiveNumberingStyleExplicit?: boolean
}

export const DEFAULT_NUMBERING_PERSISTENCE_SETTINGS: NumberingPersistenceSettings = {
  // R06 — newly installed users get AUTO persistence: the standard Markdown
  // carries the numbering, so a document keeps its numbers in Typora without
  // the plugin, VS Code, Obsidian, GitHub and Pandoc. Existing users who
  // selected `render` / `export` explicitly keep their stored value because
  // `normalizeSettings()` never overrides a valid persisted field.
  storageMode: 'source',
  // Adaptive is the safe default: adopt what is already correct, complete what
  // is missing, and never stack a second visible number.
  existingNumberPolicy: 'adaptive',
  // Save-time sync writes once per save instead of on every keystroke (no IME
  // disruption, no per-character rewrite).
  syncTiming: 'save',
  // Mode A still must not stack a projection on top of a manual number.
  dedupeProjectedNumbers: true,
  protectManagedNumbers: true,
  // New installs follow the plugin numbering configuration.
  adaptiveNumberingStyle: 'plugin',
}

const STORAGE_MODES = new Set(['render', 'source', 'export'])
const POLICIES = new Set(['adaptive', 'adopt', 'replace', 'preserve', 'detect-only'])
const ADAPTIVE_STYLES = new Set(['plugin', 'document'])
const TIMINGS = new Set(['manual', 'edit', 'save'])
const OWNERSHIPS = new Set(['inkchapter', 'adopted', 'user-preserved', 'unresolved', 'none'])

export function createDefaultNumberingPersistenceConfig(): NumberingPersistenceConfig {
  return {
    persistenceRevision: 2,
    globalOrigin: 'NEW_DEFAULT',
    documentOrigins: {},
    schemaVersion: 1,
    global: { ...DEFAULT_NUMBERING_PERSISTENCE_SETTINGS },
    documentOverrides: {},
    ownership: {},
  }
}

/** Normalise anything read from disk into a fully populated config. */
export function normalizeNumberingPersistenceConfig(raw: unknown): NumberingPersistenceConfig {
  const value = (raw ?? {}) as Partial<NumberingPersistenceConfig>
  const global = normalizeSettings(value.global)
  const legacyPair = global.storageMode === 'render' && global.syncTiming === 'manual'
  // A populated v1 store is not proof of a user choice or of a factory default.
  const globalOrigin: PersistenceOrigin = value.globalOrigin === 'EXPLICIT_USER_SETTING'
    ? 'EXPLICIT_USER_SETTING'
    : value.globalOrigin === 'LEGACY_DEFAULT' || !value.global?.storageMode && raw != null
      ? 'LEGACY_DEFAULT'
      : legacyPair ? 'UNKNOWN_ORIGIN' : value.globalOrigin ?? (raw == null ? 'NEW_DEFAULT' : 'EXPLICIT_USER_SETTING')
  if (legacyPair && globalOrigin === 'LEGACY_DEFAULT') {
    global.storageMode = 'source'
    global.syncTiming = 'save'
  }
  const documentOrigins: Record<string, PersistenceOrigin> = {}
  const documentOverrides: Record<string, Partial<NumberingPersistenceSettings>> = {}
  for (const [key, override] of Object.entries(value.documentOverrides ?? {})) {
    if (!key || override == null || typeof override !== 'object') continue
    const partial = normalizePartialSettings(override)
    const origin = value.documentOrigins?.[key]
    if (origin === 'INHERITED_SETTING' || origin === 'LEGACY_DEFAULT') {
      delete partial.storageMode
      delete partial.syncTiming
    }
    if (Object.keys(partial).length) {
      documentOverrides[key] = partial
      documentOrigins[key] = origin ?? (partial.storageMode === 'render' && partial.syncTiming === 'manual'
        ? 'UNKNOWN_ORIGIN' : 'DOCUMENT_OVERRIDE')
    }
  }
  const ownership: Record<string, Record<string, HeadingNumberOwnershipRecord>> = {}
  for (const [docKey, records] of Object.entries(value.ownership ?? {})) {
    if (!docKey || records == null || typeof records !== 'object') continue
    const normalized: Record<string, HeadingNumberOwnershipRecord> = {}
    for (const [identity, record] of Object.entries(records)) {
      if (!identity || record == null) continue
      const ownershipValue = OWNERSHIPS.has(record.ownership) ? record.ownership : 'unresolved'
      normalized[identity] = {
        identity,
        ownership: ownershipValue as HeadingNumberOwnershipRecord['ownership'],
        numberText: typeof record.numberText === 'string' ? record.numberText : '',
        updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : 0,
      }
    }
    ownership[docKey] = normalized
  }
  return {
    persistenceRevision: 2,
    globalOrigin,
    documentOrigins,
    schemaVersion: 1,
    global,
    documentOverrides,
    ownership,
    ...(value.adaptiveNumberingStyleExplicit === true ? { adaptiveNumberingStyleExplicit: true } : {}),
  }
}

function normalizeSettings(raw: unknown): NumberingPersistenceSettings {
  const value = (raw ?? {}) as Partial<NumberingPersistenceSettings>
  return {
    storageMode: STORAGE_MODES.has(value.storageMode ?? '')
      ? value.storageMode as NumberingPersistenceSettings['storageMode']
      : DEFAULT_NUMBERING_PERSISTENCE_SETTINGS.storageMode,
    syncTiming: TIMINGS.has(value.syncTiming ?? '')
      ? value.syncTiming as NumberingPersistenceSettings['syncTiming']
      : DEFAULT_NUMBERING_PERSISTENCE_SETTINGS.syncTiming,
    protectManagedNumbers: value.protectManagedNumbers !== false,
    dedupeProjectedNumbers: typeof value.dedupeProjectedNumbers === 'boolean'
      ? value.dedupeProjectedNumbers
      : DEFAULT_NUMBERING_PERSISTENCE_SETTINGS.dedupeProjectedNumbers,
    // Missing policy (an old config that never configured it) migrates to
    // adaptive; an explicit adopt/replace/preserve/detect-only is preserved.
    existingNumberPolicy: POLICIES.has(value.existingNumberPolicy ?? '')
      ? value.existingNumberPolicy as NumberingPersistenceSettings['existingNumberPolicy']
      : DEFAULT_NUMBERING_PERSISTENCE_SETTINGS.existingNumberPolicy,
    adaptiveNumberingStyle: ADAPTIVE_STYLES.has(value.adaptiveNumberingStyle ?? '')
      ? value.adaptiveNumberingStyle as NumberingPersistenceSettings['adaptiveNumberingStyle']
      : DEFAULT_NUMBERING_PERSISTENCE_SETTINGS.adaptiveNumberingStyle,
  }
}

function normalizePartialSettings(raw: unknown): Partial<NumberingPersistenceSettings> {
  const value = (raw ?? {}) as Partial<NumberingPersistenceSettings>
  const out: Partial<NumberingPersistenceSettings> = {}
  if (STORAGE_MODES.has(value.storageMode ?? '')) out.storageMode = value.storageMode
  if (POLICIES.has(value.existingNumberPolicy ?? '')) out.existingNumberPolicy = value.existingNumberPolicy
  if (TIMINGS.has(value.syncTiming ?? '')) out.syncTiming = value.syncTiming
  if (typeof value.protectManagedNumbers === 'boolean') out.protectManagedNumbers = value.protectManagedNumbers
  if (typeof value.dedupeProjectedNumbers === 'boolean') out.dedupeProjectedNumbers = value.dedupeProjectedNumbers
  if (ADAPTIVE_STYLES.has(value.adaptiveNumberingStyle ?? '')) {
    out.adaptiveNumberingStyle = value.adaptiveNumberingStyle
  }
  return out
}

/** Resolve the settings for one document (document override wins field by field). */
export function resolveNumberingPersistenceSettings(
  config: NumberingPersistenceConfig,
  documentKey: string | null | undefined,
): NumberingPersistenceSettings {
  const normalized = normalizeNumberingPersistenceConfig(config)
  const override = documentKey ? normalized.documentOverrides[documentKey] : undefined
  return { ...normalized.global, ...(override ?? {}) }
}

export function getDocumentOwnership(
  config: NumberingPersistenceConfig,
  documentKey: string | null | undefined,
): Record<string, HeadingNumberOwnershipRecord> {
  if (!documentKey) return {}
  return { ...(config.ownership?.[documentKey] ?? {}) }
}

/** Immutable write of the ledger for one document. */
export function withDocumentOwnership(
  config: NumberingPersistenceConfig,
  documentKey: string | null | undefined,
  records: Record<string, HeadingNumberOwnershipRecord>,
): NumberingPersistenceConfig {
  if (!documentKey) return config
  return {
    ...config,
    ownership: {
      ...config.ownership,
      [documentKey]: records,
    },
  }
}

/**
 * R114 — remove the per-document override so the document falls back to the
 * global settings again. Acceptance must use this (not "write the same values
 * back as an override") or it leaves a permanent document-level override behind.
 */
export function withoutNumberingPersistenceDocumentOverride(
  config: NumberingPersistenceConfig,
  documentKey: string | null | undefined,
): NumberingPersistenceConfig {
  const normalized = normalizeNumberingPersistenceConfig(config)
  if (!documentKey || normalized.documentOverrides[documentKey] == null) return normalized
  const documentOverrides = { ...normalized.documentOverrides }
  delete documentOverrides[documentKey]
  const documentOrigins = { ...normalized.documentOrigins }
  delete documentOrigins[documentKey]
  return { ...normalized, documentOverrides, documentOrigins }
}

/**
 * Immutable patch of the settings. `scope: 'document'` writes a partial
 * override; `scope: 'global'` updates the global default and re-syncs the
 * document override when one exists.
 */
export function withNumberingPersistenceSettings(
  config: NumberingPersistenceConfig,
  patch: Partial<NumberingPersistenceSettings>,
  scope: 'global' | 'document',
  documentKey: string | null | undefined,
): NumberingPersistenceConfig {
  const normalized = normalizeNumberingPersistenceConfig(config)
  // A user-driven write of the adaptive style is EXPLICIT; a default-filled
  // value never sets this flag.
  const explicitStyle = Object.prototype.hasOwnProperty.call(patch, 'adaptiveNumberingStyle')
  const explicitMode = patch.storageMode !== undefined || patch.syncTiming !== undefined
  if (scope === 'document' && documentKey) {
    return {
      ...normalized,
      ...(explicitMode ? { documentOrigins: { ...normalized.documentOrigins, [documentKey]: 'DOCUMENT_OVERRIDE' as const } } : {}),
      documentOverrides: {
        ...normalized.documentOverrides,
        [documentKey]: { ...(normalized.documentOverrides[documentKey] ?? {}), ...patch },
      },
    }
  }
  return {
    ...normalized,
    global: { ...normalized.global, ...patch },
    ...(explicitMode ? { globalOrigin: 'EXPLICIT_USER_SETTING' as const } : {}),
    ...(explicitStyle ? { adaptiveNumberingStyleExplicit: true } : {}),
  }
}

/** Was the adaptive numbering style chosen by the USER (not default-filled)? */
export function isAdaptiveNumberingStyleExplicit(
  config: NumberingPersistenceConfig,
  documentKey: string | null | undefined,
): boolean {
  const normalized = normalizeNumberingPersistenceConfig(config)
  if (documentKey && normalized.documentOverrides[documentKey] != null
    && Object.prototype.hasOwnProperty.call(normalized.documentOverrides[documentKey], 'adaptiveNumberingStyle')) {
    return true
  }
  return normalized.adaptiveNumberingStyleExplicit === true
}
