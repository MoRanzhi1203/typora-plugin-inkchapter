/**
 * Unified semantic numbering model — shared pure types.
 *
 * Two distinct authorities live in the heading-numbering boundary:
 *
 *   1. PHYSICAL heading numbering (NumberedHeading.counters[]) — remains the
 *      sole authority for visible heading display. Never reinterpreted here.
 *   2. CANONICAL SEMANTIC heading numbering (SemanticHeadingNumberState[]) —
 *      a parallel authority keyed by effective depth, produced inside the
 *      heading-numbering boundary. It is the future source for Caption /
 *      Formula / Code numbering.
 *
 * A semantic heading carries BOTH:
 *   - structural ancestry (parent / chapter / section identity), which exists
 *     regardless of whether the heading consumes a number;
 *   - counted ordinal state (semanticPath / chapterOrdinal / sectionOrdinal),
 *     which is null when the heading is unnumbered + skip.
 *
 * The semantic layer NEVER parses DOM numbers, visible labels, or sidebar text.
 */

export type NumberingStart = 'h2' | 'h1'

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6

export type SemanticHeadingRole =
  | 'document-title'
  | 'chapter'
  | 'section'
  | 'subsection'
  | 'item'

export interface PhysicalHeading {
  /** Stable structural identity (never derived from rendered text). */
  key: string
  level: HeadingLevel
  text: string
}

/**
 * Role interpretation of a physical heading. Carries NO counted ordinal value;
 * ordinals are computed separately by the canonical semantic counter engine.
 *
 * Structural identities are computed here (from the ancestor stack) and are
 * INDEPENDENT of counting — an unnumbered/skip heading still has a parent /
 * chapter / section.
 */
export interface SemanticRoleAssignment {
  stableIdentity: string
  physicalLevel: HeadingLevel
  semanticRole: SemanticHeadingRole
  /**
   * 1 = chapter, 2 = section, 3 = subsection, >=4 = item.
   * In strict mode effectiveDepth is fixed (H1=0, H2=1, H3=2, ...).
   * In loose mode effectiveDepth is path-local (branch-local compression).
   */
  effectiveDepth: number
  structuralParentIdentity: string | null
  structuralChapterIdentity: string | null
  structuralSectionIdentity: string | null
  /**
   * Phase 7R.3.7: canonical strict H1 numbering boundary identity.
   * In strict mode equals the nearest preceding H1 stableIdentity (the H1
   * itself carries its own identity). null in loose mode and before the
   * first H1. NEVER synthesized from visible heading text.
   */
  titleBoundaryIdentity: string | null
  /** Diagnostic only — MUST NOT become a visible object-number component. */
  titleBoundaryOrdinal: number | null
}

/**
 * Canonical semantic heading number state, produced by
 * `computeSemanticHeadingNumbers` inside the heading-numbering authority.
 *
 * `ordinalByDepth` is the CANONICAL position-preserving counted path:
 *   index 0 = Chapter, index 1 = Section, index 2 = Subsection, ...
 * A skipped level keeps its `null` slot (never filtered away).
 * `chapterOrdinal` / `sectionOrdinal` are convenience projections of these
 * canonical slots, not an independent authority.
 *
 * `displayCountedPath` is a dense (null-filtered) path kept ONLY for debug /
 * display; no canonical consumer may treat its indices as Chapter/Section.
 */
