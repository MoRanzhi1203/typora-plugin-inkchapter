/**
 * Phase 7R.3.11.8B.5 — Document Diagnostic Universal Location Authority.
 *
 * Single location model for ALL published diagnostics. A published diagnostic
 * is LOCATABLE by construction: every Error/Warning/Hint carries one of the
 * six `DiagnosticLocation` kinds. This module owns:
 *
 *  1. `DOCUMENT_DIAGNOSTIC_RULE_REGISTRY` — ruleId → category + location strategy.
 *  2. `computeDiagnosticLocationContract(snapshot)` — PUBLISHED = LOCATABLE audit.
 *  3. `resolveDiagnosticLocation(...)` — universal resolver: stable locator
 *     → LIVE DOM target / scroll action at click time. NEVER holds a
 *     long-lived HTMLElement as the only authority.
 *
 * Resolution NEVER mutates Markdown or business content. Multi-target cycling
 * is handled by the caller (overlay) via `targetIndex`.
 */
import { linkRules } from './object-link-diagnostics'
import type {
  DiagnosticFigureOccurrenceIdentity,
  DiagnosticLocation,
  DiagnosticRangeRole,
  DocumentDiagnostic,
  DocumentDiagnosticCategory,
  DocumentDiagnosticsSnapshot,
} from './diagnostics-types'
// V5.12-R5 — the explicit ambiguity failure reason (never a silent first match).
import { AMBIGUOUS_DUPLICATE_INLINE_RANGE_REASON } from './document-diagnostic-source-occurrence-v512-r5'
import { stripInvisiblePlaceholderChars } from './document-diagnostic-whitespace-semantics-v1'
// Unified Diagnostics Domain V1 §9/§24 — the domain type used by the rule-domain authority.
import type { DiagnosticDomain } from './diagnostic-domain-v1'
// TRAE V4 §6/§7 — the ONE source-syntax opener → DOM projection authority.
import type {
  SourceSyntaxLocateRequest,
  SourceSyntaxLocateResult,
} from './document-diagnostic-source-syntax-location-authority'

// ── Rule Registry ─────────────────────────────────────────

export type DiagnosticLocationStrategy =
  | 'canonical-node'
  | 'source-range'
  | 'document-start'
  | 'document-end'
  | 'block-node'
  | 'multi-target'
  /** V1 — ONE diagnostic whose N member targets form a SINGLE fact (1 Drawer row). */
  | 'target-group'
  /** V1 — the WHOLE owning Markdown block (structure errors). */
  | 'source-block'
  /** V1 — ONE verified figure source occurrence (image warnings). */
  | 'figure-occurrence'
  /** Phase G — a DOM caption PROJECTION located by the caption service's own id. */
  | 'caption-projection'
  /**
   * TRAE V4 §3/§6 — a SOURCE-SYNTAX OPENER (unclosed code fence / formula
   * block / front matter). The target is the opening source token projected
   * through the canonical `data-line` source→DOM authority, NEVER a canonical
   * code-block object.
   */
  | 'source-syntax-opener'

/**
 * VNext §9/§30 — the 10 INTERNAL diagnostic areas.
 *
 * These are grouping metadata ONLY: the Drawer keeps its severity tabs
 * (全部 / 错误 / 警告 / 提示) and never exposes one tab per area. `area` is
 * deliberately SEPARATE from `DocumentDiagnosticCategory`, which stays the
 * legacy consumer-facing grouping used by the drawer projection / dedup keys.
 */
export type DocumentDiagnosticArea =
  | 'document-state'
  | 'document-completeness'
  /** Internal Blank-Line Policy V1 — body-internal SOURCE formatting. */
  | 'document-format'
  | 'heading'
  | 'figure'
  | 'table'
  | 'code'
  | 'formula'
  | 'caption-numbering'
  | 'link-anchor'
  | 'cross-reference'

/** VNext §10/§11 — what the problem acts on (never the severity, never the domain). */
export type DocumentDiagnosticScope = 'document' | 'heading' | 'block' | 'object' | 'inline' | 'source-syntax'

// ── Capability Matrix V1 §2 — the ONE rule metadata authority vocabulary ─────
//
// Phase A of the Capability Matrix workstream attaches an honest capability
// record to EVERY registered rule family. The registry stays the SINGLE
// authority; the summary / matrix / gates are all DERIVED from it.

/**
 * §2 — the capability CATEGORY axis (broader than the legacy 7-way consumer
 * `DocumentDiagnosticCategory`, which stays untouched for drawer/dedup keys).
 */
export type DocumentDiagnosticCapabilityCategory =
  | 'document'
  | 'heading'
  | 'section'
  | 'figure'
  | 'table'
  | 'code'
  | 'formula'
  | 'blockquote'
  | 'link'
  | 'reference'

/**
 * §0.3/§0.4 — the diagnostic KIND. `STATE_GUARD` is a document/runtime
 * validation state (not a content violation); `CONTENT_DIAGNOSTIC` is a real
 * content/structural violation the user fixes by editing Markdown.
 */
export type DocumentDiagnosticKind = 'STATE_GUARD' | 'CONTENT_DIAGNOSTIC'

/** §4 — the user-visible severity axis. There is NO fourth `info` level. */
export type DocumentDiagnosticPresentationSeverity = 'error' | 'warning' | 'hint'

/**
 * §2/§3 — how a family's runtime diagnostic codes resolve.
 *   EXACT   — the registry key IS the emitted code.
 *   PREFIX  — the emitted codes share a prefix (e.g. the latent ATX LEVEL_n);
 *             NEVER counted as an infinite family set.
 *   PATTERN — a closed, explicitly listed code set (e.g. STRICT_FIRST_H1).
 */
export type DocumentDiagnosticRuntimeCodePolicy =
  | { kind: 'EXACT'; code: string }
  | { kind: 'PREFIX'; prefix: string }
  | { kind: 'PATTERN'; patternId: string; codes: readonly string[] }

export type DocumentDiagnosticImplementationStatus = 'IMPLEMENTED' | 'DEFERRED_BY_SPEC' | 'PLANNED'
export type DocumentDiagnosticRuntimeClosureStatus = 'CLOSED' | 'PARTIAL' | 'UNVERIFIED' | 'DEFERRED'

/**
 * §4 — the FAMILY-level interaction authority mode (distinct from
 * `presentation.interactionMode`, which is the legacy Drawer/overlay
 * projection mode). `NONE` — no interactive target (a DEFERRED family whose
 * producer does not exist); `SINGLE_TARGET` — one canonical target;
 * `ORDINARY_MULTI_TARGET` — N independent occurrences (cursor / 1-N);
 * `TARGET_GROUP` — ONE fact carried by N co-equal members (ONE row).
 */
export type DocumentDiagnosticInteractionAuthorityMode =
  | 'NONE'
  | 'SINGLE_TARGET'
  | 'ORDINARY_MULTI_TARGET'
  | 'TARGET_GROUP'

/**
 * §4/§7 — the ONE presentation severity authority. Internal `info` maps to the
 * user-visible `hint`; error/warning map to themselves. No UI surface may show a
 * 4th level. `resolvePresentationSeverity` is the historical alias of the SAME
 * function (a single authority, two names).
 */
export function resolveDocumentDiagnosticPresentationSeverity(
  internalSeverity: 'error' | 'warning' | 'info',
): DocumentDiagnosticPresentationSeverity {
  if (internalSeverity === 'error') return 'error'
  if (internalSeverity === 'warning') return 'warning'
  return 'hint'
}

/** §4/§7 — back-compat alias of `resolveDocumentDiagnosticPresentationSeverity`. */
export const resolvePresentationSeverity = resolveDocumentDiagnosticPresentationSeverity

export const DOCUMENT_DIAGNOSTIC_AREAS: readonly DocumentDiagnosticArea[] = [
  'document-state',
  'document-completeness',
  'document-format',
  'heading',
  'figure',
  'table',
  'code',
  'formula',
  'caption-numbering',
  'link-anchor',
  'cross-reference',
]

/**
 * VNext §4/§41 — the ONE active-visual MODE authority.
 *
 * `text-tight-single-target` — the default: a click activates the ONE canonical
 * target of the diagnostic (the existing heading emphasis).
 *
 * `text-tight-multi-target` — a DOCUMENT-COMPLETENESS rule whose location is a
 * `multi-target` heading list: ONE click activates EVERY heading target with an
 * INDEPENDENT text-tight fill (1 diagnostic → N targets → 1 lease → N fills).
 * It is NEVER a single merged rectangle and never N separate transactions.
 */
export type DocumentDiagnosticActiveVisualMode =
  | 'text-tight-single-target'
  | 'text-tight-multi-target'
  /** V1 — ONE group owner activating N co-equal heading members simultaneously. */
  | 'text-tight-target-group'

/** VNext §9 — the UI presentation axis (how the Drawer / body render the item). */
export interface DocumentDiagnosticRulePresentation {
  /** §11 — paint the short reason chip on the target block/heading. */
  reasonChip: boolean
  /** §9 — a passive (non-active) marker may be painted for this rule. */
  passiveVisual: boolean
  /** §9 — the rule supports an ACTIVE locate visual on first click. */
  activeVisual: boolean
  /** §4 — how the ACTIVE visual covers the rule's canonical target set. */
  activeVisualMode: DocumentDiagnosticActiveVisualMode
  /**
   * Target Group V1 §6/§11 — the interaction authority mode.
   *   single     — ONE target, repeated click toggles.
   *   occurrence — N independent occurrences (cursor / switch / 1-N).
   *   group      — ONE fact with N members (no cursor, repeated click toggles).
   */
  interactionMode: DocumentDiagnosticInteractionMode
  /**
   * Target Group V1 §6/§8 — how the Drawer flattens this rule.
   *   single-row       — exactly ONE row (target-group AND ordinary rules).
   *   occurrence-rows  — one row per occurrence target (multi-target).
   */
  drawerProjectionMode: DocumentDiagnosticDrawerProjectionMode
}

export type DocumentDiagnosticInteractionMode = 'single' | 'occurrence' | 'group'
export type DocumentDiagnosticDrawerProjectionMode = 'single-row' | 'occurrence-rows'

export interface DocumentDiagnosticRuleMeta {
  ruleId: string
  category: DocumentDiagnosticCategory
  locationStrategy: DiagnosticLocationStrategy
  /** §9/§32 — WHO owns the problem. Every rule in this registry is `document`. */
  domain: DiagnosticDomain
  /** §9/§30 — the 10-way INTERNAL area (never a Drawer tab). */
  area: DocumentDiagnosticArea
  /** §10/§11 — WHERE the problem acts; the reason-chip default derives from it. */
  scope: DocumentDiagnosticScope
  presentation: DocumentDiagnosticRulePresentation

  // ── §4 — the capability metadata axes that are NOT in `presentation` ───────
  /** §4 — the authority token proving the family's stable identity. */
  stableIdentityAuthority: string
  /** §4 — the dynamic-refresh authority token (null ⇒ not dynamically refreshable). */
  dynamicRefreshAuthority: string | null
  /** §4 — the suppression authority token (null ⇒ never suppressed). */
  suppressionAuthority: string | null
  /** §4 — the family-level interaction authority mode. */
  interactionMode: DocumentDiagnosticInteractionAuthorityMode

  // ── Capability Matrix V1 §2 — the honest capability record ─────────────────
  /** §2/§3 — the stable RULE FAMILY id (several runtime codes may share it). */
  familyId: string
  /** §2/§3 — how the family's runtime diagnostic codes resolve. */
  runtimeCodePolicy: DocumentDiagnosticRuntimeCodePolicy
  /** §2 — the capability category axis. */
  capabilityCategory: DocumentDiagnosticCapabilityCategory
  /** §0.3/§0.4 — validation state vs content violation. */
  diagnosticKind: DocumentDiagnosticKind
  /** §2/§4 — internal severity (`info` stays internal). */
  internalSeverity: 'error' | 'warning' | 'info'
  /** §4 — true when the severity depends on the heading warning preference. */
  configurableSeverity: boolean
  /** §2/§4 — the user-visible severity (info → hint). */
  presentationSeverity: DocumentDiagnosticPresentationSeverity
  /** §12 — the reason-chip policy token. */
  reasonChipPolicy: string
  /** §12 — the presentation kind token (real project concepts). */
  presentationKind: string
  suppressionGroup?: string
  suppressionParentFamilyId?: string
  /** §2 — the producer authority that emits the family's codes. */
  producerAuthority: string
  /** §2 — IMPLEMENTED / DEFERRED_BY_SPEC / PLANNED. */
  implementationStatus: DocumentDiagnosticImplementationStatus
  /** §13 — CLOSED / PARTIAL / UNVERIFIED. */
  runtimeClosureStatus: DocumentDiagnosticRuntimeClosureStatus
  /** §0.1 — whether the family is a user-visible diagnostic type. */
  userVisible: boolean
  /**
   * B1 §B1-01/B1-04 — whether the family's codes participate in a DEFAULT
   * recompute. `false` means the producer exists but the rule is opt-in and
   * MUST NOT be counted as runtime-reachable by default (e.g. CB008's long-line
   * threshold, CB010's duplicate of CODE_MISSING_LANGUAGE).
   */
  defaultEnabled: boolean
  /**
   * B1 §B1-01 — runtime codes that are registered but PROVABLY unreachable even
   * with the producer wired (e.g. a code short-circuited by an earlier terminal
   * state). They are excluded from `runtimeReachableCodes`, never from the
   * registry.
   */
  knownUnreachableRuntimeCodes?: readonly string[]
  /** B1 §B1-01/B1-04 — machine token explaining default-disabled / unreachable. */
  runtimeAvailabilityReason?: string
}

/** area → scope default (§11: scope=document ⇒ reasonChip=false). */
const AREA_DEFAULT_SCOPE: Readonly<Record<DocumentDiagnosticArea, DocumentDiagnosticScope>> = {
  'document-state': 'document',
  'document-completeness': 'document',
  'document-format': 'block',
  heading: 'heading',
  figure: 'object',
  table: 'object',
  code: 'object',
  formula: 'object',
  'caption-numbering': 'object',
  'link-anchor': 'inline',
  'cross-reference': 'inline',
}

/** legacy consumer category → internal area default. */
const CATEGORY_DEFAULT_AREA: Readonly<Record<DocumentDiagnosticCategory, DocumentDiagnosticArea>> = {
  document: 'document-state',
  heading: 'heading',
  figure: 'figure',
  table: 'table',
  code: 'code',
  formula: 'formula',
  link: 'link-anchor',
}

/** legacy consumer category → capability category default. */
const CATEGORY_DEFAULT_CAPABILITY: Readonly<Record<DocumentDiagnosticCategory, DocumentDiagnosticCapabilityCategory>> = {
  document: 'document',
  heading: 'heading',
  figure: 'figure',
  table: 'table',
  code: 'code',
  formula: 'formula',
  link: 'link',
}

/**
 * §2/§4 — the internal severity each family's codes carry, MIRRORING the ONE
 * runtime authority `resolveDocumentDiagnosticSeverity` (which lives in the
 * producer module; importing it here would create a cyclic module init with a
 * TDZ hazard). The capability test asserts this table agrees with that authority
 * at both warning levels, so drift is a hard-gate failure.
 */
