import { collectFigures } from './caption-figure-targets'
import { collectTables } from './caption-table-targets'
import { collectCodeFences } from './caption-code-targets'
import { CaptionProjection } from './caption-projection'
export * from './caption-projection'
export { bindTableCaptionGap } from './caption-table-targets'

/** Full editor: one reconciliation pass over all installed object collectors. */
export class CaptionDomAdapter extends CaptionProjection {
  constructor(root: () => HTMLElement | null) {
    super(root, [collectTables, collectFigures, collectCodeFences])
  }
}
