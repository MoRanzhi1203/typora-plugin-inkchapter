import type { HeadingNumberingSettings } from './heading-types'

type Preferences = Pick<HeadingNumberingSettings, 'enabled' | 'headingNumberingVisible'>

/** Resolve current preferences at the point of use. Never persist derived flags. */
export function headingNumberingState(settings: Preferences, diagnosticsEnabled = true, moduleEnabled = true) {
  const displayEnabled = settings.headingNumberingVisible !== false
  const autoMaintainEnabled = settings.enabled === true
  const canShowNumbering = moduleEnabled && displayEnabled
  return {
    moduleEnabled, displayEnabled, autoMaintainEnabled,
    canShowNumbering,
    canAutoMaintain: canShowNumbering && autoMaintainEnabled,
    canRefreshNumbering: canShowNumbering,
    canRunNumberingDiagnostics: canShowNumbering && diagnosticsEnabled,
  }
}
