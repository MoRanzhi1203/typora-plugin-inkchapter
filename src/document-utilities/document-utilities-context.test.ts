import { describe, it, expect } from 'vitest'
import { collectDiagnosticsInput, type DocumentUtilitiesContext } from './document-utilities-context'
import type { ObjectNumberPersistenceFacts } from '../heading-numbering/object-number-persistence'
import type { HeadingNumberPersistenceFacts } from '../heading-numbering/heading-number-persistence'
import { DEFAULT_OBJECT_NUMBERING_CONFIG } from '../heading-numbering/object-numbering-engine'
import { getPresetLevels } from '../heading-numbering/presets'
import type { HeadingNumberingSettings } from '../heading-numbering/heading-types'

function headingSettings(): HeadingNumberingSettings {
  return {
    enabled: true,
    numberingStart: 'h2',
    preset: 'decimal-hierarchical',
    maxDepth: 6,
    levels: getPresetLevels('decimal-hierarchical'),
  }
}

const OBJECT_FACTS: ObjectNumberPersistenceFacts = {
  enabled: true,
  storageMode: 'source',
  policy: 'adopt',
  dedupeProjectedNumbers: true,
  headingSettings: headingSettings(),
  overrideEntries: [],
  counterPolicy: 'skip',
  configs: { ...DEFAULT_OBJECT_NUMBERING_CONFIG },
  ownership: {},
}

const HEADING_FACTS: HeadingNumberPersistenceFacts = {
  enabled: true,
  storageMode: 'render',
  policy: 'adaptive',
  dedupeProjectedNumbers: true,
  settings: headingSettings(),
  overrideEntries: [],
  counterPolicy: 'skip',
  ownership: {},
}

function context(): DocumentUtilitiesContext {
  return {
    authority: {
      getActiveFilePath: () => '/vault/doc.md',
      getDocumentKey: () => 'doc.md',
      getMarkdown: () => '# 文档\n',
      getHeadingChecks: () => ({ enabled: true, elevateHeadingIssues: false, requireTitle: false }),
      vaultRoot: '/vault',
      getCanonicalDuplicateIdentities: () => [],
      getCaptionDuplicateNames: () => [],
    },
    hasActiveDocument: () => true,
  }
}

type StructuralFacts = Parameters<typeof collectDiagnosticsInput>[1]

function structural(extra: Partial<StructuralFacts> = {}): StructuralFacts {
  return {
    headings: [],
    h1Facts: null,
    headingAuthority: null,
    latentAtxMarkers: [],
    figures: [],
    tables: [],
    codes: [],
    formulas: [],
    links: [],
    ...extra,
  } as StructuralFacts
}

describe('collectDiagnosticsInput — persistence facts travel with the input', () => {
  it('forwards the R10 object caption persistence snapshot', () => {
    const input = collectDiagnosticsInput(context(), structural({ objectNumberPersistence: OBJECT_FACTS }))
    // Without this field the figure/table/code/formula number rules never run.
    expect(input.objectNumberPersistence).toBe(OBJECT_FACTS)
  })

  it('still forwards the R09 heading persistence snapshot', () => {
    const input = collectDiagnosticsInput(context(), structural({ headingNumberPersistence: HEADING_FACTS }))
    expect(input.headingNumberPersistence).toBe(HEADING_FACTS)
  })
})
