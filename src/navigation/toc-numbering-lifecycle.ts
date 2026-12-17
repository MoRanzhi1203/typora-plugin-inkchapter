import type { TocHeadingTarget, TocNumberingController } from './toc-numbering-controller'

export interface TocNavigationSettings {
  bodyTocVisible?: boolean
  bodyTocNumberingEnabled?: boolean
}

/**
 * Start the native TOC enhancement independently of heading numbering.
 * Heading labels are an optional projection input; the native TOC continues
 * to render directly from Markdown when the numbering service is unavailable.
 */
export function startTocNavigation(options: {
  controller: TocNumberingController
  initialSettings?: TocNavigationSettings
  onSettingsChange: (listener: (settings: TocNavigationSettings | undefined) => void) => void
  onHeadingLabels?: (listener: (targets: readonly TocHeadingTarget[]) => void) => void
  register: (dispose: () => void) => void
  onDispose?: () => void
}): void {
  let active = true
  const applySettings = (settings: TocNavigationSettings | undefined): void => {
    if (!active) return
    options.controller.setDisplayEnabled(
      typeof settings?.bodyTocVisible === 'boolean' ? settings.bodyTocVisible : true,
    )
    options.controller.setNumberingEnabled(
      typeof settings?.bodyTocNumberingEnabled === 'boolean' ? settings.bodyTocNumberingEnabled : true,
    )
  }

  applySettings(options.initialSettings)
  options.controller.start()
  options.register(() => {
    if (!active) return
    active = false
    options.controller.stop()
    options.onDispose?.()
  })
  options.onSettingsChange(applySettings)
  options.onHeadingLabels?.(targets => { if (active) options.controller.sync(targets) })
}
