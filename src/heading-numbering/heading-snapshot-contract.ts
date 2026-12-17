import type { HeadingDescriptor, NumberedHeading } from './heading-types'
import type { HeadingStructureMode, SemanticHeadingNumberState } from './semantic-heading-types'

export interface HeadingNumberingSnapshot {
  /** Document identity this snapshot was computed for. */
  documentKey: string
  /** Monotonic revision allocated by the authority. */
  revision: number
  structureMode: HeadingStructureMode
  /** The FULL source heading descriptors (unfiltered by maxDepth). */
  headings: readonly HeadingDescriptor[]
  /** Physical numbered headings (filtered by maxDepth, for display). */
  physical: readonly NumberedHeading[]
  /** Canonical semantic heading states (full structural tree, all depths). */
  semantic: readonly SemanticHeadingNumberState[]
}
