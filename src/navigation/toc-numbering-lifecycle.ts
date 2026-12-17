import type { TocHeadingTarget, TocNumberingController } from './toc-numbering-controller'

export interface TocNavigationSettings {
  bodyTocVisible?: boolean
  bodyTocOverrides?: Readonly<Record<string, boolean>>
  bodyTocNumberingEnabled?: boolean
}

export function resolveTocVisibility(settings: TocNavigationSettings | undefined, key: string | null): boolean {
  const map = settings?.bodyTocOverrides
  if (key && map && Object.prototype.hasOwnProperty.call(map, key) && typeof map[key] === 'boolean') return map[key]
  return typeof settings?.bodyTocVisible === 'boolean' ? settings.bodyTocVisible : true
}

/**
 * Start the native TOC enhancement independently of heading numbering.
 * Heading labels are an optional projection input; the native TOC continues
 * to render directly from Markdown when the numbering service is unavailable.
 */
export function startTocNavigation(options: {
  controller: TocNumberingController
  initialSettings?: TocNavigationSettings
  documentKey?: () => string | null
  onDocumentChange?: (listener: () => void) => void
  onSettingsChange: (listener: (settings: TocNavigationSettings | undefined) => void) => void
  onHeadingLabels?: (listener: (targets: readonly TocHeadingTarget[]) => void) => void
  register: (dispose: () => void) => void
  onDispose?: () => void
}): void {
  let active = true
  let current = options.initialSettings
  const applySettings = (settings: TocNavigationSettings | undefined): void => {
    if (!active) return
    current = settings
    options.controller.setDisplayEnabled(resolveTocVisibility(settings, options.documentKey?.() ?? null))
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
  options.onDocumentChange?.(() => applySettings(current))
  options.onHeadingLabels?.(targets => { if (active) options.controller.sync(targets) })
}