export interface SemanticHeadingNumberState {
  /** Display only: the numeric path and the reset identity remain authoritative. */
  appendixLetter?: string
  stableIdentity: string
  physicalLevel: HeadingLevel
  effectiveDepth: number
  semanticRole: SemanticHeadingRole
  structuralParentIdentity: string | null
  structuralChapterIdentity: string | null
  structuralSectionIdentity: string | null
  ordinalByDepth: readonly (number | null)[]
  displayCountedPath: readonly number[]
  /**
   * R12: canonical PHYSICAL H1–H6 number path of this heading's ancestor chain.
   * Index 0 = H1, index 5 = H6. A level that did not consume a number (strict
   * document title, unnumbered+skip) keeps a `null` slot. This is the ONLY
   * source for an object numbering prefix that is keyed by a physical heading
   * level; it never parses rendered heading text or DOM attributes.
   *
   * Optional because legacy/manual test fixtures may not carry it; the
   * canonical engine always produces it.
   */
  physicalPathByLevel?: readonly (number | null)[]
  /**
   * R12 — whether `physicalPathByLevel` came from the canonical physical
   * display engine (`computePhysicalHeadingPaths`) rather than the simplified
   * fallback counters. Only a canonical path may drive display-aligned object
   * prefixes; a fallback path is kept for backward-compatible callers/tests.
   */
  physicalPathCanonical?: boolean
  logicalOrdinal: number | null
  chapterOrdinal: number | null
  sectionOrdinal: number | null
  /**
   * Phase 7R.3.7: canonical strict H1 numbering boundary identity consumed by
   * heading display AND every object kind (Figure/Table/Formula/Code).
   * In strict mode equals the nearest preceding H1 stableIdentity.
   * null in loose mode and before the first H1.
   */
  titleBoundaryIdentity: string | null
  /** Diagnostic only — MUST NOT become a visible object-number component. */
  titleBoundaryOrdinal: number | null
  /** Whether this heading consumed a semantic sequence position. */
  counted: boolean
  /** Why the heading was counted / skipped (diagnostic only). */
  countingReason: string
  sourceRevision: number
}

/** Object numbering scope requested by configuration. */
export type CaptionScope = 'global' | 'chapter' | 'section'

export type NumberingStyle = 'dot' | 'dash'

export type CaptionObjectKind = 'figure' | 'table' | 'formula' | 'code'

/**
 * Phase 7R.3.7: resolve the CHAPTER scope-grouping identity of a bound heading.
 * A heading that IS a chapter owns its own identity; everything else uses its
 * nearest chapter ANCESTOR. `structuralChapterIdentity` alone is null for a
 * chapter itself (no chapter ancestor), so it cannot drive counter grouping.
 */
export function chapterScopeIdentityOf(s: SemanticHeadingNumberState): string | null {
  if (s.semanticRole === 'chapter') return s.stableIdentity
  return s.structuralChapterIdentity
}

/**
 * Phase 7R.3.7: resolve the SECTION scope-grouping identity of a bound heading.
 * A heading that IS a section owns its own identity; everything else uses its
 * nearest section ANCESTOR.
 */
export function sectionScopeIdentityOf(s: SemanticHeadingNumberState): string | null {
  if (s.semanticRole === 'section') return s.stableIdentity
  return s.structuralSectionIdentity
}

/**
 * R12: walk the canonical structural ancestor chain (self first), using the
 * resolved `structuralParentIdentity` links. Pure; never reads DOM/visible text.
 */
export function headingAncestorChain(
  state: SemanticHeadingNumberState,
  byIdentity: ReadonlyMap<string, SemanticHeadingNumberState>,
): SemanticHeadingNumberState[] {
  const chain: SemanticHeadingNumberState[] = []
  const seen = new Set<string>()
  let current: SemanticHeadingNumberState | null = state
  while (current && !seen.has(current.stableIdentity)) {
    seen.add(current.stableIdentity)
    chain.push(current)
    current = current.structuralParentIdentity
      ? byIdentity.get(current.structuralParentIdentity) ?? null
      : null
  }
  return chain
}

/** R12: the self-or-ancestor heading at an EXACT physical level (null if absent). */
export function ancestorAtPhysicalLevel(
  chain: readonly SemanticHeadingNumberState[],
  level: HeadingLevel,
): SemanticHeadingNumberState | null {
  for (const node of chain) {
    if (node.physicalLevel === level) return node
  }
  return null
}

/**
 * R12: the nearest self-or-ancestor heading STRICTLY shallower than `level`
 * that actually consumed a number. Used by the `nearest-ancestor` missing-level
 * policy — never fabricates a heading that does not exist.
 */
export function nearestNumberedAncestorBelowLevel(
  chain: readonly SemanticHeadingNumberState[],
  level: HeadingLevel,
): SemanticHeadingNumberState | null {
  let best: SemanticHeadingNumberState | null = null
  for (const node of chain) {
    if (node.physicalLevel >= level) continue
    const hasNumber = node.physicalPathByLevel
      ? node.physicalPathByLevel.some(v => typeof v === 'number' && v > 0)
      : node.logicalOrdinal != null
    if (!hasNumber) continue
    if (best == null || node.physicalLevel > best.physicalLevel) best = node
  }
  return best
}
