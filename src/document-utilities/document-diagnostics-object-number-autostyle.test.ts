import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import type { HeadingNumberingSettings } from '../heading-numbering/heading-types'
import { getPresetLevels } from '../heading-numbering/presets'
import { defaultObjectNumberingSettings } from '../heading-numbering/object-numbering-settings'
import { adaptObjectNumberingConfigsFromSource } from '../heading-numbering/object-numbering-format-adaptation'
import type { ObjectNumberingConfigs } from '../heading-numbering/object-number-persistence'
import { computeObjectNumberDiagnosticFacts } from './document-diagnostics-object-number-v1'

function headingSettings(): HeadingNumberingSettings {
  return {
    enabled: true,
    headingStructureMode: 'strict',
    showLevelOneNumber: false,
    preset: 'decimal-hierarchical',
    maxDepth: 6,
    levels: getPresetLevels('decimal-hierarchical'),
  }
}

const FIXTURE = path.join(
  process.cwd(),
  'test',
  'vault',
  'runtime',
  'acceptance',
  'ObjectNumbering-R10-AutoStyle-Run.md',
)

describe('R10 AutoStyle diagnostics', () => {
  it('reports exactly the two wrong object numbers and zero false positives', () => {
    const markdown = fs.readFileSync(FIXTURE, 'utf8').replace(/^\uFEFF/, '')
    const base = defaultObjectNumberingSettings().types
    const baseConfigs: ObjectNumberingConfigs = {
      figure: { ...base.figure },
      table: { ...base.table },
      code: { ...base.code },
      formula: { ...base.formula },
    }
    // No explicit user object format and no caption config in the fixture's
    // settings: the source `图 9-9` / `表 1-1` / `代码 1-1` prove chapter format.
    const { configs } = adaptObjectNumberingConfigsFromSource(baseConfigs, markdown, {
      figure: false,
      table: false,
      code: false,
      formula: false,
    })
    expect(configs.figure.preset).toBe('chapter-dash')
    expect(configs.table.preset).toBe('chapter-dash')
    expect(configs.code.preset).toBe('chapter-dash')

    const diagnostics = computeObjectNumberDiagnosticFacts({
      markdown,
      documentKey: 'doc:autostyle',
      facts: {
        enabled: true,
        storageMode: 'source',
        policy: 'adopt',
        dedupeProjectedNumbers: true,
        headingSettings: headingSettings(),
        overrideEntries: [],
        counterPolicy: 'skip',
        configs,
        ownership: {},
      },
    })

    const numberDiagnostics = diagnostics
      .filter(d => d.metadata?.['reason'] === 'OBJECT_NUMBER_CHAPTER_MISMATCH'
        || d.metadata?.['reason'] === 'OBJECT_NUMBER_MISMATCH')
      .map(d => ({
        kind: d.category,
        line: d.metadata?.['captionLine'],
        detected: d.metadata?.['detectedNumber'],
        expected: d.metadata?.['expectedNumber'],
      }))

    expect(numberDiagnostics).toEqual([
      { kind: 'figure', line: 9, detected: '9-9', expected: '1-1' },
      { kind: 'table', line: 41, detected: '7-7', expected: '2-1' },
    ])
  })
})
