/**
 * Object numbering FORMAT adaptation — per object kind.
 *
 * Priority (same as headings): an explicit user choice > the document's own
 * reliably detected format > the global default > the built-in default.
 *
 * The detector reads the REAL Markdown source captions (`图 9-9`, `表 1-1`,
 * `代码 1-1`, `（9-9）`) and derives ONLY the format (chapter / section /
 * global, dash / dot). It never judges whether the sampled number is correct —
 * `图 9-9` is wrong numerically but still proves the `图 X-Y` chapter format.
 *
 * Runtime projections written by InkChapter are never an input: the evidence
 * comes exclusively from `scanMarkdownNumberedObjects()` (source text), so the
 * plugin can never infer a format from its own rendered captions.
 */

import type { ObjectNumberingConfig } from './object-numbering-engine'
import type { ObjectNumberingConfigs, NumberedObjectKind } from './object-number-persistence'
import { scanMarkdownNumberedObjects } from './object-number-persistence'
import type { ObjectNumberingPreset } from './numbering-preset-formatter'

export type ObjectNumberingKind = NumberedObjectKind

export interface ObjectNumberingInference {
  preset: ObjectNumberingPreset
  /** The raw source numbers the decision was derived from. */
  samples: string[]
}

export interface ObjectNumberingEvidence {
  kind: ObjectNumberingKind
  numberText: string
}

export interface ObjectNumberingAdaptationResult {
  configs: ObjectNumberingConfigs
  inferred: Record<ObjectNumberingKind, ObjectNumberingInference | null>
}

/** Explicit per-kind format choice, keyed by object kind. */
export type ObjectNumberingFormatExplicit = Record<ObjectNumberingKind, boolean>

const PRESET_TEMPLATE: Readonly<Record<Exclude<ObjectNumberingPreset, 'legacy-custom'>, string>> = {
  global: '{n}',
  'chapter-dot': '{chapter}.{n}',
  'section-dot': '{chapter}.{section}.{n}',
  'chapter-dash': '{chapter}-{n}',
  'section-dash': '{chapter}.{section}-{n}',
}

function normalizeDigits(value: string): string {
  return value
    .replace(/[０-９]/g, ch => String(ch.charCodeAt(0) - 0xff10))
    .replace(/－/g, '-')
    .replace(/．/g, '.')
}

/**
 * Classify ONE source object number into the numbering preset it proves.
 *
 * Order matters: the longest / most specific shapes are tested first so
 * `1.2-3` is never mistaken for `1.2`.
 */
export function classifyObjectNumberText(numberText: string): ObjectNumberingPreset | null {
  const text = normalizeDigits(numberText.trim())
  if (text === '') return null
  if (/^\d+\.\d+-\d+$/.test(text)) return 'section-dash'
  if (/^\d+\.\d+\.\d+$/.test(text)) return 'section-dot'
  if (/^\d+-\d+$/.test(text)) return 'chapter-dash'
  if (/^\d+\.\d+$/.test(text)) return 'chapter-dot'
  if (/^\d+$/.test(text)) return 'global'
  return null
}

/**
 * Infer the preset for one object kind from its source caption numbers.
 *
 * One reliable sample is enough (a single `图 9-9` proves the chapter format).
 * Mixed, contradictory evidence is NOT converted (returns null) so ambiguous
 * documents keep their configured format.
 */
export function inferObjectNumberingPreset(
  numbers: readonly string[],
): ObjectNumberingInference | null {
  const samples: string[] = []
  const counts = new Map<ObjectNumberingPreset, number>()
  for (const raw of numbers) {
    const preset = classifyObjectNumberText(raw)
    if (!preset) continue
    samples.push(raw.trim())
    counts.set(preset, (counts.get(preset) ?? 0) + 1)
  }
  if (counts.size === 0) return null
  let best: ObjectNumberingPreset | null = null
  let bestCount = 0
  let tied = false
  for (const [preset, count] of counts) {
    if (count > bestCount) {
      best = preset
      bestCount = count
      tied = false
    } else if (count === bestCount) {
      tied = true
    }
  }
  if (!best || tied) return null
  // A majority is required when evidence is mixed; unanimous single samples
  // (the common case) always pass.
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0)
  if (bestCount * 2 <= total) return null
  return { preset: best, samples }
}

/** Collect per-kind source object numbers from the REAL Markdown. */
export function collectObjectNumberingEvidence(markdown: string): Record<ObjectNumberingKind, string[]> {
  const evidence: Record<ObjectNumberingKind, string[]> = {
    figure: [],
    table: [],
    code: [],
    formula: [],
  }
  const parsed = scanMarkdownNumberedObjects(markdown)
  for (const object of parsed.objects) {
    const caption = object.caption
    if (!caption || object.blocked || object.definition?.mode === 'manual') continue
    if (caption.numberText.trim() === '') continue
    evidence[object.kind].push(caption.numberText)
  }
  return evidence
}

function withPreset(config: ObjectNumberingConfig, preset: ObjectNumberingPreset): ObjectNumberingConfig {
  if (config.preset === preset) return config
  const template = preset === 'legacy-custom' ? config.template : PRESET_TEMPLATE[preset]
  return { ...config, preset, template }
}

/**
 * Adapt the configured per-kind formats to the document's own source format.
 *
 * Applied ONLY when the user has not explicitly chosen a format for that kind,
 * so an explicit `global` selection is never silently overridden by the
 * document, and an inferred format never changes the numbering VALUE rules
 * (counter scope is expressed by the preset itself).
 */
export function adaptObjectNumberingConfigsFromSource(
  configs: ObjectNumberingConfigs,
  markdown: string,
  explicit: ObjectNumberingFormatExplicit,
  evidence?: Record<ObjectNumberingKind, string[]>,
): ObjectNumberingAdaptationResult {
  const resolvedEvidence = evidence ?? collectObjectNumberingEvidence(markdown)
  const inferred: Record<ObjectNumberingKind, ObjectNumberingInference | null> = {
    figure: null,
    table: null,
    code: null,
    formula: null,
  }
  const next: ObjectNumberingConfigs = { ...configs }
  for (const kind of ['figure', 'table', 'code', 'formula'] as const) {
    const inference = inferObjectNumberingPreset(resolvedEvidence[kind] ?? [])
    inferred[kind] = inference
    if (!inference) continue
    if (explicit[kind]) continue
    next[kind] = withPreset(configs[kind], inference.preset)
  }
  return { configs: next, inferred }
}

/** Does the persisted caption config carry a user-chosen numbering format? */
export function hasExplicitObjectNumberingFormat(raw: unknown): boolean {
  if (raw == null || typeof raw !== 'object') return false
  const record = raw as Record<string, unknown>
  if (Object.prototype.hasOwnProperty.call(record, 'preset')) return true
  if (Object.prototype.hasOwnProperty.call(record, 'template')) return true
  if (Object.prototype.hasOwnProperty.call(record, 'numberingMode')) return true
  if (Object.prototype.hasOwnProperty.call(record, 'numbering')) return true
  return false
}
