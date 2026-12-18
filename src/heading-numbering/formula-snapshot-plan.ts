import type { HeadingNumberingSnapshot } from './heading-snapshot-contract'
import type { ObjectNumberingConfig } from './object-numbering-engine'
import { resolveObjectNumberScope, displayPrefixForPreset, resolveDisplayPrefixScope } from './object-scope-config'
import { resolutionToFormulaContext, type FormulaSemanticResolution } from './formula-semantic-resolution'
import { planFormulaSemanticNumbers } from './formula-semantic-planner'

/** One authority for chapter boundaries, explicit scopes and rendered prefixes. */
export function planSnapshotFormulas(
  snap: HeadingNumberingSnapshot,
  resolutions: readonly FormulaSemanticResolution[],
  cfg: ObjectNumberingConfig,
) {
  const semanticByIdentity = new Map(snap.semantic.map(s => [s.stableIdentity, s]))
  const formulaContexts = resolutions.map(res => {
    const ctx = resolutionToFormulaContext(res)
    if (!ctx) return { chapterOrdinal: null, sectionOrdinal: null, mode: snap.numberingStart }
    const headingState = res.decision !== 'TRANSIENT_UNRESOLVED' && res.headingStableIdentity
      ? semanticByIdentity.get(res.headingStableIdentity) ?? null
      : null
    // R12 — standard presets follow the visible heading number path.
    const presetSpec = displayPrefixForPreset(cfg.preset ?? 'global')
    return {
      ...ctx,
      mode: snap.numberingStart,
      resolvedScope: resolveObjectNumberScope('formula', cfg, headingState, semanticByIdentity),
      displayScope: presetSpec
        ? resolveDisplayPrefixScope('formula', presetSpec.componentCount, presetSpec.style, headingState, semanticByIdentity)
        : null,
    }
  })
  return planFormulaSemanticNumbers(formulaContexts, cfg)
}
