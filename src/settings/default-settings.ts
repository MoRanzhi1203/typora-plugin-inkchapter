import { SETTINGS_SCHEMA_VERSION } from '../core/settings-schema'
import type { InkChapterSettings } from './settings-model'
import { DEFAULT_UI_SETTINGS } from './ui-defaults'
export { DEFAULT_UI_SETTINGS, resolveUiSettings } from './ui-defaults'
import type { HeadingLevel, HeadingLevelNumberTemplate, FormatLibrary } from '../heading-numbering/heading-types'
import { DEFAULT_HEADING_LEVEL_POSITION, DEFAULT_NAME_CANDIDATES, DEFAULT_PARAGRAPH_LAYOUT } from '../heading-numbering/heading-types'
import { deepCloneSettings } from '../heading-numbering/heading-numbering-scope-store'
import { DEFAULT_CAPTION_SETTINGS } from '../heading-numbering/caption-system'
import { createDefaultNumberingPersistenceConfig } from '../heading-numbering/numbering-persistence-settings'
import { createDefaultObjectNumberPersistenceConfig } from '../heading-numbering/object-number-persistence-settings'
import { DEFAULT_IMAGE_SETTINGS } from '../image-management/image-settings'

const decimalLevels = {} as Record<HeadingLevel, import('../heading-numbering/heading-types').HeadingLevelStyle>
const defaultTemplate: HeadingLevelNumberTemplate = { tokenStyle: 'arabic', prefix: '', suffix: '' }

for (const lv of [1, 2, 3, 4, 5, 6] as HeadingLevel[]) {
  decimalLevels[lv] = {
    enabled: true,
    tokenStyle: 'arabic',
    includeParents: true,
    prefix: '',
    suffix: '',
    separator: '.',
    startAt: 1,
    restartAfterLevel: lv === 1 ? null : (lv - 1) as HeadingLevel,
    formatVariants: { withLevelOne: [], withoutLevelOne: [] },
    levelTemplate: { ...defaultTemplate },
    multilevelFormatVariants: { withLevelOne: [], withoutLevelOne: [] },
    contextualFormatVariants: { withLevelOne: [], withoutLevelOne: [] },
    position: { ...DEFAULT_HEADING_LEVEL_POSITION },
  }
}

const DEFAULT_LAYOUT_CONFIG: import('../heading-numbering/heading-types').HeadingLayoutConfig = {
  textAlign: 'left',
  firstLineIndentEm: 0,
}

function createDefaultLayouts(): import('../heading-numbering/heading-types').HeadingLayoutSettings {
  return {
    h1: { ...DEFAULT_LAYOUT_CONFIG },
    h2: { ...DEFAULT_LAYOUT_CONFIG },
    h3: { ...DEFAULT_LAYOUT_CONFIG },
    h4: { ...DEFAULT_LAYOUT_CONFIG },
    h5: { ...DEFAULT_LAYOUT_CONFIG },
    h6: { ...DEFAULT_LAYOUT_CONFIG },
  }
}

const DEFAULT_FORMAT_LIBRARY: FormatLibrary = {
  version: 1,
  formats: [],
  preferences: {
    hiddenBuiltInPresetIds: [],
    customFormatOrder: [],
  },
}

export const DEFAULT_SETTINGS: InkChapterSettings = {
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  debug: false,
  headingNumberingScopes: {
    schemaVersion: 1,
    globalDefault: {
      enabled: true,
      headingNumberingVisible: true,
      numberingStart: 'h2',
      preset: 'decimal-hierarchical',
      maxDepth: 6,
      levels: decimalLevels,
      headingLayouts: createDefaultLayouts(),
      headingLayoutsByStart: {
        h1: createDefaultLayouts(),
        h2: createDefaultLayouts(),
      },
      customDefinition: deepCloneSettings({
        enabled: true,
        numberingStart: 'h2',
        preset: 'decimal-hierarchical',
        maxDepth: 6,
        levels: decimalLevels,
      }).levels,
    },
    documentOverrides: {},
    globalParagraphLayout: { ...DEFAULT_PARAGRAPH_LAYOUT },
  },
  formatLibrary: DEFAULT_FORMAT_LIBRARY,
  levelRange: {
    defaultMaxLevel: 6,
    documentOverrides: {},
  },
  specialNumbering: {
    unnumberedCounterPolicy: 'skip',
    nameSettings: {
      enabled: true,
      candidates: DEFAULT_NAME_CANDIDATES.map(text => ({ text, enabled: true })),
      matchMode: 'trim',
      matchAction: 'prompt',
    },
  },
  caption: DEFAULT_CAPTION_SETTINGS,
  numberingPersistence: createDefaultNumberingPersistenceConfig(),
  objectNumberingPersistence: createDefaultObjectNumberPersistenceConfig(),
  ui: DEFAULT_UI_SETTINGS,
  image: DEFAULT_IMAGE_SETTINGS,
}