const INTERNAL_SEVERITY_BY_RULE_ID: Readonly<Record<string, 'error' | 'warning' | 'info'>> = {
  HEADING_LEVEL_GAP: 'warning',
  HEADING_REDUNDANT_BOLD: 'info',
  HEADING_EMPTY_TEXT: 'warning',
  STRICT_SINGLE_H1_NO_H1: 'error',
  STRICT_SINGLE_H1_MULTIPLE_H1: 'error',
  FORMULA_DUPLICATE_VISIBLE_TAG: 'error',
  HEADING_DUPLICATE_IDENTITY: 'error',
  HEADING_NUMBER_SEQUENCE_INVALID: 'warning',
  FIGURE_BLOCK_STRUCTURE_INVALID: 'error',
  FIGURE_IN_HEADING: 'error',
  FIGURE_SYNTAX_IN_HEADING: 'error',
  FIGURE_UNCLOSED_DESTINATION: 'error',
  FIGURE_UNCLOSED_ALT: 'error',
  FIGURE_MALFORMED_SYNTAX: 'error',
  FIGURE_INVALID_DESTINATION: 'error',
  FIGURE_EMPTY_SOURCE: 'error',
  FIGURE_MULTIPLE_SAME_BLOCK: 'error',
  FIGURE_TEXT_MIXED: 'warning',
  FIGURE_IN_LIST: 'error',
  FIGURE_IN_QUOTE: 'error',
  FIGURE_IN_TABLE: 'error',
  FIGURE_INLINE_FORMAT: 'warning',
  TABLE_BLOCK_STRUCTURE_INVALID: 'error',
  FORMULA_BLOCK_STRUCTURE_INVALID: 'error',
  HEADING_AUTO_NUMBER_CONFLICT: 'error',
  // R09 — unified heading-number rules (mirrors resolveDocumentDiagnosticSeverity).
  HEADING_DOUBLE_NUMBER_PREFIX: 'error',
  HEADING_NUMBER_MISMATCH: 'error',
  HEADING_NUMBER_MISSING: 'warning',
  HEADING_NUMBER_ORDER_ANOMALY: 'error',
  HEADING_NUMBER_FORMAT_INCONSISTENT: 'warning',
  HEADING_NUMBER_OWNERSHIP_CONFLICT: 'warning',
  // R10 — source caption lifecycle (mirrors resolveDocumentDiagnosticSeverity).
  OBJECT_NUMBER_CHAPTER_MISMATCH: 'error',
  OBJECT_SOURCE_RENDER_CONFLICT: 'error',
  OBJECT_DUPLICATE_CAPTION: 'warning',
  OBJECT_NUMBER_SCOPE_MISSING_LEVEL: 'warning',
  FIGURE_CAPTION_UNMANAGED: 'warning',
  TABLE_CAPTION_UNMANAGED: 'warning',
  CODE_CAPTION_UNMANAGED: 'warning',
  FORMULA_CAPTION_UNMANAGED: 'warning',
  FIGURE_LOCAL_IMAGE_MISSING: 'warning',
  FIGURE_IMAGE_FORMAT_UNSUPPORTED: 'warning',
  EXCESSIVE_INTERNAL_BLANK_LINES: 'warning',
  DOCUMENT_EMPTY: 'info',
  DOCUMENT_INACTIVE: 'info',
  DOCUMENT_SOURCE_UNAVAILABLE: 'info',
  DOCUMENT_HEADING_ONLY_NO_BODY: 'info',
  DOCUMENT_HEADINGS_ONLY_NO_BODY: 'info',
  SECTION_EMPTY: 'info',
  SECTION_ONLY_SUBHEADINGS: 'info',
  CODE_EMPTY_BLOCK: 'info',
  // Code Block V4 — MIRRORS `resolveDocumentDiagnosticSeverity` (warning/hint→info).
  CB001: 'warning',
  CB002: 'warning',
  CB003: 'info',
  CB004: 'info',
  CB005: 'info',
  CB006: 'warning',
  CB007: 'info',
  CB008: 'info',
  CB009: 'info',
  CB010: 'info',
  CB101: 'warning',
  CB102: 'warning',
  CB103: 'warning',
  CB104: 'warning',
  CB105: 'info',
  TABLE_EMPTY_CONTENT: 'info',
  TABLE_COLUMN_COUNT_MISMATCH: 'warning',
  TABLE_ALIGNMENT_INVALID: 'warning',
  LIST_INDENTATION_INVALID: 'warning',
  FORMULA_SOURCE_LENGTH_EXCEEDING: 'warning',
  FORMULA_SOURCE_LINE_TOO_LONG: 'warning',
  FORMULA_RENDER_WIDTH_OVERFLOW: 'warning',
  FORMULA_LATEX_RENDER_FAILED: 'error',
  FORMULA_EMPTY_CONTENT: 'info',
  BLOCKQUOTE_EMPTY: 'info',
  LATENT_ATX_HEADING_MARKER: 'info',
  STRICT_FIRST_H1_POSITION: 'warning',
  // TRAE V3 — Source Syntax / Footnote / Reference-link / Front Matter / Table
  // header / Empty link integrity families.
  CODE_FENCE_UNCLOSED: 'error',
  FORMULA_BLOCK_UNCLOSED: 'error',
  FOOTNOTE_REFERENCE_TARGET_MISSING: 'warning',
  FOOTNOTE_DEFINITION_DUPLICATE: 'error',
  FOOTNOTE_DEFINITION_UNUSED: 'info',
  FOOTNOTE_DEFINITION_EMPTY: 'info',
  LINK_REFERENCE_DEFINITION_MISSING: 'warning',
  LINK_REFERENCE_DEFINITION_DUPLICATE: 'warning',
  FRONTMATTER_UNCLOSED: 'error',
  FRONTMATTER_MALFORMED: 'warning',
  TABLE_HEADER_EMPTY: 'info',
  TABLE_HEADER_DUPLICATE: 'warning',
  LINK_TEXT_EMPTY: 'info',
  LINK_TARGET_EMPTY: 'warning',
}

/** §2/§4 — rule ids whose severity can be elevated. */
const CONFIGURABLE_SEVERITY_RULE_IDS: ReadonlySet<string> = new Set([
  'HEADING_LEVEL_GAP',
  'HEADING_EMPTY_TEXT',
  'LATENT_ATX_HEADING_MARKER',
])

/** §12 — derive the presentation-kind token from the real project concepts. */
function derivePresentationKind(
  locationStrategy: DiagnosticLocationStrategy,
  area: DocumentDiagnosticArea,
  scope: DocumentDiagnosticScope,
  reasonChip: boolean,
): string {
  if (locationStrategy === 'target-group') return 'target-group'
  // TRAE V4 §11 — the source-syntax family owns ONE shared presentation kind.
  if (locationStrategy === 'source-syntax-opener') return 'source-syntax-error'
  if (area === 'document-format') return 'blank-space-warning'
  if (locationStrategy === 'document-end') return 'synthetic-eof'
  if (scope === 'document') return 'none'
  if (area === 'document-completeness' && scope === 'heading') return 'heading-visible-label'
  // Phase G — a caption projection carries its OWN presentation carrier
  // (the `caption-slot` visual kind) rather than a generic reason chip.
  if (locationStrategy === 'caption-projection') return 'caption-slot'
  if (reasonChip) return 'reason-chip'
  return 'block-fill'
}

/** §4 — the stable-identity authority token each location strategy proves. */
const STABLE_IDENTITY_AUTHORITY_BY_LOCATION: Readonly<Record<DiagnosticLocationStrategy, string>> = {
  'canonical-node': 'heading-stable-identity',
  'source-range': 'source-range-identity',
  'document-start': 'document-boundary',
  'document-end': 'document-boundary',
  'block-node': 'block-identity',
  'multi-target': 'multi-target-identity',
  'target-group': 'target-group-identity',
  'source-block': 'owning-block-identity',
  'figure-occurrence': 'figure-occurrence-identity',
  'caption-projection': 'caption-projection-identity',
  'source-syntax-opener': 'source-syntax-opener-identity',
}

/** §4 — the dynamic-refresh authority token of an implemented family. */
const DYNAMIC_REFRESH_AUTHORITY = 'runtime-recompute'

/** §4 — derive the family-level interaction authority mode. */
function deriveInteractionAuthorityMode(
  locationStrategy: DiagnosticLocationStrategy,
  implementationStatus: DocumentDiagnosticImplementationStatus,
): DocumentDiagnosticInteractionAuthorityMode {
  if (implementationStatus === 'DEFERRED_BY_SPEC' || implementationStatus === 'PLANNED') return 'NONE'
  if (locationStrategy === 'target-group') return 'TARGET_GROUP'
  if (locationStrategy === 'multi-target') return 'ORDINARY_MULTI_TARGET'
  return 'SINGLE_TARGET'
}

/** §12 — derive the suppression authority token (parent wins over group). */
function deriveSuppressionAuthority(
  suppressionParentFamilyId: string | undefined,
  suppressionGroup: string | undefined,
): string | null {
  if (suppressionParentFamilyId) return `parent:${suppressionParentFamilyId}`
  return suppressionGroup ?? null
}

/** The capability-only extras accepted by the ONE rule() builder. */
interface DocumentDiagnosticRuleCapabilityExtra {
  familyId?: string
  runtimeCodePolicy?: DocumentDiagnosticRuntimeCodePolicy
  capabilityCategory?: DocumentDiagnosticCapabilityCategory
  diagnosticKind?: DocumentDiagnosticKind
  internalSeverity?: 'error' | 'warning' | 'info'
  configurableSeverity?: boolean
  reasonChipPolicy?: string
  presentationKind?: string
  suppressionGroup?: string
  suppressionParentFamilyId?: string
  producerAuthority?: string
  implementationStatus?: DocumentDiagnosticImplementationStatus
  runtimeClosureStatus?: DocumentDiagnosticRuntimeClosureStatus
  userVisible?: boolean
  defaultEnabled?: boolean
  knownUnreachableRuntimeCodes?: readonly string[]
  runtimeAvailabilityReason?: string
}

/**
 * §9 — build ONE rule meta entry. Defaults are DERIVED (area → scope →
 * reasonChip) so every registered rule is complete by construction: a rule can
 * never be registered without domain / area / scope / presentation metadata
 * (Hard Gate `DOCUMENT_RULE_WITHOUT_*_COUNT=0`).
 */
function rule(
  ruleId: string,
  category: DocumentDiagnosticCategory,
  locationStrategy: DiagnosticLocationStrategy,
  extra: {
    area?: DocumentDiagnosticArea
    scope?: DocumentDiagnosticScope
    reasonChip?: boolean
    passiveVisual?: boolean
    activeVisual?: boolean
    activeVisualMode?: DocumentDiagnosticActiveVisualMode
    interactionMode?: DocumentDiagnosticInteractionMode
    drawerProjectionMode?: DocumentDiagnosticDrawerProjectionMode
  } & DocumentDiagnosticRuleCapabilityExtra = {},
): DocumentDiagnosticRuleMeta {
  const area = extra.area ?? CATEGORY_DEFAULT_AREA[category]
  const scope = extra.scope ?? AREA_DEFAULT_SCOPE[area]
  // Target Group V1 §6 — the mode is DERIVED from the location strategy so a rule
  // can never register a contradictory interaction / projection mode.
  const interactionMode = extra.interactionMode
    ?? (locationStrategy === 'target-group' ? 'group' : locationStrategy === 'multi-target' ? 'occurrence' : 'single')
  const drawerProjectionMode = extra.drawerProjectionMode
    ?? (locationStrategy === 'multi-target' ? 'occurrence-rows' : 'single-row')
  const reasonChip = extra.reasonChip ?? scope !== 'document'
  const presentation: DocumentDiagnosticRulePresentation = {
    // §11 — the DEFAULT is scope-driven; a rule may still override explicitly.
    reasonChip,
    passiveVisual: extra.passiveVisual ?? true,
    activeVisual: extra.activeVisual ?? true,
    activeVisualMode: extra.activeVisualMode
      ?? (locationStrategy === 'target-group' ? 'text-tight-target-group' : 'text-tight-single-target'),
    interactionMode,
    drawerProjectionMode,
  }
  const implementationStatus = extra.implementationStatus ?? 'IMPLEMENTED'
  const internalSeverity = extra.internalSeverity ?? INTERNAL_SEVERITY_BY_RULE_ID[ruleId] ?? 'warning'
  return {
    ruleId,
    category,
    locationStrategy,
    domain: 'document',
    area,
    scope,
    presentation,
    stableIdentityAuthority: STABLE_IDENTITY_AUTHORITY_BY_LOCATION[locationStrategy],
    dynamicRefreshAuthority: implementationStatus === 'IMPLEMENTED' ? DYNAMIC_REFRESH_AUTHORITY : null,
    suppressionAuthority: deriveSuppressionAuthority(extra.suppressionParentFamilyId, extra.suppressionGroup),
    interactionMode: deriveInteractionAuthorityMode(locationStrategy, implementationStatus),
    familyId: extra.familyId ?? ruleId,
    runtimeCodePolicy: extra.runtimeCodePolicy ?? { kind: 'EXACT', code: ruleId },
    capabilityCategory: extra.capabilityCategory ?? CATEGORY_DEFAULT_CAPABILITY[category],
    diagnosticKind: extra.diagnosticKind ?? 'CONTENT_DIAGNOSTIC',
    internalSeverity,
    configurableSeverity: extra.configurableSeverity ?? CONFIGURABLE_SEVERITY_RULE_IDS.has(ruleId),
    presentationSeverity: resolvePresentationSeverity(internalSeverity),
    reasonChipPolicy: extra.reasonChipPolicy ?? (reasonChip ? 'CHIP_ON_TARGET' : 'NO_CHIP'),
    presentationKind: extra.presentationKind ?? derivePresentationKind(locationStrategy, area, scope, reasonChip),
    suppressionGroup: extra.suppressionGroup,
    suppressionParentFamilyId: extra.suppressionParentFamilyId,
    producerAuthority: extra.producerAuthority ?? (implementationStatus === 'IMPLEMENTED' ? 'computeDocumentDiagnostics' : 'NONE'),
    implementationStatus,
    runtimeClosureStatus: extra.runtimeClosureStatus
      ?? (implementationStatus === 'DEFERRED_BY_SPEC' ? 'DEFERRED' : 'UNVERIFIED'),
    userVisible: extra.userVisible ?? (implementationStatus === 'IMPLEMENTED'),
    defaultEnabled: extra.defaultEnabled ?? true,
    knownUnreachableRuntimeCodes: extra.knownUnreachableRuntimeCodes,
    runtimeAvailabilityReason: extra.runtimeAvailabilityReason,
  }
}

/**
 * Real producer ruleId → category + area + scope + location strategy +
 * presentation. Keys mirror the ACTUAL codes emitted by
 * `computeDocumentDiagnostics` (never invented aliases).
 */
