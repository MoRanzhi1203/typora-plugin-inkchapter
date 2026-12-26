/**
 * Object Numbering V2 settings schema + idempotent migration.
 *
 * Migrates legacy `{ enabled, position, prefix, numbering: 'continuous' }`
 * per-type caption settings into the V2 `ObjectNumberingConfig` shape without
 * losing effective rules. Formula presentation is coordinated internally;
 * historical write permissions and implementation preferences are not copied.
 */

import {
  DEFAULT_OBJECT_NUMBERING_CONFIG,
  type ObjectNumberingType,
  type ObjectNumberingConfig,
  type NumberingMode,
  type NumberStyle,
  type ObjectPosition,
} from './object-numbering-engine'
import { migrateLegacyTemplateToPreset, type ObjectNumberingPreset } from './object-numbering-presets'
import { isObjectNumberingPreset } from './numbering-preset-formatter'
import { normalizeObjectNumberingScope } from './object-scope-config'

export const captionNumberControls = [
  { key: 'maintainNumbering', label: '自动维护编号', detail: '按当前文档的写入策略同步题注和引用。关闭后保留原文。' },
  { key: 'showNumbering', label: '显示编号', detail: '控制编辑区题注中的编号，不改变源码或导出。' },
  { key: 'checkNumbering', label: '检测编号', detail: '检查编号及引用号码，始终保留绑定与失联检查。' },
] as const

export interface ObjectNumberingSettings {
  schemaVersion: number
  types: Record<ObjectNumberingType, ObjectNumberingConfig>
}

export const OBJECT_NUMBERING_SCHEMA_VERSION = 2

export function defaultObjectNumberingSettings(): ObjectNumberingSettings {
  return {
    schemaVersion: OBJECT_NUMBERING_SCHEMA_VERSION,
    types: {
      table: { ...DEFAULT_OBJECT_NUMBERING_CONFIG.table },
      figure: { ...DEFAULT_OBJECT_NUMBERING_CONFIG.figure },
      code: { ...DEFAULT_OBJECT_NUMBERING_CONFIG.code },
      formula: { ...DEFAULT_OBJECT_NUMBERING_CONFIG.formula },
    },
  }
}

type LegacyNumbering = string | NumberingMode | undefined

function asNumberingMode(value: LegacyNumbering): NumberingMode {
  if (value === 'reset-h1' || value === 'reset-h2' || value === 'reset-h3' || value === 'chapter-linked' || value === 'custom') {
    return value
  }
  return 'continuous'
}

function asNumberStyle(value: unknown): NumberStyle {
  const styles: NumberStyle[] = ['arabic', 'arabic-padded', 'chinese', 'chinese-financial', 'roman-lower', 'roman-upper', 'alpha-lower', 'alpha-upper']
  return (styles as string[]).includes(value as string) ? (value as NumberStyle) : 'arabic'
}

function asPosition(value: unknown, fallback: ObjectPosition): ObjectPosition {
  return value === 'above' || value === 'below' || value === 'left' || value === 'right' ? value : fallback
}

/** Migrate a single (possibly legacy/partial) type config into V2 shape. */
export function migrateObjectNumberingConfig(
  type: ObjectNumberingType,
  raw: unknown,
): ObjectNumberingConfig {
  const base = DEFAULT_OBJECT_NUMBERING_CONFIG[type]
  const r = (raw ?? {}) as Record<string, unknown>
  const prefix = typeof r.prefix === 'string' ? r.prefix : base.prefix
  const enabled = typeof r.enabled === 'boolean' ? r.enabled : base.enabled
  const numberingMode = asNumberingMode((r.numberingMode ?? r.numbering) as LegacyNumbering)
  const numberStyle = asNumberStyle(r.numberStyle)
  const startAt = typeof r.startAt === 'number' && Number.isFinite(r.startAt) && r.startAt >= 0 ? Math.floor(r.startAt) : base.startAt
  const minDigits = typeof r.minDigits === 'number' ? Math.min(6, Math.max(1, Math.floor(r.minDigits))) : base.minDigits
  const template = typeof r.template === 'string' && r.template.trim() !== '' ? r.template : base.template
  const resetHeadingLevel = r.resetHeadingLevel === 1 || r.resetHeadingLevel === 2 || r.resetHeadingLevel === 3 ? (r.resetHeadingLevel as 1 | 2 | 3) : base.resetHeadingLevel
  const customExpression = typeof r.customExpression === 'string' ? r.customExpression : base.customExpression
  const preset: ObjectNumberingPreset = isObjectNumberingPreset(r.preset)
    ? r.preset
    : migrateLegacyTemplateToPreset(template, type === 'formula' ? 'formula' : undefined)
  // R12: an explicitly saved scope is preserved; legacy configs stay WITHOUT a
  // scope so their existing numbering result is never changed by migration.
  const scope = normalizeObjectNumberingScope(r.scope)

  return {
    enabled,
    ...(type !== 'formula' && typeof r.maintainNumbering === 'boolean' && { maintainNumbering: r.maintainNumbering }),
    ...(type !== 'formula' && typeof r.showNumbering === 'boolean' && { showNumbering: r.showNumbering }),
    ...(type !== 'formula' && typeof r.checkNumbering === 'boolean' && { checkNumbering: r.checkNumbering }),
    prefix,
    position: type === 'formula' ? 'right' : asPosition(r.position, base.position),
    numberingMode,
    numberStyle,
    startAt,
    minDigits,
    template,
    resetHeadingLevel,
    customExpression,
    preset,
    ...(scope ? { scope } : {}),
    ...(type === 'formula' ? { formulaMode: 'inkchapter' as const } : {}),
  }
}

/** Migrate a whole settings object into V2 shape (idempotent). */
export function migrateObjectNumberingSettings(raw: unknown): ObjectNumberingSettings {
  const r = (raw ?? {}) as Record<string, unknown>
  const rawTypes = (r.types ?? {}) as Record<string, unknown>
  return {
    schemaVersion: OBJECT_NUMBERING_SCHEMA_VERSION,
    types: {
      table: migrateObjectNumberingConfig('table', rawTypes.table),
      figure: migrateObjectNumberingConfig('figure', rawTypes.figure),
      code: migrateObjectNumberingConfig('code', rawTypes.code),
      formula: migrateObjectNumberingConfig('formula', rawTypes.formula),
    },
  }
}
