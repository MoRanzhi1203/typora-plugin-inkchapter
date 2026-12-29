import { expect, it } from 'vitest'
import { headingNumberingState } from './heading-numbering-state'

it.each(Array.from({ length: 16 }, (_, n) => n))('derives heading runtime permissions without mutating preferences (%i)', n => {
  const moduleEnabled = Boolean(n & 8), display = Boolean(n & 4), auto = Boolean(n & 2), checks = Boolean(n & 1)
  const preferences = Object.freeze({ enabled: auto, headingNumberingVisible: display })
  expect(headingNumberingState(preferences, checks, moduleEnabled)).toEqual({
    moduleEnabled, displayEnabled: display, autoMaintainEnabled: auto,
    canShowNumbering: n >= 12, canAutoMaintain: moduleEnabled && auto,
    canRefreshNumbering: n >= 12, canRunNumberingDiagnostics: n === 13 || n === 15,
  })
})