export const DOCUMENT_DIAGNOSTIC_RULE_REGISTRY: Record<string, DocumentDiagnosticRuleMeta> = {
  // Document-level
  DOCUMENT_INACTIVE: rule('DOCUMENT_INACTIVE', 'document', 'document-start', { area: 'document-state', diagnosticKind: 'STATE_GUARD' }),
  DOCUMENT_EMPTY: rule('DOCUMENT_EMPTY', 'document', 'document-start', { area: 'document-state', diagnosticKind: 'STATE_GUARD' }),
  DOCUMENT_SOURCE_UNAVAILABLE: rule('DOCUMENT_SOURCE_UNAVAILABLE', 'document', 'document-start', { area: 'document-state', diagnosticKind: 'STATE_GUARD' }),
  DOCUMENT_TERMINAL_NEWLINE_MISSING: rule('DOCUMENT_TERMINAL_NEWLINE_MISSING', 'document', 'document-end', { area: 'document-state' }),
  DOCUMENT_TRAILING_BLANK_LINES_EXCESSIVE: rule('DOCUMENT_TRAILING_BLANK_LINES_EXCESSIVE', 'document', 'document-end', { area: 'document-state' }),
  // Leading Blank-Line Policy V1 — the document START owns 0 extra blank lines.
  DOCUMENT_LEADING_BLANK_LINES_EXCESSIVE: rule('DOCUMENT_LEADING_BLANK_LINES_EXCESSIVE', 'document', 'document-start', { area: 'document-state' }),
  // Internal Blank-Line Policy V1 §1/§24 — 3+ consecutive blank lines between
  // two sibling CONTENT blocks. A document-FORMAT warning, scoped to the block
  // gap (scope=block), with NO reason chip (a body-wide format warning must not
  // hang a chip on every paragraph). Its locator / active target is the NEXT
  // block, reusing the existing Warning block-tight locate visual.
  EXCESSIVE_INTERNAL_BLANK_LINES: rule('EXCESSIVE_INTERNAL_BLANK_LINES', 'document', 'source-range', {
    area: 'document-format',
    scope: 'block',
    reasonChip: false,
    passiveVisual: false,
    activeVisual: true,
  }),
  // V1 — 单标题无正文 Hint：the target is the UNIQUE canonical heading (never
  // EOF / blank body / toolbar / drawer), so its strategy is `canonical-node`
  // with a `source-range` fallback when the frame carries no stable identity.
  // §7 — the document-completeness suppression cluster: a fully bodyless
  // document suppresses BOTH section hints below (they would only repeat the
  // same root cause).
  DOCUMENT_HEADING_ONLY_NO_BODY: rule('DOCUMENT_HEADING_ONLY_NO_BODY', 'document', 'canonical-node', {
    area: 'document-completeness', suppressionGroup: 'section-completeness',
  }),
  // VNext §12/§13 / Target Group V1 §4/§6 — 多标题无正文 Hint（与上面严格互斥）。
  // It is a TARGET GROUP: ONE document-level fact carried by EVERY canonical
  // heading. ONE diagnostic / ONE Drawer row / ONE interaction / ONE lease with
  // N co-equal heading members — never an occurrence list (`1/N`).
  DOCUMENT_HEADINGS_ONLY_NO_BODY: rule('DOCUMENT_HEADINGS_ONLY_NO_BODY', 'document', 'target-group', {
    area: 'document-completeness', suppressionGroup: 'section-completeness',
  }),
  STRICT_SINGLE_H1_NO_H1: rule('STRICT_SINGLE_H1_NO_H1', 'document', 'document-start', { area: 'document-state' }),
  // §10/§11 — the MULTIPLE-H1 violation ACTS ON the offending H1 (its reason
  // chip is painted on that heading, the frozen V5.14-R5 contract), so its
  // scope is `heading`, not `document`, even though the RULE is document-level.
  STRICT_SINGLE_H1_MULTIPLE_H1: rule('STRICT_SINGLE_H1_MULTIPLE_H1', 'document', 'multi-target', { area: 'document-state', scope: 'heading' }),
  // Source syntax
  LATENT_ATX_HEADING_MARKER: rule('LATENT_ATX_HEADING_MARKER', 'heading', 'source-range', {
    familyId: 'LATENT_ATX_HEADING_MARKER',
    capabilityCategory: 'heading',
    // §3 — the runtime emits `LATENT_ATX_HEADING_MARKER_LEVEL_n`; the PREFIX
    // policy keeps LEVEL_n from ever becoming an infinite family set.
    runtimeCodePolicy: { kind: 'PREFIX', prefix: 'LATENT_ATX_HEADING_MARKER' },
  }),
  // §2/§3/§0.4 — the STRICT_FIRST_H1 family: ONE family, 7 explicitly listed
  // runtime codes. The family DEFAULT kind is CONTENT_DIAGNOSTIC (the 5
  // LEADING_* structural violations); the two validation states
  // (DOCUMENT_EMPTY / SOURCE_UNAVAILABLE) are overridden to STATE_GUARD by the
  // per-code authority `resolveDiagnosticKind`.
  STRICT_FIRST_H1_POSITION: rule('STRICT_FIRST_H1_POSITION', 'document', 'canonical-node', {
    area: 'document-state',
    scope: 'heading',
    familyId: 'STRICT_FIRST_H1',
    runtimeCodePolicy: {
      kind: 'PATTERN',
      patternId: 'STRICT_FIRST_H1',
      codes: [
        'STRICT_FIRST_H1_LEADING_PARAGRAPH',
        'STRICT_FIRST_H1_LEADING_EMPTY_LINE',
        'STRICT_FIRST_H1_LEADING_EMPTY_BLOCK',
        'STRICT_FIRST_H1_LEADING_OTHER_HEADING',
        'STRICT_FIRST_H1_LEADING_OTHER_BLOCK',
        'STRICT_FIRST_H1_DOCUMENT_EMPTY',
        'STRICT_FIRST_H1_SOURCE_UNAVAILABLE',
      ],
    },
    knownUnreachableRuntimeCodes: ['STRICT_FIRST_H1_DOCUMENT_EMPTY'],
    runtimeAvailabilityReason: 'EMPTY_DOCUMENT_TERMINAL_SHORT_CIRCUIT',
  }),
  // Heading structure
  HEADING_LEVEL_GAP: rule('HEADING_LEVEL_GAP', 'heading', 'canonical-node'),
  HEADING_REDUNDANT_BOLD: rule('HEADING_REDUNDANT_BOLD', 'heading', 'canonical-node'),
  HEADING_EMPTY_TEXT: rule('HEADING_EMPTY_TEXT', 'heading', 'canonical-node'),
  HEADING_DUPLICATE_TEXT: rule('HEADING_DUPLICATE_TEXT', 'heading', 'multi-target'),
  HEADING_DUPLICATE_IDENTITY: rule('HEADING_DUPLICATE_IDENTITY', 'heading', 'canonical-node'),
  // B2b — the canonical effective display path skips/repeats a number at its depth.
  HEADING_NUMBER_SEQUENCE_INVALID: rule('HEADING_NUMBER_SEQUENCE_INVALID', 'heading', 'canonical-node', {
    area: 'heading', capabilityCategory: 'heading', scope: 'heading',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  // VNext §16/§17 — section completeness (heading-scoped hints).
  // §7 — Section Completeness is a CHILD of Document Completeness: when the
  // WHOLE document is bodyless the document-level hint owns the fact and these
  // two are suppressed (never a duplicate root cause). SECTION_EMPTY and
  // SECTION_ONLY_SUBHEADINGS are mutually exclusive per heading by construction.
  SECTION_EMPTY: rule('SECTION_EMPTY', 'heading', 'canonical-node', {
    area: 'document-completeness', scope: 'heading', reasonChip: true,
    suppressionGroup: 'section-completeness',
    suppressionParentFamilyId: 'DOCUMENT_HEADINGS_ONLY_NO_BODY',
    runtimeClosureStatus: 'PARTIAL',
  }),
  SECTION_ONLY_SUBHEADINGS: rule('SECTION_ONLY_SUBHEADINGS', 'heading', 'canonical-node', {
    area: 'document-completeness', scope: 'heading', reasonChip: true,
    suppressionGroup: 'section-completeness',
    suppressionParentFamilyId: 'DOCUMENT_HEADINGS_ONLY_NO_BODY',
    runtimeClosureStatus: 'PARTIAL',
  }),
  // VNext §24 — user manual numbering while automatic numbering is ON.
  HEADING_MANUAL_NUMBER_PREFIX: rule('HEADING_MANUAL_NUMBER_PREFIX', 'heading', 'canonical-node', { area: 'caption-numbering', scope: 'heading' }),
  // Heading Auto-Number Conflict V1 §1/§26 — the heading's auto numbering is
  // EFFECTIVE and the Markdown source already carries a confirmed manual prefix.
  // A heading-scoped ERROR: the target is the canonical heading BLOCK (never the
  // manual prefix substring, never the generated numbering span), the ACTIVE
  // visual consumes the stable VISIBLE_HEADING_LABEL coverage (`一、1.1 小节`),
  // and the reason chip follows the existing heading-Error policy.
  HEADING_AUTO_NUMBER_CONFLICT: rule('HEADING_AUTO_NUMBER_CONFLICT', 'heading', 'canonical-node', {
    area: 'caption-numbering',
    scope: 'heading',
    reasonChip: true,
    activeVisualMode: 'text-tight-single-target',
  }),
  // R09 — the six unified persistence rules. Same heading scope / visual contract
  // as HEADING_AUTO_NUMBER_CONFLICT; each has its own rule id + name.
  HEADING_DOUBLE_NUMBER_PREFIX: rule('HEADING_DOUBLE_NUMBER_PREFIX', 'heading', 'canonical-node', {
    area: 'caption-numbering', scope: 'heading', reasonChip: true, activeVisualMode: 'text-tight-single-target',
  }),
  HEADING_NUMBER_MISMATCH: rule('HEADING_NUMBER_MISMATCH', 'heading', 'canonical-node', {
    area: 'caption-numbering', scope: 'heading', reasonChip: true, activeVisualMode: 'text-tight-single-target',
  }),
  HEADING_NUMBER_MISSING: rule('HEADING_NUMBER_MISSING', 'heading', 'canonical-node', {
    area: 'caption-numbering', scope: 'heading',
  }),
  HEADING_NUMBER_ORDER_ANOMALY: rule('HEADING_NUMBER_ORDER_ANOMALY', 'heading', 'canonical-node', {
    area: 'caption-numbering', scope: 'heading', reasonChip: true, activeVisualMode: 'text-tight-single-target',
  }),
  HEADING_NUMBER_FORMAT_INCONSISTENT: rule('HEADING_NUMBER_FORMAT_INCONSISTENT', 'heading', 'canonical-node', {
    area: 'caption-numbering', scope: 'heading',
  }),
  HEADING_NUMBER_OWNERSHIP_CONFLICT: rule('HEADING_NUMBER_OWNERSHIP_CONFLICT', 'heading', 'canonical-node', {
    area: 'caption-numbering', scope: 'heading',
  }),
  ...Object.fromEntries(linkRules.map(({ code, severity }) => [code, rule(code, 'link', 'source-range', {
    area: 'caption-numbering', scope: 'object', internalSeverity: severity,
  })])),
  // R10 — figure/table/code/formula caption source lifecycle. Object-scoped
  // source-range locators (the caption line), same area as the number rules.
  OBJECT_NUMBER_CHAPTER_MISMATCH: rule('OBJECT_NUMBER_CHAPTER_MISMATCH', 'figure', 'source-range', {
    area: 'caption-numbering', scope: 'object',
  }),
  OBJECT_SOURCE_RENDER_CONFLICT: rule('OBJECT_SOURCE_RENDER_CONFLICT', 'figure', 'source-range', {
    area: 'caption-numbering', scope: 'object',
  }),
  OBJECT_DUPLICATE_CAPTION: rule('OBJECT_DUPLICATE_CAPTION', 'figure', 'source-range', {
    area: 'caption-numbering', scope: 'object',
  }),
  OBJECT_NUMBER_SCOPE_MISSING_LEVEL: rule('OBJECT_NUMBER_SCOPE_MISSING_LEVEL', 'figure', 'source-range', {
    area: 'caption-numbering', scope: 'object',
  }),
  FIGURE_CAPTION_UNMANAGED: rule('FIGURE_CAPTION_UNMANAGED', 'figure', 'source-range', {
    area: 'caption-numbering', scope: 'object',
  }),
  TABLE_CAPTION_UNMANAGED: rule('TABLE_CAPTION_UNMANAGED', 'table', 'source-range', {
    area: 'caption-numbering', scope: 'object',
  }),
  CODE_CAPTION_UNMANAGED: rule('CODE_CAPTION_UNMANAGED', 'code', 'source-range', {
    area: 'caption-numbering', scope: 'object',
  }),
  FORMULA_CAPTION_UNMANAGED: rule('FORMULA_CAPTION_UNMANAGED', 'formula', 'source-range', {
    area: 'caption-numbering', scope: 'object',
  }),
  // Figure / table / code / formula / link (block node)
  FIGURE_MISSING_NAME: rule('FIGURE_MISSING_NAME', 'figure', 'figure-occurrence'),
  FIGURE_DUPLICATE_NAME: rule('FIGURE_DUPLICATE_NAME', 'figure', 'multi-target'),
  FIGURE_LOCAL_IMAGE_MISSING: rule('FIGURE_LOCAL_IMAGE_MISSING', 'figure', 'figure-occurrence'),
  // V5.15 / V1 — a structurally invalid picture block owns a BLOCK-level
  // locator: the target is the WHOLE owning block (never one image token) and
  // the rule never enters the inline occurrence / duplicate-range resolver.
  FIGURE_BLOCK_STRUCTURE_INVALID: rule('FIGURE_BLOCK_STRUCTURE_INVALID', 'figure', 'source-block'),
  // V5.15 §8.2 — ONE primary issue per owning block, each with its own real
  // name / severity. All share the block-level `source-block` locator (never the
  // inline occurrence resolver).
  FIGURE_MULTIPLE_SAME_BLOCK: rule('FIGURE_MULTIPLE_SAME_BLOCK', 'figure', 'source-block'),
  FIGURE_TEXT_MIXED: rule('FIGURE_TEXT_MIXED', 'figure', 'source-block'),
  FIGURE_IN_LIST: rule('FIGURE_IN_LIST', 'figure', 'source-block'),
  FIGURE_IN_QUOTE: rule('FIGURE_IN_QUOTE', 'figure', 'source-block'),
  FIGURE_IN_TABLE: rule('FIGURE_IN_TABLE', 'figure', 'source-block'),
  FIGURE_INLINE_FORMAT: rule('FIGURE_INLINE_FORMAT', 'figure', 'source-block'),
  // V1 — an image inside an H1–H6 heading is its own block-level structure rule
  // (higher priority than the paragraph mixed / multi classes).
  FIGURE_IN_HEADING: rule('FIGURE_IN_HEADING', 'figure', 'source-block'),
  FIGURE_SYNTAX_IN_HEADING: rule('FIGURE_SYNTAX_IN_HEADING', 'figure', 'source-block'),
  // V1 — an image token with an EMPTY destination is an independent resource
  // error, reported at the exact token (never as a structure warning).
  FIGURE_EMPTY_SOURCE: rule('FIGURE_EMPTY_SOURCE', 'figure', 'source-range', {
    area: 'figure', capabilityCategory: 'figure', scope: 'object',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  // V3 — image syntax completeness (missing `)` / `]`, malformed / invalid path).
  FIGURE_UNCLOSED_DESTINATION: rule('FIGURE_UNCLOSED_DESTINATION', 'figure', 'source-range', {
    area: 'figure', capabilityCategory: 'figure', scope: 'object',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  FIGURE_UNCLOSED_ALT: rule('FIGURE_UNCLOSED_ALT', 'figure', 'source-range', {
    area: 'figure', capabilityCategory: 'figure', scope: 'object',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  FIGURE_MALFORMED_SYNTAX: rule('FIGURE_MALFORMED_SYNTAX', 'figure', 'source-range', {
    area: 'figure', capabilityCategory: 'figure', scope: 'object',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  FIGURE_INVALID_DESTINATION: rule('FIGURE_INVALID_DESTINATION', 'figure', 'source-range', {
    area: 'figure', capabilityCategory: 'figure', scope: 'object',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  FIGURE_MANUAL_NUMBER_PREFIX: rule('FIGURE_MANUAL_NUMBER_PREFIX', 'figure', 'figure-occurrence', { area: 'caption-numbering', scope: 'object' }),
  // B2c — an image token whose destination PROVABLY points at a non-image file.
  FIGURE_IMAGE_FORMAT_UNSUPPORTED: rule('FIGURE_IMAGE_FORMAT_UNSUPPORTED', 'figure', 'source-range', {
    area: 'figure', capabilityCategory: 'figure', scope: 'object',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  TABLE_MISSING_NAME: rule('TABLE_MISSING_NAME', 'table', 'block-node'),
  TABLE_DUPLICATE_NAME: rule('TABLE_DUPLICATE_NAME', 'table', 'multi-target'),
  // VNext §18 — a table carrying a list/blockquote marker is not a standalone
  // block (proven by the source parser, never by DOM position).
  TABLE_BLOCK_STRUCTURE_INVALID: rule('TABLE_BLOCK_STRUCTURE_INVALID', 'table', 'source-range'),
  TABLE_EMPTY_CONTENT: rule('TABLE_EMPTY_CONTENT', 'table', 'source-range', { area: 'document-completeness', scope: 'object' }),
  // B2 §B2-02 — header / delimiter / body rows must expose the same cell count.
  TABLE_COLUMN_COUNT_MISMATCH: rule('TABLE_COLUMN_COUNT_MISMATCH', 'table', 'source-range', {
    area: 'table', capabilityCategory: 'table', scope: 'object',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  TABLE_ALIGNMENT_INVALID: rule('TABLE_ALIGNMENT_INVALID', 'table', 'source-range', {
    area: 'table', capabilityCategory: 'table', scope: 'object',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  // B2 §B2-03 — conservative source list-tree indentation (dedent to a level
  // that never existed). Mixed markers / non-1 ordered starts are NOT errors.
  LIST_INDENTATION_INVALID: rule('LIST_INDENTATION_INVALID', 'document', 'source-range', {
    area: 'document-format', capabilityCategory: 'document', scope: 'block',
    reasonChip: false, producerAuthority: 'computeDocumentDiagnostics',
  }),
  CODE_MISSING_NAME: rule('CODE_MISSING_NAME', 'code', 'block-node'),
  CODE_MISSING_LANGUAGE: rule('CODE_MISSING_LANGUAGE', 'code', 'block-node'),
  CODE_DUPLICATE_NAME: rule('CODE_DUPLICATE_NAME', 'code', 'multi-target'),
  // TRAE rebase — an EMPTY code block is a CANONICAL BLOCK content diagnostic with
  // EXACTLY the generic `code` / `block-node` presentation of CODE_MISSING_NAME /
  // CODE_MISSING_LANGUAGE. Detection is special; the presentation lifecycle is NOT.
  CODE_EMPTY_BLOCK: rule('CODE_EMPTY_BLOCK', 'code', 'block-node', {
    area: 'document-completeness', scope: 'object',
  }),
  // Code Block V4 (read-only lint) — ONE family per runtime code, located on the
  // SAME canonical `block:code:<ordinal>` node as CODE_MISSING_NAME / LANGUAGE.
  // The analyzer's severity is mirrored here (warning → warning, hint → info).
  CB001: rule('CB001', 'code', 'block-node', {
    area: 'code', capabilityCategory: 'code', scope: 'object', internalSeverity: 'warning',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  CB002: rule('CB002', 'code', 'block-node', {
    area: 'code', capabilityCategory: 'code', scope: 'object', internalSeverity: 'warning',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  CB003: rule('CB003', 'code', 'block-node', {
    area: 'code', capabilityCategory: 'code', scope: 'object', internalSeverity: 'info',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  CB004: rule('CB004', 'code', 'block-node', {
    area: 'code', capabilityCategory: 'code', scope: 'object', internalSeverity: 'info',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  CB005: rule('CB005', 'code', 'block-node', {
    area: 'code', capabilityCategory: 'code', scope: 'object', internalSeverity: 'info',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  CB006: rule('CB006', 'code', 'block-node', {
    area: 'code', capabilityCategory: 'code', scope: 'object', internalSeverity: 'warning',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  CB007: rule('CB007', 'code', 'block-node', {
    area: 'code', capabilityCategory: 'code', scope: 'object', internalSeverity: 'info',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  CB008: rule('CB008', 'code', 'block-node', {
    area: 'code', capabilityCategory: 'code', scope: 'object', internalSeverity: 'info',
    producerAuthority: 'computeDocumentDiagnostics',
    defaultEnabled: false,
    runtimeAvailabilityReason: 'OPT_IN_LONG_LINE_THRESHOLD',
  }),
  CB009: rule('CB009', 'code', 'block-node', {
    area: 'code', capabilityCategory: 'code', scope: 'object', internalSeverity: 'info',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  CB010: rule('CB010', 'code', 'block-node', {
    area: 'code', capabilityCategory: 'code', scope: 'object', internalSeverity: 'info',
    producerAuthority: 'computeDocumentDiagnostics',
    defaultEnabled: false,
    runtimeAvailabilityReason: 'DUPLICATE_OF_CODE_MISSING_LANGUAGE',
  }),
  CB101: rule('CB101', 'code', 'block-node', {
    area: 'code', capabilityCategory: 'code', scope: 'object', internalSeverity: 'warning',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  CB102: rule('CB102', 'code', 'block-node', {
    area: 'code', capabilityCategory: 'code', scope: 'object', internalSeverity: 'warning',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  CB103: rule('CB103', 'code', 'block-node', {
    area: 'code', capabilityCategory: 'code', scope: 'object', internalSeverity: 'warning',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  CB104: rule('CB104', 'code', 'block-node', {
    area: 'code', capabilityCategory: 'code', scope: 'object', internalSeverity: 'warning',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  CB105: rule('CB105', 'code', 'block-node', {
    area: 'code', capabilityCategory: 'code', scope: 'object', internalSeverity: 'info',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  FORMULA_DUPLICATE_VISIBLE_TAG: rule('FORMULA_DUPLICATE_VISIBLE_TAG', 'formula', 'block-node'),
  // VNext §19 — a display formula carrying a list/blockquote marker is not a
  // standalone block (the formula analogue of FIGURE_BLOCK_STRUCTURE_INVALID).
  // Located as a source-range over the WHOLE formula block: the figure
  // `source-block` locator is figure-specific and must not be reused here.
  FORMULA_BLOCK_STRUCTURE_INVALID: rule('FORMULA_BLOCK_STRUCTURE_INVALID', 'formula', 'source-range'),
  // Format Integrity V1 — source-only排版错误（空列表项 / 单行 $$ 公式），
  // 全部由一个纯文本生成器产出，位置固定在源码行。
  LIST_EMPTY_ITEM: rule('LIST_EMPTY_ITEM', 'document', 'source-range'),
  FORMULA_SINGLE_LINE_BLOCK: rule('FORMULA_SINGLE_LINE_BLOCK', 'formula', 'source-range'),
  FORMULA_EMPTY_CONTENT: rule('FORMULA_EMPTY_CONTENT', 'formula', 'source-range', { area: 'document-completeness', scope: 'object' }),
  // B2 §B2-06 — source length / single-line length are opt-in (default off).
  FORMULA_SOURCE_LENGTH_EXCEEDING: rule('FORMULA_SOURCE_LENGTH_EXCEEDING', 'formula', 'source-range', {
    area: 'formula', capabilityCategory: 'formula', scope: 'object',
    producerAuthority: 'computeDocumentDiagnostics', defaultEnabled: false,
    runtimeAvailabilityReason: 'OPT_IN_FORMULA_SOURCE_LENGTH',
  }),
  FORMULA_SOURCE_LINE_TOO_LONG: rule('FORMULA_SOURCE_LINE_TOO_LONG', 'formula', 'source-range', {
    area: 'formula', capabilityCategory: 'formula', scope: 'object',
    producerAuthority: 'computeDocumentDiagnostics', defaultEnabled: false,
    runtimeAvailabilityReason: 'OPT_IN_FORMULA_SOURCE_LINE',
  }),
  // B2 §B2-06 — rendered width / render failure only when the runtime provider
  // supplies a MEASURED / FAILED fact; absent facts stay PENDING (no diagnostic).
  FORMULA_RENDER_WIDTH_OVERFLOW: rule('FORMULA_RENDER_WIDTH_OVERFLOW', 'formula', 'block-node', {
    area: 'formula', capabilityCategory: 'formula', scope: 'object',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  FORMULA_LATEX_RENDER_FAILED: rule('FORMULA_LATEX_RENDER_FAILED', 'formula', 'block-node', {
    area: 'formula', capabilityCategory: 'formula', scope: 'object',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  BLOCKQUOTE_EMPTY: rule('BLOCKQUOTE_EMPTY', 'document', 'source-range', { area: 'document-completeness', scope: 'block' }),
  LINK_LOCAL_TARGET_MISSING: rule('LINK_LOCAL_TARGET_MISSING', 'link', 'block-node'),

  // ── TRAE V3 — Source Syntax / Footnote / Reference / Front Matter / Table /
  //    Empty-link integrity (13 IMPLEMENTED + 1 DEFERRED_BY_SPEC) ─────────────
  // Every one of these CONSUMES one of the three shared source authorities
  // (`DocumentSourceSyntaxAuthority` / `DocumentDefinitionReferenceIndex` /
  // `DocumentInlineLinkAuthority`) — no rule re-scans the whole document.
  CODE_FENCE_UNCLOSED: rule('CODE_FENCE_UNCLOSED', 'code', 'source-syntax-opener', {
    area: 'code', capabilityCategory: 'code', scope: 'source-syntax', internalSeverity: 'error',
    presentationKind: 'source-syntax-error',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  FORMULA_BLOCK_UNCLOSED: rule('FORMULA_BLOCK_UNCLOSED', 'formula', 'source-syntax-opener', {
    area: 'formula', capabilityCategory: 'formula', scope: 'source-syntax', internalSeverity: 'error',
    presentationKind: 'source-syntax-error',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  // Footnote Integrity — ONE family per fact; a duplicate-definition family
  // suppresses the same label's MISSING family (never both).
  FOOTNOTE_REFERENCE_TARGET_MISSING: rule('FOOTNOTE_REFERENCE_TARGET_MISSING', 'document', 'target-group', {
    area: 'cross-reference', capabilityCategory: 'reference', scope: 'inline', internalSeverity: 'warning',
    suppressionGroup: 'footnote-integrity', producerAuthority: 'computeDocumentDiagnostics',
  }),
  FOOTNOTE_DEFINITION_DUPLICATE: rule('FOOTNOTE_DEFINITION_DUPLICATE', 'document', 'target-group', {
    area: 'cross-reference', capabilityCategory: 'reference', scope: 'block', internalSeverity: 'error',
    suppressionGroup: 'footnote-integrity', producerAuthority: 'computeDocumentDiagnostics',
  }),
  FOOTNOTE_DEFINITION_UNUSED: rule('FOOTNOTE_DEFINITION_UNUSED', 'document', 'source-range', {
    area: 'cross-reference', capabilityCategory: 'reference', scope: 'block', internalSeverity: 'info',
    suppressionGroup: 'footnote-integrity', producerAuthority: 'computeDocumentDiagnostics',
  }),
  FOOTNOTE_DEFINITION_EMPTY: rule('FOOTNOTE_DEFINITION_EMPTY', 'document', 'source-range', {
    area: 'cross-reference', capabilityCategory: 'reference', scope: 'block', internalSeverity: 'info',
    suppressionGroup: 'footnote-integrity', producerAuthority: 'computeDocumentDiagnostics',
  }),
  // Reference-style Link Integrity — the footnote analogue, sharing the SAME index.
  LINK_REFERENCE_DEFINITION_MISSING: rule('LINK_REFERENCE_DEFINITION_MISSING', 'link', 'target-group', {
    area: 'cross-reference', capabilityCategory: 'reference', scope: 'inline', internalSeverity: 'warning',
    suppressionGroup: 'reference-link-integrity', producerAuthority: 'computeDocumentDiagnostics',
  }),
  LINK_REFERENCE_DEFINITION_DUPLICATE: rule('LINK_REFERENCE_DEFINITION_DUPLICATE', 'link', 'target-group', {
    area: 'cross-reference', capabilityCategory: 'reference', scope: 'block', internalSeverity: 'warning',
    suppressionGroup: 'reference-link-integrity', producerAuthority: 'computeDocumentDiagnostics',
  }),
  // Front Matter Integrity — UNCLOSED suppresses MALFORMED.
  FRONTMATTER_UNCLOSED: rule('FRONTMATTER_UNCLOSED', 'document', 'source-syntax-opener', {
    area: 'document-state', capabilityCategory: 'document', scope: 'source-syntax', internalSeverity: 'error',
    presentationKind: 'source-syntax-error',
    suppressionGroup: 'frontmatter-integrity', producerAuthority: 'computeDocumentDiagnostics',
  }),
  // B2 — a conservative YAML-subset validator (tab indentation / duplicate
  // top-level key / missing colon) owns MALFORMED; UNCLOSED suppresses it.
  FRONTMATTER_MALFORMED: rule('FRONTMATTER_MALFORMED', 'document', 'source-range', {
    area: 'document-state', capabilityCategory: 'document', scope: 'source-syntax', internalSeverity: 'warning',
    suppressionGroup: 'frontmatter-integrity', suppressionParentFamilyId: 'FRONTMATTER_UNCLOSED',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  TABLE_HEADER_EMPTY: rule('TABLE_HEADER_EMPTY', 'table', 'target-group', {
    area: 'table', capabilityCategory: 'table', scope: 'object', internalSeverity: 'info',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  TABLE_HEADER_DUPLICATE: rule('TABLE_HEADER_DUPLICATE', 'table', 'target-group', {
    area: 'table', capabilityCategory: 'table', scope: 'object', internalSeverity: 'warning',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  LINK_TEXT_EMPTY: rule('LINK_TEXT_EMPTY', 'link', 'source-range', {
    area: 'link-anchor', capabilityCategory: 'link', scope: 'inline', internalSeverity: 'info',
    producerAuthority: 'computeDocumentDiagnostics',
  }),
  LINK_TARGET_EMPTY: rule('LINK_TARGET_EMPTY', 'link', 'source-range', {
    area: 'link-anchor', capabilityCategory: 'link', scope: 'inline', internalSeverity: 'warning',
    producerAuthority: 'computeDocumentDiagnostics',
  }),


  // ── Caption Integrity (Phase G — spec §8/§15/§20) ──────────────────────────
  // DOM-side producer `computeCaptionIntegrityDiagnostics`. Ownership comes ONLY
  // from the canonical owner map (`getCanonicalCaptionOwnerRoot`); orphan /
  // multiple / format are derived from that authority. Locators are the caption
  // service's own `caption-projection` id. (Numbering / anchor below stay PLANNED.)
  FIGURE_ORPHAN_CAPTION: rule('FIGURE_ORPHAN_CAPTION', 'figure', 'caption-projection', {
    area: 'caption-numbering', capabilityCategory: 'figure', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'caption-integrity',
    producerAuthority: 'computeCaptionIntegrityDiagnostics',
  }),
  TABLE_ORPHAN_CAPTION: rule('TABLE_ORPHAN_CAPTION', 'table', 'caption-projection', {
    area: 'caption-numbering', capabilityCategory: 'table', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'caption-integrity',
    producerAuthority: 'computeCaptionIntegrityDiagnostics',
  }),
  CODE_ORPHAN_CAPTION: rule('CODE_ORPHAN_CAPTION', 'code', 'caption-projection', {
    area: 'caption-numbering', capabilityCategory: 'code', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'caption-integrity',
    producerAuthority: 'computeCaptionIntegrityDiagnostics',
  }),
  // MULTIPLE = ONE canonical owner owning >1 caption: ONE diagnostic per owner,
  // presented as a TARGET GROUP (ONE Drawer row / N members) — never N business
  // diagnostics.
  FIGURE_MULTIPLE_CAPTIONS: rule('FIGURE_MULTIPLE_CAPTIONS', 'figure', 'target-group', {
    area: 'caption-numbering', capabilityCategory: 'figure', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'caption-integrity',
    producerAuthority: 'computeCaptionIntegrityDiagnostics',
  }),
  TABLE_MULTIPLE_CAPTIONS: rule('TABLE_MULTIPLE_CAPTIONS', 'table', 'target-group', {
    area: 'caption-numbering', capabilityCategory: 'table', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'caption-integrity',
    producerAuthority: 'computeCaptionIntegrityDiagnostics',
  }),
  CODE_MULTIPLE_CAPTIONS: rule('CODE_MULTIPLE_CAPTIONS', 'code', 'target-group', {
    area: 'caption-numbering', capabilityCategory: 'code', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'caption-integrity',
    producerAuthority: 'computeCaptionIntegrityDiagnostics',
  }),
  FIGURE_CAPTION_FORMAT_INVALID: rule('FIGURE_CAPTION_FORMAT_INVALID', 'figure', 'caption-projection', {
    area: 'caption-numbering', capabilityCategory: 'figure', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'caption-integrity',
    producerAuthority: 'computeCaptionIntegrityDiagnostics',
  }),
  TABLE_CAPTION_FORMAT_INVALID: rule('TABLE_CAPTION_FORMAT_INVALID', 'table', 'caption-projection', {
    area: 'caption-numbering', capabilityCategory: 'table', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'caption-integrity',
    producerAuthority: 'computeCaptionIntegrityDiagnostics',
  }),
  CODE_CAPTION_FORMAT_INVALID: rule('CODE_CAPTION_FORMAT_INVALID', 'code', 'caption-projection', {
    area: 'caption-numbering', capabilityCategory: 'code', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'caption-integrity',
    producerAuthority: 'computeCaptionIntegrityDiagnostics',
  }),
  // §9 — Numbering Integrity (Phase H). The manual-prefix families ARE
  // IMPLEMENTED (table / code mirror FIGURE_MANUAL_NUMBER_PREFIX). The
  // duplicate / order / formula families are IMPLEMENTED against the ONE
  // canonical "effective number" fact provider (`objectEffectiveNumbers`,
  // wired from the caption service / formula planner) — the producer consumes
  // that snapshot and NEVER re-derives or parses a number. When the provider is
  // absent / empty every one of these rules stays SILENT (no false positive).
  FIGURE_NUMBER_DUPLICATE: rule('FIGURE_NUMBER_DUPLICATE', 'figure', 'target-group', {
    area: 'caption-numbering', capabilityCategory: 'figure', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'numbering-integrity',
  }),
  TABLE_NUMBER_DUPLICATE: rule('TABLE_NUMBER_DUPLICATE', 'table', 'target-group', {
    area: 'caption-numbering', capabilityCategory: 'table', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'numbering-integrity',
  }),
  CODE_NUMBER_DUPLICATE: rule('CODE_NUMBER_DUPLICATE', 'code', 'target-group', {
    area: 'caption-numbering', capabilityCategory: 'code', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'numbering-integrity',
  }),
  FIGURE_NUMBER_ORDER_INVALID: rule('FIGURE_NUMBER_ORDER_INVALID', 'figure', 'block-node', {
    area: 'caption-numbering', capabilityCategory: 'figure', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'numbering-integrity',
  }),
  TABLE_NUMBER_ORDER_INVALID: rule('TABLE_NUMBER_ORDER_INVALID', 'table', 'block-node', {
    area: 'caption-numbering', capabilityCategory: 'table', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'numbering-integrity',
  }),
  CODE_NUMBER_ORDER_INVALID: rule('CODE_NUMBER_ORDER_INVALID', 'code', 'block-node', {
    area: 'caption-numbering', capabilityCategory: 'code', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'numbering-integrity',
  }),
  FORMULA_NUMBER_ORDER_INVALID: rule('FORMULA_NUMBER_ORDER_INVALID', 'formula', 'block-node', {
    area: 'caption-numbering', capabilityCategory: 'formula', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'numbering-integrity',
  }),
  FORMULA_NUMBER_SECTION_MISMATCH: rule('FORMULA_NUMBER_SECTION_MISMATCH', 'formula', 'block-node', {
    area: 'caption-numbering', capabilityCategory: 'formula', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'numbering-integrity',
  }),
  TABLE_MANUAL_NUMBER_PREFIX: rule('TABLE_MANUAL_NUMBER_PREFIX', 'table', 'block-node', {
    area: 'caption-numbering', capabilityCategory: 'table', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'numbering-integrity',
  }),
  CODE_MANUAL_NUMBER_PREFIX: rule('CODE_MANUAL_NUMBER_PREFIX', 'code', 'block-node', {
    area: 'caption-numbering', capabilityCategory: 'code', scope: 'object',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'numbering-integrity',
  }),
  // §10 — Anchor Integrity (Phase I). Local anchor + collision ARE
  // IMPLEMENTED (Typora's rendered heading id is the canonical anchor
  // authority). The cross-file anchor check is DEFERRED_BY_SPEC: reading
  // another Markdown file's heading anchor index is not safe in the
  // source-only producer.
  LINK_LOCAL_ANCHOR_MISSING: rule('LINK_LOCAL_ANCHOR_MISSING', 'link', 'source-range', {
    area: 'link-anchor', capabilityCategory: 'link', scope: 'inline',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'anchor-integrity',
  }),
  LINK_LOCAL_FILE_ANCHOR_MISSING: rule('LINK_LOCAL_FILE_ANCHOR_MISSING', 'link', 'source-range', {
    area: 'link-anchor', capabilityCategory: 'link', scope: 'inline',
    implementationStatus: 'DEFERRED_BY_SPEC', suppressionGroup: 'anchor-integrity',
    producerAuthority: 'NONE',
  }),
  HEADING_ANCHOR_COLLISION: rule('HEADING_ANCHOR_COLLISION', 'heading', 'target-group', {
    area: 'link-anchor', capabilityCategory: 'heading', scope: 'heading',
    implementationStatus: 'IMPLEMENTED', suppressionGroup: 'anchor-integrity',
  }),
  // §11 — Cross-reference (Phase J) → DEFERRED_BY_SPEC (needs the canonical
  // structured reference parser; a broad Chinese-prose regex is forbidden).
  FIGURE_REFERENCE_TARGET_MISSING: rule('FIGURE_REFERENCE_TARGET_MISSING', 'figure', 'source-range', {
    area: 'cross-reference', capabilityCategory: 'reference', scope: 'inline',
    implementationStatus: 'DEFERRED_BY_SPEC', suppressionGroup: 'cross-reference',
    producerAuthority: 'NONE',
  }),
  TABLE_REFERENCE_TARGET_MISSING: rule('TABLE_REFERENCE_TARGET_MISSING', 'table', 'source-range', {
    area: 'cross-reference', capabilityCategory: 'reference', scope: 'inline',
    implementationStatus: 'DEFERRED_BY_SPEC', suppressionGroup: 'cross-reference',
    producerAuthority: 'NONE',
  }),
  FORMULA_REFERENCE_TARGET_MISSING: rule('FORMULA_REFERENCE_TARGET_MISSING', 'formula', 'source-range', {
    area: 'cross-reference', capabilityCategory: 'reference', scope: 'inline',
    implementationStatus: 'DEFERRED_BY_SPEC', suppressionGroup: 'cross-reference',
    producerAuthority: 'NONE',
  }),
}

/** §11 — the ONE scope resolver (registry + prefix aware). */
export function resolveRuleScope(code: string): DocumentDiagnosticScope | null {
  return getRuleMeta(code)?.scope ?? null
}

/** §11 — the ONE reason-chip authority for a rule code (never a code special case). */
export function resolveRuleReasonChip(code: string): boolean | null {
  return getRuleMeta(code)?.presentation.reasonChip ?? null
}

/** §4 — the ONE active-visual-mode authority for a rule code (never a code special case). */
export function resolveRuleActiveVisualMode(code: string): DocumentDiagnosticActiveVisualMode {
  return getRuleMeta(code)?.presentation.activeVisualMode ?? 'text-tight-single-target'
}

/** Target Group V1 §6/§11 — the ONE interaction-mode authority for a rule code. */
export function resolveRuleInteractionMode(code: string): DocumentDiagnosticInteractionMode {
  return getRuleMeta(code)?.presentation.interactionMode ?? 'single'
}

/** Target Group V1 §6/§8 — the ONE drawer-projection-mode authority for a rule code. */
export function resolveRuleDrawerProjectionMode(code: string): DocumentDiagnosticDrawerProjectionMode {
  return getRuleMeta(code)?.presentation.drawerProjectionMode ?? 'single-row'
}

/** Resolve registry meta by the REAL emitted code (prefix match for LATENT levels). */
export function getRuleMeta(code: string): DocumentDiagnosticRuleMeta | null {
  if (DOCUMENT_DIAGNOSTIC_RULE_REGISTRY[code]) return DOCUMENT_DIAGNOSTIC_RULE_REGISTRY[code]
  if (code.startsWith('LATENT_ATX_HEADING_MARKER')) return DOCUMENT_DIAGNOSTIC_RULE_REGISTRY.LATENT_ATX_HEADING_MARKER
  if (code.startsWith('STRICT_FIRST_H1_')) {
    // §11 — the pre-H1 lint acts ON the first H1 (its reason chip is painted on
    // that heading, the frozen V5.14-R5 contract) ⇒ scope=heading.
    return DOCUMENT_DIAGNOSTIC_RULE_REGISTRY.STRICT_FIRST_H1_POSITION
  }
  return null
}

// ── §6 — Runtime Code Resolver ─────────────────────────────
//
// EVERY runtime diagnostic code (static EXACT, the 7 STRICT_FIRST_H1 PATTERN
// codes, and the LATENT_ATX_HEADING_MARKER_LEVEL_n PREFIX family) must resolve
// back to EXACTLY ONE familyId. A level change (LEVEL_2 → LEVEL_5) never
// changes the family count because the PREFIX policy yields ONE sentinel.

/** §6 — the RESOLVED runtime codes of a family. PREFIX ⇒ ONE `<prefix>_*` sentinel. */
export function resolvedRuntimeCodesOf(meta: DocumentDiagnosticRuleMeta): string[] {
  const policy = meta.runtimeCodePolicy
  if (policy.kind === 'EXACT') return [policy.code]
  if (policy.kind === 'PATTERN') return [...policy.codes].sort()
  return [`${policy.prefix}_*`]
}

/** §6 — the STRICT_FIRST_H1 runtime codes (derived from the ONE PATTERN policy). */
export const DOCUMENT_DIAGNOSTIC_STRICT_FIRST_H1_CODES: readonly string[] = (() => {
  const policy = DOCUMENT_DIAGNOSTIC_RULE_REGISTRY.STRICT_FIRST_H1_POSITION.runtimeCodePolicy
  return policy.kind === 'PATTERN' ? policy.codes : []
})()

/** §6 — the LATENT ATX heading-marker runtime code prefix. */
export const DOCUMENT_DIAGNOSTIC_LATENT_ATX_CODE_PREFIX = 'LATENT_ATX_HEADING_MARKER'

/**
 * §6 — representative DYNAMIC runtime codes: the 7 STRICT_FIRST_H1 PATTERN
 * codes plus the LATENT ATX PER-LEVEL codes. It exists so
 * `UNRESOLVED_DYNAMIC_RUNTIME_CODE_COUNT` is a REAL gate (never vacuous).
 */
export const DOCUMENT_DIAGNOSTIC_DYNAMIC_RUNTIME_CODES: readonly string[] = [
  ...DOCUMENT_DIAGNOSTIC_STRICT_FIRST_H1_CODES,
  ...[1, 2, 3, 4, 5, 6].map(n => `${DOCUMENT_DIAGNOSTIC_LATENT_ATX_CODE_PREFIX}_LEVEL_${n}`),
]

/** §6 — the ONE runtime-code → familyId resolver (EXACT / PATTERN / PREFIX aware). */
export function resolveRuntimeCodeFamilyId(code: string): string | null {
  return getRuleMeta(code)?.familyId ?? null
}

/** §6 — the hard gate: dynamic runtime codes that do NOT resolve to a family. */
export function countUnresolvedDynamicRuntimeCodes(): number {
  return DOCUMENT_DIAGNOSTIC_DYNAMIC_RUNTIME_CODES.filter(code => resolveRuntimeCodeFamilyId(code) == null).length
}

/**
 * §0.3/§0.4 — the ONE diagnostic-KIND authority (per RESOLVED code, never per
 * family): resolves the STATE_GUARD vs CONTENT_DIAGNOSTIC split, including the
 * STRICT_FIRST_H1 family whose two validation states are guards while the five
 * LEADING_* codes are structural content violations.
 */
export const DOCUMENT_DIAGNOSTIC_STATE_GUARD_CODES: readonly string[] = [
  'DOCUMENT_INACTIVE',
  'DOCUMENT_EMPTY',
  'DOCUMENT_SOURCE_UNAVAILABLE',
  'STRICT_FIRST_H1_DOCUMENT_EMPTY',
  'STRICT_FIRST_H1_SOURCE_UNAVAILABLE',
]

export function resolveDiagnosticKind(code: string): DocumentDiagnosticKind {
  if (DOCUMENT_DIAGNOSTIC_STATE_GUARD_CODES.includes(code)) return 'STATE_GUARD'
  return getRuleMeta(code)?.diagnosticKind ?? 'CONTENT_DIAGNOSTIC'
}

/**
 * Unified Diagnostics Domain V1 §5/§9/§24 — the ONE rule-domain authority.
 *
 * EVERY rule registered here describes a problem the USER can fix by editing
 * Markdown, so the whole registry belongs to the DOCUMENT domain. Runtime
 * integrity (plugin code / state / deployment) has its own model and adapter in
 * `diagnostic-domain-v1` and never appears in this registry.
 */
export const DOCUMENT_DIAGNOSTIC_RULE_DOMAIN: DiagnosticDomain = 'document'

/** §24 — explicit code → domain map for every registered rule. */
export const DOCUMENT_DIAGNOSTIC_RULE_DOMAINS: Readonly<Record<string, DiagnosticDomain>> =
  Object.fromEntries(
    Object.keys(DOCUMENT_DIAGNOSTIC_RULE_REGISTRY).map(code => [code, DOCUMENT_DIAGNOSTIC_RULE_DOMAIN]),
  )

/**
 * §9 — the SINGLE rule-domain resolver (registry + prefix aware). Returns
 * `null` for an unregistered code (a new rule MUST register a domain).
 */
export function resolveDiagnosticDomain(code: string): DiagnosticDomain | null {
  return getRuleMeta(code) != null ? DOCUMENT_DIAGNOSTIC_RULE_DOMAIN : null
}

// ── Location Contract Audit ──────────────────────────────

export interface DiagnosticLocationContract {
  diagnosticCount: number
  locatableDiagnosticCount: number
  unlocatableDiagnosticCount: number
  /**
   * V5.12-R6 §9 — declared NON-LOCATABLE document notices (e.g. the
   * empty-document terminal `DOCUMENT_EMPTY`). These are excluded from
   * `unlocatableDiagnosticCount` by declaration, never by silent omission.
   */
  nonLocatableNoticeCount: number
  canonicalNodeLocationCount: number
  sourceRangeLocationCount: number
  /** V1 — block-level structure locators. */
  sourceBlockLocationCount: number
  /** V1 — figure occurrence locators. */
  figureOccurrenceLocationCount: number
  /** Phase G — caption projection locators. */
  captionProjectionLocationCount: number
  /** TRAE V4 §3 — source-syntax opener locators. */
  sourceSyntaxOpenerLocationCount: number
  documentStartLocationCount: number
  documentEndLocationCount: number
  blockNodeLocationCount: number
  multiTargetLocationCount: number
  /** V1 — target-group locators (ONE diagnostic / N members / ONE row). */
  targetGroupLocationCount: number
  decision: 'PASS' | 'FAIL'
}

/** A location is "present" iff non-null AND a recognized kind. */
export function hasLocatableLocation(location: DiagnosticLocation | undefined | null): boolean {
  if (!location) return false
  if (location.kind === 'canonical-node') return location.stableIdentity.trim() !== ''
  if (location.kind === 'block-node') return location.stableIdentity.trim() !== ''
  if (location.kind === 'source-range') return Number.isFinite(location.startLine)
  // V1 — a block locator is locatable when it carries a real owning block span.
  if (location.kind === 'source-block') {
    return Number.isFinite(location.startLine)
      && Number.isFinite(location.sourceStart)
      && Number.isFinite(location.sourceEnd)
      && location.sourceBlockIdentity.trim() !== ''
  }
  // V1 — an occurrence locator is locatable when its identity is verifiable.
  if (location.kind === 'figure-occurrence') {
    return Number.isFinite(location.startLine)
      && location.occurrenceIdentity.sourceBlockIdentity.trim() !== ''
  }
  // Phase G — a caption projection is locatable when it carries the caption
  // service's own stable id.
  if (location.kind === 'caption-projection') return location.captionId.trim() !== ''
  // TRAE V4 §3 — a source-syntax opener is locatable when it carries a real
  // opener identity AND a source line (the identity is never just the line).
  if (location.kind === 'source-syntax-opener') {
    return Number.isFinite(location.sourceLine) && location.openerIdentity.trim() !== ''
  }
  if (location.kind === 'multi-target') return location.targets.length > 0
  // Target Group V1 §4 — a group is locatable when its scroll anchor is locatable
  // (or it declares at least one member).
  if (location.kind === 'target-group') {
    return location.targets.length > 0 || hasLocatableLocation(location.scrollAnchor)
  }
  return true // document-start / document-end
}

/**
 * PUBLISHED = LOCATABLE. Counts every published diagnostic against its
 * `location`. Unlocatable (missing / empty locator) → FAIL.
 */
export function computeDiagnosticLocationContract(
  snapshot: DocumentDiagnosticsSnapshot | null,
): DiagnosticLocationContract {
  const diags = snapshot?.diagnostics ?? []
  let canonicalNode = 0
  let sourceRange = 0
  let sourceBlock = 0
  let figureOccurrence = 0
  let captionProjection = 0
  let sourceSyntaxOpener = 0
  let documentStart = 0
  let documentEnd = 0
  let blockNode = 0
  let multiTarget = 0
  let targetGroup = 0
  let locatable = 0
  let nonLocatableNotice = 0
  for (const d of diags) {
    if (!hasLocatableLocation(d.location)) {
      // V5.12-R6 §9 — a DECLARED non-locatable notice (empty-document terminal
      // state) is intentional, never a PUBLISHED = LOCATABLE violation.
      if (d.nonLocatableNotice === true) nonLocatableNotice++
      continue
    }
    locatable++
    switch (d.location!.kind) {
      case 'canonical-node': canonicalNode++; break
      case 'source-range': sourceRange++; break
      case 'source-block': sourceBlock++; break
      case 'figure-occurrence': figureOccurrence++; break
      case 'caption-projection': captionProjection++; break
      case 'source-syntax-opener': sourceSyntaxOpener++; break
      case 'document-start': documentStart++; break
      case 'document-end': documentEnd++; break
      case 'block-node': blockNode++; break
      case 'multi-target': multiTarget++; break
      case 'target-group': targetGroup++; break
    }
  }
  const unlocatable = diags.length - locatable - nonLocatableNotice
  return {
    diagnosticCount: diags.length,
    locatableDiagnosticCount: locatable,
    unlocatableDiagnosticCount: unlocatable,
    nonLocatableNoticeCount: nonLocatableNotice,
    canonicalNodeLocationCount: canonicalNode,
    sourceRangeLocationCount: sourceRange,
    sourceBlockLocationCount: sourceBlock,
    figureOccurrenceLocationCount: figureOccurrence,
    captionProjectionLocationCount: captionProjection,
    sourceSyntaxOpenerLocationCount: sourceSyntaxOpener,
    documentStartLocationCount: documentStart,
    documentEndLocationCount: documentEnd,
    blockNodeLocationCount: blockNode,
    multiTargetLocationCount: multiTarget,
    targetGroupLocationCount: targetGroup,
    decision: unlocatable === 0 ? 'PASS' : 'FAIL',
  }
}

// ── Universal Resolver ───────────────────────────────────

export type DiagnosticLocationResolveDecision =
  | 'RESOLVED'
  | 'STALE'
  | 'TARGET_CHANGED'
  | 'UNRESOLVED'
  | 'WRONG_DOCUMENT'
  | 'NOT_FOUND'
  | 'UNSUPPORTED'

/**
 * P0 LOC — the semantic membership reference of a diagnostic the user clicked.
 *
 * A bounded refresh (`LOCATE_BOUNDED_REFRESH`) may re-issue the SAME rule with a
 * NEW diagnostic id, so an id lookup alone finishes the transaction silently and
 * the click paints nothing. Recovery therefore keys on the rule code plus the
 * canonical boundary identity of the target — never on paragraph text and never
 * on "the first diagnostic that is left".
 */
export interface LocateSuccessorReference {
  diagnosticId: string
  code: string
  targetIdentity?: string | null
  stableIdentity?: string | null
}

export interface LocateSuccessorCandidate {
  id: string
  code: string
  targetIdentity?: string | null
  stableIdentity?: string | null
}

/**
 * P0 LOC — resolve the refreshed diagnostic that is the SAME logical violation.
 *
 * Rules (deterministic, bounded):
 * 1. the exact id survived ⇒ that diagnostic;
 * 2. same rule + same NON-EMPTY canonical `targetIdentity` ⇒ that ONE candidate;
 * 3. otherwise same rule + same NON-EMPTY `stableIdentity` ⇒ that ONE candidate;
 * 4. more than one candidate at the same identity level ⇒ `null` (ambiguous);
 * 5. no candidate ⇒ `null` (the violation disappeared; the caller retires it).
 *
 * An empty identity never matches another empty identity: two identity-less
 * diagnostics must never collapse onto each other.
 */
export function resolveLocateSuccessor<
  T extends { id: string; code: string; targetIdentity?: string | null; stableIdentity?: string | null },
>(
  previous: LocateSuccessorReference,
  next: ReadonlyArray<T>,
): T | null {
  const exact = next.find(c => c.id === previous.diagnosticId)
  if (exact) return exact

  const uniqueBy = (pick: (c: T | LocateSuccessorReference) => string): T | null => {
    const key = pick(previous).trim()
    if (key === '') return null
    const matches = next.filter(c => c.code === previous.code && pick(c).trim() === key)
    return matches.length === 1 ? matches[0] : null
  }

  return uniqueBy(c => c.targetIdentity ?? '') ?? uniqueBy(c => c.stableIdentity ?? '')
}

export type DiagnosticResolveAnchor =
  | 'heading-identity'
  | 'block-identity'
  | 'source-line'
  | 'source-line-offset'
  | 'source-text-context'
  | 'resource-semantic'
  | 'document-boundary'
  /** V5.12-R5 §7 — the EXACT source occurrence (never a first-text-match). */
  | 'source-occurrence'
  /** V1 — the WHOLE owning Markdown block (structure errors). */
  | 'owning-block'
  /** V1 — ONE verified figure occurrence (image warnings). */
  | 'figure-occurrence'
  /** V1 — the owning source block used because the image DOM is absent. */
  | 'source-block-fallback'
  /** Phase G — the live caption projection resolved by the caption service id. */
  | 'caption-projection'
  /** Anchor Integrity — the rendered inline `<a href="#anchor">` of a local link. */
  | 'link-anchor'
  /** TRAE V4 §6 — a source-syntax opener projected through the canonical `data-line`. */
  | 'source-syntax-opener'
  /** BLANK-GAP LOCATOR RECOVERY — the NEXT content boundary of an internal gap. */
  | 'blank-gap-boundary'

/**
 * V5.12-R5 §7 — the resolver's OWN output for a source occurrence. It must be
 * derived from the actual matched source block + token, never copied from the
 * diagnostic's expected metadata.
 */
export interface ResolvedSourceOccurrenceHint {
  element: HTMLElement
  /** Stable identity of the owning block (e.g. `p#data-line-14`). */
  anchorIdentity: string
  anchorTag: string
  /** How many times the destination token occurs inside the owning block. */
  matchCountWithinAnchor: number
  /** Which of those matches this occurrence IS (0-based, verified). */
  occurrenceWithinAnchor: number
  decision: 'EXACT_SOURCE_RANGE' | 'EXACT_SOURCE_LINE'
  /** Actual token text measured inside the block (never the expected value). */
  rangeText: string
  resolvedSourceStart: number | null
  resolvedSourceEnd: number | null
  resolvedSourceRangeIdentity: string | null
  resolvedOccurrenceIndex: number | null
  /** Source line the resolved block actually carries (null when unknown). */
  resolvedStartLine: number | null
  /** Source end line the resolved block actually carries (null when unknown). */
  resolvedEndLine: number | null
  /**
   * V5.12-R8 §5 — which part of the Markdown image token the resolved range
   * covers. The gate compares expected vs resolved and reports this in the
   * figure target authority audit.
   */
  resolvedRangeRole?: DiagnosticRangeRole
  /** V1 §27 — the live DOM owning-block identity the occurrence resolved in. */
  domBlockIdentity?: string | null
  /** V1 §20 — true when the image DOM was absent and the source block was used. */
  usedSourceBlockFallback?: boolean
}

/**
 * V1 §6/§27 — the Source ↔ DOM owning-block binding.
 *
 * `BOUND`      — exactly ONE live DOM block owns this source block.
 * `AMBIGUOUS`  — more than one candidate matched (never a silent first pick).
 * `MISSING`    — no candidate at all (the caller reports UNRESOLVED).
 */
export interface SourceBlockBinding {
  element: HTMLElement | null
  /** Stable DOM block identity (`dom-block:<tag>:<authority>:<value>`). */
  domBlockIdentity: string
  domTag: string
  candidateCount: number
  decision: 'BOUND' | 'AMBIGUOUS' | 'MISSING'
  /** How the binding was established (`data-line` / `runtime-id` / `text` / `ordinal`). */
  bindingAuthority: string
  // ── V2.3 §6/§9/§36 — SOURCE PROVENANCE that actually participated in
  // candidate construction. It must never be back-filled from the diagnostic's
  // expected fields (`SOURCE_PROVENANCE_SELF_ASSERTION_COUNT=0`).
  sourceBlockIdentity: string
  sourceStart: number | null
  sourceEnd: number | null
  startLine: number
  endLine: number
  sourceContainerKind: string
  /** The source-side DOM-visible semantic text (images contribute nothing). */
  sourceVisibleSemanticText: string
  // ── V2.3 §6 — the matching proof for this candidate pair.
  semanticTextMatch: boolean | 'N/A'
  containerKindMatch: boolean
  classOrdinalMatch: boolean | 'N/A'
  /**
   * V2.3 §36 — completeness of the source provenance. `decision: 'BOUND'` is
   * only valid when this is true AND the DOM target is connected; otherwise the
   * correct verdict is `REJECTED`/`MISSING`, never a proven-but-empty bind.
   */
  provenanceComplete: boolean
}

export interface DiagnosticLocationResolveResult {
  decision: DiagnosticLocationResolveDecision
  /** LIVE DOM target (canonical-node / source-range / block-node / multi-target leaf). */
  element: HTMLElement | null
  /** Document-boundary scroll action (document-start / document-end). */
  scrollAction: 'GO_TOP' | 'GO_BOTTOM' | null
  /** Effective target index within the location (multi-target cycle position). */
  targetIndex: number
  reason?: string
  /** Primary anchor used to resolve (null when nothing was tried). */
  primaryAnchor?: DiagnosticResolveAnchor | null
  /** Secondary anchor used after the primary missed (null when unused). */
  fallbackAnchor?: DiagnosticResolveAnchor | null
  /** Lowercase tag name of the resolved element (paragraph for LATENT_ATX). */
  resolvedNodeKind?: string | null
  /** Stable identity of the resolved element (data-line or canonical identity). */
  resolvedBlockIdentity?: string | null
  /** V5.12-R5 §7 — the resolver's OWN source-occurrence facts (when applicable). */
  sourceOccurrence?: ResolvedSourceOccurrenceHint | null
  /** V1 §27 — the Source ↔ DOM owning-block binding facts (source-block locator). */
  sourceBlockBinding?: SourceBlockBinding | null
  /** V1 §26 — the figure occurrence identity used by the occurrence locator. */
  figureOccurrenceIdentity?: string | null
}

export interface DiagnosticLocationResolveContext {
  documentKey: string | null
  getRoot: () => HTMLElement | null
  /**
   * V1 §21 — the CURRENT source generation. A `source-block` /
   * `figure-occurrence` location whose scan revision differs is STALE (the
   * caller refreshes the diagnostics and retries the user intent ONCE).
   */
  getSourceRevision?: () => number | null
  /** stableIdentity → live heading element (re-derived from the CURRENT frame). */
  resolveHeadingIdentity: (stableIdentity: string) => HTMLElement | null
  /** source line (0-based) → live element carrying Typora `data-line`. */
  resolveSourceLine: (line: number) => HTMLElement | null
  /** block kind + stableIdentity (`block:<kind>:<ordinal>`) → live block element. */
  resolveBlockIdentity: (blockKind: 'figure' | 'table' | 'code' | 'formula' | 'link', stableIdentity: string) => HTMLElement | null
  /**
   * V6-R2 §1 — the CANONICAL BLOCK IDENTITY BRIDGE: a LIVE block element → its
   * canonical `block:<kind>:<ordinal>` identity, computed from the CURRENT DOM
   * enumeration (NEVER copied from the expected identity). Returns null when the
   * element is not in the canonical set.
   */
  resolveCanonicalBlockIdentity?: (blockKind: 'figure' | 'table' | 'code' | 'formula' | 'link', element: HTMLElement) => string | null
  /**
   * Phase G — caption service's OWN captionId → the LIVE caption projection
   * element. The DOM-side caption-integrity locator resolves through this; the
   * resolver never guesses a caption by adjacency.
   */
  resolveCaptionProjection?: (captionId: string) => HTMLElement | null
  /**
   * Anchor Integrity — resolve a local link's INLINE mark: the live
   * `<a href="#anchor">` whose rendered fragment equals `rawDestination`.
   * The rendered DOM never carries the raw `[label](#anchor)` token, so the
   * source-occurrence authority is inapplicable here; this hook matches the
   * canonical anchor authority (href equality, occurrence-aware) instead.
   */
  resolveLinkAnchor?: (rawDestination: string, occurrenceIndex: number) => HTMLElement | null
  /**
   * Phase 7R.3.11.8B.7.2 — current Markdown source line text at a 0-based
   * index (null when unavailable / out of range). The content authority for
   * TARGET_CHANGED vs UNRESOLVED classification.
   */
  getSourceLineText?: (line: number) => string | null
  /**
   * Phase 7R.3.11.8B.7.2 — re-anchor by source text context: find the live
   * block whose normalized text equals the normalized scan-time raw text.
   * `nearLine` is a hint (prefer blocks whose data-line is closest to it).
   * This is what allows source-only diagnostics (LATENT_ATX_HEADING_MARKER)
   * to locate a plain paragraph/block without any Heading DOM.
   */
  findBlockByText?: (rawText: string, nearLine?: number) => HTMLElement | null
  /**
   * Phase 7R.3.11.8B.7.3 — resource semantic resolution: find the LIVE element
   * for a local resource diagnostic (missing image / link destination). The
   * implementation re-derives from the CURRENT frame (img src / anchor href),
   * never from a scan-time element. `kind` is 'image' | 'link'.
   */
  resolveResource?: (
    kind: 'image' | 'link',
    /** Normalized destination the diagnostic anchored on. */
    normalizedDestination: string,
    occurrenceIndex: number,
  ) => HTMLElement | null
  /**
   * Phase 7R.3.11.8B.7.3 — normalize a Markdown/DOM resource reference to the
   * SINGLE comparison identity (relative POSIX path, decoded, leading ./
   * stripped). See `normalizeResourcePath`.
   */
  normalizeResourcePath?: (raw: string) => string
  /**
   * Phase 7R.3.11.8B.7.3 — resource validity re-scan: true when the CURRENT
   * Markdown still contains the `occurrence`-th (0-based) reference to the
   * normalized destination. When absent, resource validity is treated as
   * intact (fallback = never falsely stale).
   */
  resourceDestinationPresent?: (normalizedDestination: string, occurrenceIndex: number) => boolean
  /**
   * V5.12-R5 §7 — SOURCE OCCURRENCE resolution. When the location carries an
   * exact source range (sourceStart/sourceEnd + rawLineOrdinal/
   * occurrenceWithinLine), the resolver resolves the ACTUAL source occurrence
   * (verified block ordinal + verified token ordinal) instead of falling back
   * to the first matching text. Returns null when it cannot be verified — the
   * caller then reports UNRESOLVED (never a silent first-match).
   */
  resolveSourceOccurrence?: (input: {
    startLine: number
    sourceStart: number | null
    sourceEnd: number | null
    sourceRangeIdentity: string | null
    rawText?: string
    rawLineOrdinal: number
    occurrenceWithinLine: number
    rawDestination: string | null
    canonicalDestination: string | null
    resourceKind: 'image' | 'link' | null
    expectedOccurrenceIndex: number | null
    /** V5.12-R8 §5 — which part of the image token to resolve. */
    rangeRole?: DiagnosticRangeRole
  }) => ResolvedSourceOccurrenceHint | null
  /**
   * V1 §6/§8 — Source ↔ DOM owning-block binding. Resolves the Markdown owning
   * block behind a `source-block` location into ONE live DOM block plus its
   * stable DOM block identity. Returns null when no DOM block can be verified.
   */
  resolveSourceBlock?: (input: {
    startLine: number
    endLine: number
    sourceStart: number
    sourceEnd: number
    sourceBlockIdentity: string
    sourceBlockOrdinal: number
  }) => SourceBlockBinding | null
  /**
   * V1 §10/§12/§20 — figure occurrence resolution through the owning BLOCK:
   * block binding first, then the Nth image inside that block; when the image
   * DOM is absent (broken local image) the source block itself is the fallback.
   * Null = genuine failure — the caller reports UNRESOLVED (never a silent
   * whole-document destination match).
   */
  resolveFigureOccurrence?: (input: {
    occurrenceIdentity: DiagnosticFigureOccurrenceIdentity
    rangeRole: DiagnosticRangeRole
    startLine: number
    sourceStart: number | null
    sourceEnd: number | null
    /** V5.12-R8 §5 — used to decide WHICH span the diagnostic really targets. */
    destinationStart: number | null
    tokenStart: number | null
    sourceRangeIdentity: string | null
    rawText?: string
    rawDestination: string
    canonicalDestination: string
    occurrenceIndex: number
    rawLineOrdinal: number
    occurrenceWithinLine: number
    expectedOccurrenceIndex: number | null
  }) => ResolvedSourceOccurrenceHint | null
  /**
   * BLANK-GAP LOCATOR RECOVERY — resolve the NEXT content boundary of an
   * `EXCESSIVE_INTERNAL_BLANK_LINES` gap from the gap's OWN metadata
   * (canonical `block:<kind>:<ordinal>` / stable block identity / source line).
   *
   * Why this hook exists: the rule's `source-range` location carries the NEXT
   * block's WHOLE normalized text (multi-line for a wrapped paragraph or a code
   * fence), but the generic source-range resolver treats `rawText` as ONE source
   * line. On Typora builds where `<p>` / `<pre>` carry no `data-line`, the DOM
   * lookup fails first and the single-line content check then reports
   * `SOURCE_LINE_CONTENT_CHANGED` even though `sourceRevision` never changed.
   *
   * Returning null means "not uniquely verifiable" — the caller must FAIL CLOSED
   * (never fall back to a text first-match). Returning `undefined` means the
   * record carries no boundary facts at all (legacy / sparse producer): the
   * caller keeps the generic source-range ladder.
   */
  resolveBlankGapBoundary?: (input: {
    metadata: Record<string, unknown>
    startLine: number | null
  }) => { element: HTMLElement; strategy: string } | null | undefined
  /**
   * TRAE V4 §6/§7 — the SOURCE-SYNTAX OPENER → DOM projection authority. It
   * resolves an unclosed fence / formula / front matter OPENER to a live DOM
   * target through the canonical `data-line` source→DOM projection, so a
   * canonical code-block DOM is NEVER required. Returns null when no authority
   * is wired (the caller then reports UNSUPPORTED, never a silent guess).
   */
  resolveSourceSyntaxOpener?: (request: SourceSyntaxLocateRequest) => SourceSyntaxLocateResult | null
}

/** Normalize source text for anchor comparison (trim + collapse whitespace). */
export function normalizeSourceAnchorText(text: string | null | undefined): string {
  return stripInvisiblePlaceholderChars(String(text ?? ''))
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00A0\u2007\u202F]/g, ' ')  // NBSP family → plain space
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * V2.2 §7/§10 — the ONE source→DOM visible-semantic projection.
 *
 *   `![alt](dest)`  → ""      (a rendered image contributes NO text content;
 *                              the alt must NEVER be used as a block-visible
 *                              signature — it is metadata only)
 *   `[text](dest)`  → "text"  (a link's label IS visible text)
 *
 * Without the image rule the needle is `before B` while the DOM reads `before`,
 * so no block containing an image can ever bind once the image really loads.
 */
export function stripInlineResourceSyntax(text: string | null | undefined): string {
  return (text ?? '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
}

/**
 * V2 §6 — strip BLOCK-LEVEL markers (blockquote `>` / list `-` `*` `+` `1.` `1)`)
 * so a list-item or blockquote block can be compared with its OWNING container.
 *
 *   `> ![J](a.png)`  → `![J](a.png)`
 *   `- ![I](a.png)`  → `![I](a.png)`
 *
 * Without this the needle is a bare `>` / `-` which matches no DOM node, so
 * `- ![](a.png)` / `> ![](a.png)` could never bind their owning block.
 */
export function stripBlockLevelMarkers(text: string | null | undefined): string {
  return (text ?? '')
    .replace(/^(\s*>\s*)+/, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
}

/** V1 §21 — the explicit stale-generation failure reason. */
export const STALE_SOURCE_REVISION_REASON = 'STALE_SOURCE_REVISION'

/**
 * V1 §21 — is the location's scan-time source generation older than the CURRENT
 * one? Only fires when BOTH revisions are known — the caller then refreshes the
 * diagnostics and retries the user intent ONCE (never an infinite loop).
 */
export function isStaleSourceRevision(
  sourceRevisionAtScan: number | null | undefined,
  ctx: { getSourceRevision?: () => number | null },
): boolean {
  if (sourceRevisionAtScan == null) return false
  const atLocate = ctx.getSourceRevision?.()
  if (atLocate == null) return false
  return sourceRevisionAtScan !== atLocate
}

/** True when the element's rendered text still matches the scan-time anchor text. */
export function elementMatchesAnchorText(el: HTMLElement, anchorText: string): boolean {
  if (anchorText === '') return true
  return normalizeSourceAnchorText(el.textContent ?? '') === normalizeSourceAnchorText(anchorText)
}

/**
 * Phase 7R.3.11.8B.7.3 — SINGLE resource-path normalization authority.
 *
 * One function for EVERY "is this the same local resource" comparison across
 * Markdown destinations and Typora DOM src/href attributes. The comparison
 * identity is a relative POSIX path (no leading ./, no scheme/authority, URL
 * decoded, backslashes → slashes, collapsed). Absolute and file:// references
 * are reduced to their vault-relative form by the caller when a vault root is
 * known; without a vault root, absolute paths stay absolute POSIX.
 *
 * Phase 7R.3.11.8B.7.4 (Resource Semantic Identity Closure):
 *   - bounded percent-decoding (≤2 passes) so double-encoded DOM references
 *     converge AND normalize(normalize(x)) === normalize(x) (idempotence);
 *   - a trailing `#fragment` is NEVER part of a resource path (a `#` is the
 *     URL fragment delimiter) — occurrence suffixes such as `dup.png#2` are
 *     display-only and must never reach this function as a real path;
 *   - Windows drive letters stay a single normalized `X:/` prefix.
 *
 * NEVER used to decide file existence — diagnostics rules keep their own
 * filesystem check.
 */
export function normalizeResourcePath(raw: string | null | undefined): string {
  let value = (raw ?? '').trim()
  if (value === '') return ''
  // Strip the URL query + fragment — `?...` / `#...` are never part of the
  // resource path (Typora appends `?lastModify=<ts>` to img src attributes).
  const qIndex = value.indexOf('?')
  if (qIndex >= 0) value = value.slice(0, qIndex)
  const hashIndex = value.indexOf('#')
  if (hashIndex >= 0) value = value.slice(0, hashIndex)
  // file:// scheme → path (both file:///D:/... and file://D:/...).
  if (/^file:\/\//i.test(value)) {
    value = value.slice('file://'.length).replace(/^\/+/, '')
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) {
    // http/https/data/... URLs are NOT local filesystem paths — keep the URL
    // semantics intact so they can never be compared as a local resource.
    // (A single drive letter `D:` is a Windows path, never a URL scheme.)
    return value
  }
  // Bounded percent-decoding (≤2 passes) — a pass only runs while the value
  // still contains a valid %XX sequence, so double-encoded DOM references
  // converge and the function is idempotent (never an unbounded decode chain).
  for (let pass = 0; pass < 2; pass++) {
    if (!value.includes('%')) break
    try {
      const decoded = decodeURIComponent(value)
      if (decoded === value) break
      value = decoded
    } catch {
      break // not valid percent-encoding — keep the raw value
    }
  }
  // Windows drive-letter absolute and UNC → POSIX-ish absolute.
  if (/^[a-z]:[\\/]/i.test(value)) {
    value = `${value[0].toUpperCase()}:/${value.slice(3).replace(/\\/g, '/')}`
  } else {
    value = value.replace(/\\/g, '/')
  }
  // Strip a leading ./ segment (a pure relative reference).
  while (value.startsWith('./')) value = value.slice(2)
  // Collapse duplicate slashes (not leading double for UNC file:////).
  value = value.replace(/\/+/g, '/')
  // Normalize "." segments and resolve ".." lexically WITHOUT crossing an
  // absolute root (a .. above the root clamps to the root).
  const driveMatch = /^([a-z]:\/)(.*)$/i.exec(value)
  const absolute = value.startsWith('/') || !!driveMatch
  const body = driveMatch ? driveMatch[2] : value
  const segments = body.split('/')
  const stack: string[] = []
  for (const seg of segments) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (stack.length > 0 && stack[stack.length - 1] !== '..') stack.pop()
      else if (!absolute) stack.push('..')
      continue
    }
    stack.push(seg)
  }
  const joined = stack.join('/')
  const prefix = driveMatch ? driveMatch[1] : absolute ? '/' : ''
  return prefix + joined
}

/** Normalize a URL-encoded attribute reference (Typora DOM src/href). */
export function normalizeDomResourceRef(raw: string | null | undefined): string {
  return normalizeResourcePath(raw)
}

function resolvedResult(
  el: HTMLElement,
  targetIndex: number,
  primaryAnchor: DiagnosticResolveAnchor,
  fallbackAnchor: DiagnosticResolveAnchor | null,
): DiagnosticLocationResolveResult {
  return {
    decision: 'RESOLVED',
    element: el,
    scrollAction: null,
    targetIndex,
    primaryAnchor,
    fallbackAnchor,
    resolvedNodeKind: el.tagName.toLowerCase(),
    resolvedBlockIdentity: el.getAttribute('data-line') ?? el.id ?? null,
  }
}

/**
 * Resolve a diagnostic's location into a LIVE target. Pure resolution: never
 * scrolls, never mutates. For `multi-target`, `targetIndex` selects the cycle
 * position (clamped modulo target count).
 */
export function resolveDiagnosticLocation(
  diagnostic: DocumentDiagnostic,
  location: DiagnosticLocation | undefined | null,
  ctx: DiagnosticLocationResolveContext,
  targetIndex = 0,
): DiagnosticLocationResolveResult {
  const diagDocKey = diagnostic.documentKey || ''
  const currentDocKey = ctx.documentKey || ''
  if (diagDocKey && currentDocKey && diagDocKey !== currentDocKey) {
    return { decision: 'WRONG_DOCUMENT', element: null, scrollAction: null, targetIndex, reason: 'DIAGNOSTIC_BELONGS_TO_ANOTHER_DOCUMENT' }
  }
  if (!location || !hasLocatableLocation(location)) {
    return { decision: 'UNSUPPORTED', element: null, scrollAction: null, targetIndex, reason: 'NO_LOCATION' }
  }

  // Phase 7R.3.11.8B.7.3 — VALIDITY gate (separate from DOM resolution).
  // A scan-time validity fingerprint proves whether the SOURCE the diagnostic
  // was computed against is still present. A proven source change short-circuits
  // to TARGET_CHANGED (STALE) BEFORE any DOM resolution attempt. A proven
  // unchanged source NEVER yields STALE — the resolver may still fail with
  // UNRESOLVED, which the caller reports honestly.
  if (diagnostic.validityFingerprint) {
    const vfp = diagnostic.validityFingerprint
    if (vfp.kind === 'source-text' && typeof ctx.getSourceLineText === 'function') {
      const currentText = ctx.getSourceLineText(vfp.line)
      const sourceIntact =
        currentText != null && normalizeSourceAnchorText(currentText) === normalizeSourceAnchorText(vfp.text)
      if (!sourceIntact) {
        return { decision: 'TARGET_CHANGED', element: null, scrollAction: null, targetIndex, reason: 'VALIDITY_SOURCE_CHANGED', primaryAnchor: null, fallbackAnchor: null }
      }
    } else if (vfp.kind === 'resource' && typeof ctx.resourceDestinationPresent === 'function') {
      // Resource validity: the CURRENT Markdown must still reference the same
      // normalized destination the predicate anchored on.
      const resourceIntact = ctx.resourceDestinationPresent(vfp.path, vfp.occurrence)
      if (!resourceIntact) {
        return { decision: 'TARGET_CHANGED', element: null, scrollAction: null, targetIndex, reason: 'VALIDITY_RESOURCE_REMOVED', primaryAnchor: null, fallbackAnchor: null }
      }
    }
  }

  switch (location.kind) {
    case 'canonical-node': {
      const el = ctx.resolveHeadingIdentity(location.stableIdentity)
      if (el) return resolvedResult(el, targetIndex, 'heading-identity', null)
      return {
        decision: 'STALE',
        element: null,
        scrollAction: null,
        targetIndex,
        primaryAnchor: 'heading-identity',
        fallbackAnchor: null,
        reason: 'CANONICAL_NODE_NOT_FOUND',
      }
    }
    case 'source-block': {
      // V1 §4/§5/§16 — a BLOCK-level locator. The target is the WHOLE illegal
      // owning block: it resolves source block → owning DOM block and NEVER
      // enters the inline occurrence / duplicate-range resolver (the multiple
      // inline occurrences ARE the violation, so `AMBIGUOUS_DUPLICATE_INLINE_RANGE`
      // must be structurally unreachable here).
      // §21 — a stale source generation must never be located with old offsets.
      const staleBlock = isStaleSourceRevision(location.sourceRevision, ctx)
      if (staleBlock) {
        return {
          decision: 'TARGET_CHANGED', element: null, scrollAction: null, targetIndex,
          primaryAnchor: 'owning-block', fallbackAnchor: null, reason: STALE_SOURCE_REVISION_REASON,
          sourceBlockBinding: null,
        }
      }
      const resolveBlock = ctx.resolveSourceBlock
      if (typeof resolveBlock === 'function') {
        const binding = resolveBlock({
          startLine: location.startLine,
          endLine: location.endLine,
          sourceStart: location.sourceStart,
          sourceEnd: location.sourceEnd,
          sourceBlockIdentity: location.sourceBlockIdentity,
          sourceBlockOrdinal: location.sourceBlockOrdinal,
        })
        if (binding && binding.decision === 'BOUND' && binding.element) {
          const resolved = resolvedResult(binding.element, targetIndex, 'owning-block', null)
          return {
            ...resolved,
            resolvedNodeKind: binding.domTag,
            resolvedBlockIdentity: binding.domBlockIdentity,
            sourceBlockBinding: binding,
          }
        }
        return {
          decision: 'UNRESOLVED',
          element: null,
          scrollAction: null,
          targetIndex,
          primaryAnchor: 'owning-block',
          fallbackAnchor: null,
          reason: binding?.decision === 'AMBIGUOUS'
            ? 'SOURCE_BLOCK_BINDING_AMBIGUOUS'
            : 'SOURCE_BLOCK_BINDING_MISSING',
          sourceBlockBinding: binding ?? null,
        }
      }
      // Legacy (no binding authority): resolve the owning source line directly.
      // A block locator NEVER falls back to the inline occurrence resolver.
      const blockEl = ctx.resolveSourceLine(location.startLine)
      if (blockEl) return resolvedResult(blockEl, targetIndex, 'owning-block', 'source-line')
      return {
        decision: 'UNRESOLVED',
        element: null,
        scrollAction: null,
        targetIndex,
        primaryAnchor: 'owning-block',
        fallbackAnchor: 'source-line',
        reason: 'SOURCE_BLOCK_BINDING_MISSING',
        sourceBlockBinding: null,
      }
    }
    case 'figure-occurrence': {
      // V1 §10/§12/§16 — an OCCURRENCE-level locator. The target is ONE verified
      // image occurrence: owning block binding first, then the Nth image inside
      // that block. When the image DOM is absent (`FIGURE_LOCAL_IMAGE_MISSING`)
      // the resolver falls back to the owning source block — never UNRESOLVED,
      // and never a whole-document destination match.
      // §21 — a stale source generation must never be located with old offsets.
      if (isStaleSourceRevision(location.occurrenceIdentity.sourceRevision, ctx)) {
        return {
          decision: 'TARGET_CHANGED', element: null, scrollAction: null, targetIndex,
          primaryAnchor: 'figure-occurrence', fallbackAnchor: null, reason: STALE_SOURCE_REVISION_REASON,
          figureOccurrenceIdentity: location.occurrenceIdentity.sourceBlockIdentity,
        }
      }
      const resolveOccurrence = ctx.resolveFigureOccurrence
      if (typeof resolveOccurrence === 'function') {
        const hint = resolveOccurrence({
          occurrenceIdentity: location.occurrenceIdentity,
          rangeRole: location.rangeRole,
          startLine: location.startLine,
          sourceStart: location.sourceStart,
          sourceEnd: location.sourceEnd,
          destinationStart: location.destinationStart,
          tokenStart: location.tokenStart,
          sourceRangeIdentity: location.sourceRangeIdentity,
          rawText: location.rawText,
          rawDestination: location.rawDestination,
          canonicalDestination: location.canonicalDestination,
          occurrenceIndex: location.occurrenceIndex,
          rawLineOrdinal: location.rawLineOrdinal,
          occurrenceWithinLine: location.occurrenceWithinLine,
          expectedOccurrenceIndex: typeof location.occurrenceIndex === 'number' ? location.occurrenceIndex : null,
        })
        if (hint) {
          const resolved = resolvedResult(
            hint.element,
            targetIndex,
            hint.usedSourceBlockFallback ? 'source-block-fallback' : 'figure-occurrence',
            null,
          )
          return {
            ...resolved,
            resolvedNodeKind: hint.anchorTag,
            resolvedBlockIdentity: hint.anchorIdentity,
            sourceOccurrence: hint,
            figureOccurrenceIdentity: location.occurrenceIdentity.sourceBlockIdentity,
          }
        }
        return {
          decision: 'UNRESOLVED',
          element: null,
          scrollAction: null,
          targetIndex,
          primaryAnchor: 'figure-occurrence',
          fallbackAnchor: null,
          reason: 'FIGURE_OCCURRENCE_NOT_MAPPED_TO_DOM',
          figureOccurrenceIdentity: location.occurrenceIdentity.sourceBlockIdentity,
        }
      }
      // Legacy (no occurrence authority): degrade to the equivalent source-range
      // behavior so pure consumers keep working.
      return resolveDiagnosticLocation(diagnostic, {
        kind: 'source-range',
        rangeRole: location.rangeRole,
        startLine: location.startLine,
        startColumn: location.startColumn,
        endLine: location.endLine,
        endColumn: location.endColumn,
        rawText: location.rawText,
        sourceStart: location.sourceStart,
        sourceEnd: location.sourceEnd,
        sourceRangeIdentity: location.sourceRangeIdentity,
        resourceKind: location.resourceKind,
        canonicalDestination: location.canonicalDestination,
        rawDestination: location.rawDestination,
        occurrenceIndex: location.occurrenceIndex,
        rawLineOrdinal: location.rawLineOrdinal,
        occurrenceWithinLine: location.occurrenceWithinLine,
        rawToken: location.rawToken,
        tokenStart: location.tokenStart,
        tokenEnd: location.tokenEnd,
        destinationStart: location.destinationStart,
        destinationEnd: location.destinationEnd,
      }, ctx, targetIndex)
    }
    case 'source-range': {
      // ── BLANK-GAP LOCATOR RECOVERY — an internal blank-line gap is identified
      // by the TWO content blocks around it, never by the text of one source
      // line. Its recorded anchor is the NEXT block's WHOLE normalized text
      // (multi-line for a wrapped paragraph / code fence), while the generic
      // single-line content check below compares it with
      // `getSourceLineText(startLine)`. On Typora builds where `<p>` / `<pre>`
      // carry no `data-line`, that combination reports
      // `SOURCE_LINE_CONTENT_CHANGED` even when `sourceRevision` never changed,
      // so the ONE click paints nothing. Resolve the NEXT canonical boundary
      // from the gap's own metadata instead; a boundary that cannot be uniquely
      // verified FAILS CLOSED with its own reason (never a text first-match).
      if (
        typeof ctx.resolveBlankGapBoundary === 'function'
        && (diagnostic.metadata as Record<string, unknown> | undefined)?.scope === 'block-gap'
      ) {
        const boundary = ctx.resolveBlankGapBoundary({
          metadata: (diagnostic.metadata ?? {}) as Record<string, unknown>,
          startLine: typeof location.startLine === 'number' ? location.startLine : null,
        })
        // `undefined` = the record carries no boundary facts → legacy ladder.
        if (boundary !== undefined) {
          if (boundary != null && boundary.element.isConnected) {
            return {
              ...resolvedResult(boundary.element, targetIndex, 'blank-gap-boundary', null),
              resolvedNodeKind: boundary.element.tagName.toLowerCase(),
              resolvedBlockIdentity: boundary.strategy,
            }
          }
          return {
            decision: 'UNRESOLVED',
            element: null,
            scrollAction: null,
            targetIndex,
            primaryAnchor: 'blank-gap-boundary',
            fallbackAnchor: null,
            reason: 'BLANK_GAP_BOUNDARY_UNRESOLVED',
          }
        }
      }
      // ── Anchor Integrity — a `[label](#anchor)` reference is a source-range
      // whose rendered DOM is the inline `<a href="#anchor">`, NOT the raw
      // `[label](#anchor)` token (the text resolver + source-occurrence
      // authority are both inapplicable). Resolve through the canonical anchor
      // authority (href equality, occurrence-aware); never a text first-match.
      if (
        location.resourceKind === 'link'
        && typeof location.rawDestination === 'string'
        && location.rawDestination.startsWith('#')
      ) {
        const resolveLink = ctx.resolveLinkAnchor
        if (typeof resolveLink === 'function') {
          const occurrence = typeof location.occurrenceIndex === 'number' ? location.occurrenceIndex : 0
          const el = resolveLink(location.rawDestination, occurrence)
          if (el) return resolvedResult(el, targetIndex, 'link-anchor', null)
        }
        return {
          decision: 'UNRESOLVED',
          element: null,
          scrollAction: null,
          targetIndex,
          primaryAnchor: 'link-anchor',
          fallbackAnchor: null,
          reason: 'LINK_ANCHOR_NOT_MAPPED_TO_DOM',
        }
      }
      // ── V5.12-R5 §7/§8.3 — a source occurrence carrying its EXACT source range
      // resolves through the occurrence authority FIRST, so a duplicate
      // destination can never collapse onto the first text match. The authority
      // internally keeps the (safe) unique-match fallback; it returns null only
      // for a genuine ambiguity — which must be an explicit failure, never a
      // silent highlight of the first token.
      if (
        typeof ctx.resolveSourceOccurrence === 'function'
        && (location.sourceRangeIdentity != null || typeof location.sourceStart === 'number')
      ) {
        const hint = ctx.resolveSourceOccurrence({
          startLine: location.startLine,
          sourceStart: typeof location.sourceStart === 'number' ? location.sourceStart : null,
          sourceEnd: typeof location.sourceEnd === 'number' ? location.sourceEnd : null,
          sourceRangeIdentity: location.sourceRangeIdentity ?? null,
          rawText: location.rawText,
          rawLineOrdinal: typeof location.rawLineOrdinal === 'number' ? location.rawLineOrdinal : 0,
          occurrenceWithinLine: typeof location.occurrenceWithinLine === 'number' ? location.occurrenceWithinLine : 0,
          rawDestination: location.rawDestination ?? null,
          canonicalDestination: location.canonicalDestination ?? null,
          resourceKind: location.resourceKind ?? null,
          expectedOccurrenceIndex: typeof location.occurrenceIndex === 'number' ? location.occurrenceIndex : null,
          // V5.12-R8 §5 — the range role selects WHICH part of the image token
          // the resolver must resolve (full token vs destination/path).
          rangeRole: location.rangeRole,
        })
        if (hint) {
          const resolved = resolvedResult(hint.element, targetIndex, 'source-occurrence', null)
          return {
            ...resolved,
            resolvedNodeKind: hint.anchorTag,
            resolvedBlockIdentity: hint.anchorIdentity,
            sourceOccurrence: hint,
          }
        }
        return {
          decision: 'UNRESOLVED',
          element: null,
          scrollAction: null,
          targetIndex,
          primaryAnchor: 'source-occurrence',
          fallbackAnchor: null,
          reason: AMBIGUOUS_DUPLICATE_INLINE_RANGE_REASON,
        }
      }
      const anchorText = normalizeSourceAnchorText(location.rawText ?? ctx.getSourceLineText?.(location.startLine) ?? '')
      const hasContentAuthority = typeof ctx.getSourceLineText === 'function'
      const hasTextAnchor = anchorText !== ''

      // C. primary: source line → element carrying Typora `data-line`.
      let fallbackAnchor: DiagnosticResolveAnchor | null = null
      let el = ctx.resolveSourceLine(location.startLine)
      // Content verification: the block at the expected line must still carry
      // the scanned text. A same-line block with different content means the
      // source really changed (TARGET_CHANGED), never a silent wrong-target.
      if (el && hasTextAnchor && !elementMatchesAnchorText(el, anchorText)) el = null
      if (!el) {
        // D. offset tolerance: some Typora builds expose 1-based data-line.
        const off = ctx.resolveSourceLine(location.startLine + 1)
        if (off && hasTextAnchor && elementMatchesAnchorText(off, anchorText)) {
          el = off
          fallbackAnchor = 'source-line-offset'
        }
      }
      if (!el && hasTextAnchor && typeof ctx.findBlockByText === 'function') {
        // D/E. source-only diagnostics: re-anchor by text context — a plain
        // paragraph/block carrying the marker text is a valid target; no
        // Heading DOM is required.
        const byText = ctx.findBlockByText(anchorText, location.startLine)
        if (byText) {
          el = byText
          fallbackAnchor = 'source-text-context'
        }
      }
      if (el) return resolvedResult(el, targetIndex, 'source-line', fallbackAnchor)

      // G. classify the REAL reason — never a blanket STALE.
      if (hasContentAuthority && hasTextAnchor) {
        const currentText = ctx.getSourceLineText!(location.startLine)
        const sourceChanged =
          currentText == null || normalizeSourceAnchorText(currentText) !== anchorText
        if (sourceChanged) {
          return {
            decision: 'TARGET_CHANGED',
            element: null,
            scrollAction: null,
            targetIndex,
            primaryAnchor: 'source-line',
            fallbackAnchor,
            reason: 'SOURCE_LINE_CONTENT_CHANGED',
          }
        }
        // Source unchanged → a DOM-mapping failure, NOT a stale target.
        return {
          decision: 'UNRESOLVED',
          element: null,
          scrollAction: null,
          targetIndex,
          primaryAnchor: 'source-line',
          fallbackAnchor,
          reason: 'SOURCE_ANCHOR_NOT_MAPPED_TO_DOM',
        }
      }
      // Legacy callers without content authority: keep the old behavior.
      return {
        decision: 'STALE',
        element: null,
        scrollAction: null,
        targetIndex,
        primaryAnchor: 'source-line',
        fallbackAnchor,
        reason: 'SOURCE_LINE_NOT_FOUND',
      }
    }
    case 'source-syntax-opener': {
      // TRAE V4 §6/§7 — an unclosed source-syntax OPENER. The target is the
      // opening source token projected through the canonical `data-line`
      // authority — NEVER a canonical code-block DOM, never a text search.
      const hook = ctx.resolveSourceSyntaxOpener
      if (typeof hook !== 'function') {
        return {
          decision: 'UNSUPPORTED',
          element: null,
          scrollAction: null,
          targetIndex,
          primaryAnchor: 'source-syntax-opener',
          fallbackAnchor: null,
          reason: 'SOURCE_SYNTAX_LOCATE_AUTHORITY_MISSING',
        }
      }
      const locate = hook({
        documentKey: diagDocKey || currentDocKey,
        sourceRevision: location.sourceRevision ?? null,
        syntaxKind: location.syntaxKind,
        sourceLine: location.sourceLine,
        openerIdentity: location.openerIdentity,
        openerText: location.openerText,
        sourceStartOffset: location.sourceStartOffset,
        sourceEndOffset: location.sourceEndOffset,
      })
      if (locate && locate.decision === 'RESOLVED' && locate.primaryElement) {
        const resolved = resolvedResult(locate.primaryElement, targetIndex, 'source-syntax-opener', null)
        return {
          ...resolved,
          resolvedNodeKind: locate.primaryElement.tagName.toLowerCase(),
          resolvedBlockIdentity: locate.primaryElement.getAttribute('data-line') ?? locate.primaryElement.id ?? null,
        }
      }
      if (locate && locate.decision === 'SOURCE_REVISION_STALE') {
        return {
          decision: 'TARGET_CHANGED',
          element: null,
          scrollAction: null,
          targetIndex,
          primaryAnchor: 'source-syntax-opener',
          fallbackAnchor: null,
          reason: STALE_SOURCE_REVISION_REASON,
        }
      }
      return {
        decision: 'UNRESOLVED',
        element: null,
        scrollAction: null,
        targetIndex,
        primaryAnchor: 'source-syntax-opener',
        fallbackAnchor: null,
        reason: `SOURCE_SYNTAX_${locate?.decision ?? 'TARGET_NOT_FOUND'}`,
      }
    }
    case 'document-start':
      return { decision: 'RESOLVED', element: null, scrollAction: 'GO_TOP', targetIndex, primaryAnchor: 'document-boundary', fallbackAnchor: null }
    case 'document-end':
      return { decision: 'RESOLVED', element: null, scrollAction: 'GO_BOTTOM', targetIndex, primaryAnchor: 'document-boundary', fallbackAnchor: null }
    case 'block-node': {
      const el = ctx.resolveBlockIdentity(location.blockKind, location.stableIdentity)
      if (el) {
        const resolved = resolvedResult(el, targetIndex, 'block-identity', null)
        // V6-R2 §1 — carry the CANONICAL identity computed from the LIVE DOM, so a
        // downstream verifier can compare it with the expected one (never faked).
        const canonical = typeof ctx.resolveCanonicalBlockIdentity === 'function'
          ? ctx.resolveCanonicalBlockIdentity(location.blockKind, el)
          : null
        return {
          ...resolved,
          resolvedBlockIdentity: canonical ?? resolved.resolvedBlockIdentity ?? null,
        }
      }
      // Phase 7R.3.11.8B.7.3 — resource semantic resolution: a figure whose
      // ordinal identity drifted (or whose DOM got a wrapper) is re-derived
      // from the CURRENT frame by its normalized destination. NEVER a stale
      // verdict while the source is unchanged.
      if (location.blockKind === 'figure' && typeof ctx.resolveResource === 'function' && diagnostic.metadata) {
        // Phase 7R.3.11.8B.7.4 — Semantic Resource Identity (`destination`)
        // takes precedence for DOM resolution; `rawDestination` is the
        // Source Token Identity and is never used to match the DOM.
        const dest = typeof diagnostic.metadata.destination === 'string'
          ? diagnostic.metadata.destination
          : typeof diagnostic.metadata.rawDestination === 'string'
            ? diagnostic.metadata.rawDestination
            : null
        if (dest) {
          const norm = typeof ctx.normalizeResourcePath === 'function' ? ctx.normalizeResourcePath(dest) : normalizeResourcePath(dest)
          if (norm) {
            const occurrence = typeof diagnostic.metadata.occurrenceIndex === 'number' ? diagnostic.metadata.occurrenceIndex : 0
            const byResource = ctx.resolveResource('image', norm, occurrence)
            if (byResource) return resolvedResult(byResource, targetIndex, 'resource-semantic', 'block-identity')
          }
        }
      }
      // Phase 7R.3.11.8B.7.3 — validity is already PROVEN intact by the gate
      // above (or the diagnostic carries a resource fingerprint). A DOM miss
      // after that is a resolver failure (UNRESOLVED) — NEVER a stale target.
      // Legacy callers without a fingerprint AND without resource hooks keep
      // the conservative STALE behavior.
      const legacyNoValidity = !diagnostic.validityFingerprint
        && typeof ctx.resolveResource !== 'function'
        && typeof ctx.resourceDestinationPresent !== 'function'
      if (legacyNoValidity) {
        return {
          decision: 'STALE',
          element: null,
          scrollAction: null,
          targetIndex,
          primaryAnchor: 'block-identity',
          fallbackAnchor: null,
          reason: 'BLOCK_NODE_NOT_FOUND',
        }
      }
      return {
        decision: 'UNRESOLVED',
        element: null,
        scrollAction: null,
        targetIndex,
        primaryAnchor: 'block-identity',
        fallbackAnchor: null,
        reason: 'DOM_TARGET_UNRESOLVED',
      }
    }
    case 'caption-projection': {
      // Phase G — a DOM caption projection. The locator is the caption
      // service's OWN stable captionId; resolution delegates to the wired
      // authority (never an adjacency-derived neighbour, never a first-match).
      const resolveCaption = ctx.resolveCaptionProjection
      if (typeof resolveCaption === 'function') {
        const el = resolveCaption(location.captionId)
        if (el) return resolvedResult(el, targetIndex, 'caption-projection', null)
      }
      return {
        decision: 'UNRESOLVED',
        element: null,
        scrollAction: null,
        targetIndex,
        primaryAnchor: 'caption-projection',
        fallbackAnchor: null,
        reason: 'CAPTION_PROJECTION_NOT_FOUND',
      }
    }
    case 'multi-target': {
      if (location.targets.length === 0) {
        return { decision: 'UNSUPPORTED', element: null, scrollAction: null, targetIndex, reason: 'MULTI_TARGET_EMPTY' }
      }
      const idx = ((targetIndex % location.targets.length) + location.targets.length) % location.targets.length
      return resolveDiagnosticLocation(diagnostic, location.targets[idx], ctx, idx)
    }
    case 'target-group': {
      // Target Group V1 §13 — a group locate is ALWAYS the single scroll anchor
      // (the first member). The N members share this ONE viewport locate; the
      // active visual expands to all of them afterwards. A group is NEVER cycled.
      return resolveDiagnosticLocation(diagnostic, location.scrollAnchor, ctx, 0)
    }
    default:
      return { decision: 'UNSUPPORTED', element: null, scrollAction: null, targetIndex, reason: 'UNKNOWN_LOCATION_KIND' }
  }
}
