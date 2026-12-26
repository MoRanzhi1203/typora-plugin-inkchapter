import { describe, expect, it } from 'vitest'
import {
  LATENT_ATX_LEVEL_CODES,
  computeDocumentDiagnosticCodeSetAudit,
  expandedRuntimeCodesOf,
} from './document-diagnostic-code-sets'
import { DOCUMENT_DIAGNOSTIC_RULE_REGISTRY, getRuleMeta } from './document-diagnostic-location'

const audit = computeDocumentDiagnosticCodeSetAudit()

describe('B1 §B1-01 — diagnostic code-set authority', () => {
  it('keeps families, resolved keys, expanded codes and producer codes separate', () => {
    expect(audit.counts.registeredFamilyCount).toBe(142)
    expect(audit.counts.registryResolvedKeyCount).toBe(148)
    expect(audit.counts.expandedRuntimeCodeCount).toBe(153)
    expect(audit.counts.producerSupportedCodeCount).toBe(149)
    expect(audit.counts.runtimeReachableCodeCount).toBe(144)
  })

  it('expands LATENT to six concrete codes but keeps one registry sentinel', () => {
    expect(LATENT_ATX_LEVEL_CODES).toHaveLength(6)
    const meta = DOCUMENT_DIAGNOSTIC_RULE_REGISTRY.LATENT_ATX_HEADING_MARKER
    expect(expandedRuntimeCodesOf(meta)).toEqual([...LATENT_ATX_LEVEL_CODES])
    // The family-level resolver still yields the ONE sentinel.
    expect(meta.runtimeCodePolicy).toEqual({ kind: 'PREFIX', prefix: 'LATENT_ATX_HEADING_MARKER' })
    expect(audit.differences.expandedNotRegistryResolved).toEqual([...LATENT_ATX_LEVEL_CODES].sort())
    expect(audit.differences.registryResolvedNotExpanded).toEqual(['LATENT_ATX_HEADING_MARKER_*'])
  })

  it('producer 149 and registry 148 differ in BOTH size and set', () => {
    expect(audit.counts.producerSupportedCodeCount).toBe(149)
    expect(audit.counts.registryResolvedKeyCount).toBe(148)
    expect(audit.differences.producerNotRegistryResolved).toEqual([...LATENT_ATX_LEVEL_CODES].sort())
    expect(audit.differences.registryResolvedNotProducer).toEqual(
      [
        'FIGURE_REFERENCE_TARGET_MISSING',
        'FORMULA_REFERENCE_TARGET_MISSING',
        'LATENT_ATX_HEADING_MARKER_*',
        'LINK_LOCAL_FILE_ANCHOR_MISSING',
        'TABLE_REFERENCE_TARGET_MISSING',
      ].sort(),
    )
  })

  it('producer-supported is a strict subset of expanded; the four missing codes are exactly DEFERRED', () => {
    expect(audit.invariants.producerSubsetOfExpanded).toBe(true)
    expect(audit.invariants.expandedMinusProducerEqualsDeferred).toBe(true)
    expect(audit.differences.expandedNotProducer).toEqual(audit.deferredCodes)
    expect(audit.deferredFamilies).toEqual([
      'FIGURE_REFERENCE_TARGET_MISSING',
      'FORMULA_REFERENCE_TARGET_MISSING',
      'LINK_LOCAL_FILE_ANCHOR_MISSING',
      'TABLE_REFERENCE_TARGET_MISSING',
    ])
    expect(audit.deferredCodes).toEqual([
      'FIGURE_REFERENCE_TARGET_MISSING',
      'FORMULA_REFERENCE_TARGET_MISSING',
      'LINK_LOCAL_FILE_ANCHOR_MISSING',
      'TABLE_REFERENCE_TARGET_MISSING',
    ])
  })

  it('reachability is derived from defaultEnabled + knownUnreachable, not from a hand-written number', () => {
    expect(audit.defaultDisabledCodes).toEqual([
      'CB008',
      'CB010',
      'FORMULA_SOURCE_LENGTH_EXCEEDING',
      'FORMULA_SOURCE_LINE_TOO_LONG',
    ])
    expect(audit.knownUnreachableCodes).toEqual(['STRICT_FIRST_H1_DOCUMENT_EMPTY'])
    expect(audit.producerUnreachableCodes).toEqual([
      'CB008',
      'CB010',
      'FORMULA_SOURCE_LENGTH_EXCEEDING',
      'FORMULA_SOURCE_LINE_TOO_LONG',
      'STRICT_FIRST_H1_DOCUMENT_EMPTY',
    ])
    expect(audit.runtimeReachableCodes).toContain('CB007')
    expect(audit.runtimeReachableCodes).not.toContain('STRICT_FIRST_H1_DOCUMENT_EMPTY')
    expect(audit.runtimeReachableCodes).not.toContain('CB008')
    expect(audit.runtimeReachableCodes).not.toContain('CB010')
    expect(audit.runtimeReachableCodes).not.toContain('FORMULA_SOURCE_LENGTH_EXCEEDING')
    expect(audit.runtimeReachableCodes).not.toContain('FORMULA_SOURCE_LINE_TOO_LONG')
    expect(audit.invariants.reachablePlusUnreachableEqualsProducer).toBe(true)
    expect(audit.counts.runtimeReachableCodeCount).toBe(144)
  })

  it('severity counts are conserved in baseline and strict modes', () => {
    expect(audit.counts.expandedBySeverity).toEqual({ error: 38, warning: 85, hint: 30 })
    expect(audit.counts.expandedBySeverityStrict).toEqual({ error: 40, warning: 89, hint: 24 })
    expect(audit.counts.producerBySeverity).toEqual({ error: 38, warning: 81, hint: 30 })
    expect(audit.counts.producerBySeverityStrict).toEqual({ error: 40, warning: 85, hint: 24 })
    expect(audit.counts.reachableBySeverity).toEqual({ error: 38, warning: 78, hint: 28 })
    expect(audit.counts.reachableBySeverityStrict).toEqual({ error: 40, warning: 82, hint: 22 })
    for (const [counts, total] of [
      [audit.counts.expandedBySeverity, 153],
      [audit.counts.expandedBySeverityStrict, 153],
      [audit.counts.producerBySeverity, 149],
      [audit.counts.producerBySeverityStrict, 149],
      [audit.counts.reachableBySeverity, 144],
      [audit.counts.reachableBySeverityStrict, 144],
    ] as const) {
      expect(counts.error + counts.warning + counts.hint).toBe(total)
    }
  })

  it('no duplicate expanded codes and every code resolves to a family', () => {
    expect(audit.invariants.noDuplicateExpandedCodes).toBe(true)
    expect(audit.invariants.everyExpandedCodeResolves).toBe(true)
    expect(audit.invariants.everyProducerCodeResolves).toBe(true)
    for (const code of audit.expandedRuntimeCodes) {
      expect(getRuleMeta(code), code).not.toBeNull()
    }
    expect(audit.verifiedRuntimeFamilies).toEqual([])
  })
})
