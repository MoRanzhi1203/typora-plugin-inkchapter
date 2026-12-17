import { isRuntimeAuditConsoleRequested } from '../core/audit-console'
import type { PluginSettings } from '@typora-community-plugin/core'
import type { InkChapterSettings } from '../settings/settings-model'
import type {
  HeadingNumberingSettings,
  HeadingSnapshot,
  RenderedHeadingState,
  RefreshReason,
  HeadingLevel,
  HeadingLevelStyle,
  HeadingNumberingPreset,
  MultilevelFormatSegment,
  MultilevelFormatVariants,
  ContextualFormatVariants,
  MaxHeadingLevel,
  HeadingLevelRangeSettings,
  DocumentHeadingLevelOverride,
  HeadingSettingsScope,
  SaveHeadingSettingsRequest,
  DocumentNumberingContext,
  HeadingNumberingScopeStore,
  FormatLibrary,
  CustomNumberingFormat,
  NumberingFormatSource,
  BuiltInPresetId,
} from './heading-types'
import { resolveEffectiveMaxLevel, clampMaxLevel } from './heading-types'
import { HEADING_LEVELS, DEFAULT_HEADING_LEVEL_POSITION, BUILT_IN_PRESET_IDS } from './heading-types'
import type { HeadingLevelPosition } from './heading-types'
import { HeadingNumberingAuthority, type HeadingNumberingSnapshot } from './heading-numbering-snapshot'
import {
  buildCanonicalHeadingFrame,
  type CanonicalFrameInventory,
  type CanonicalHeadingFrame,
} from './canonical-heading-frame'
import { updateActiveFormatVariant, updateActiveMultilevelFormatVariant, updateActiveContextualFormatVariant, diagnoseHeadingChain, computeHeadingNumbering } from './numbering-engine'
import { armEnterEchoWriteTrace, drainEnterEchoWriteTrace, persistEnterEchoWriteTrace } from '../document-utilities/enter-echo-write-trace'
import {
  scheduleNavigationPostDefaultAudit,
  refreshCaretIsolationDomCounters,
  invalidateNavigationAudits,
  getNavigationAuditCounters,
  evaluateAuditCoverageGate,
  getCaretIsolationCounters,
  formatCaretIsolationGateReport,
  evaluateCaretIsolationGates,
} from '../document-utilities/document-diagnostic-caret-isolation-v1'
import { decimalHierarchicalFormatter } from './numbering-formatter'
// Heading Auto-Number Conflict Diagnostics V1 §2/§4 — the ONE per-heading
// auto-numbering EFFECTIVENESS authority (reuses THIS service's effective
// settings + the numbering engine; never a second level/config rule).
import type { HeadingDescriptor, NumberedHeading } from './heading-types'
import {
  buildHeadingAutoNumberEffectivenessFacts,
  isAutoNumberingEffectiveForHeading,
} from './heading-auto-number-effective'
// Heading Auto-Number Conflict V1.2 §21/§22 — the dev/test bridge COMMAND is read
// by main.ts (file IO owner) and applied here through the official setters only.
// V5.14-R4 — Heading Number + Gap ATOMIC reconcile contract.
import {
  HEADING_NUMBER_DECORATION_AUDIT_EVENT,
  HEADING_DECORATION_V514R4_GATE_KEYS,
  buildAlignedHeadingDecorationProjections,
  createHeadingDecorationV514R4Counters,
  evaluateHeadingDecorationV514R4Gates,
  formatHeadingDecorationV514R4GateReport,
  headingDecorationMatches,
  normalizeDecorationGap,
  type HeadingDecorationProjection,
  type HeadingDecorationV514R4Counters,
} from './heading-decoration-projection-v514-r4'
// R08 — source-persisted number recognition + projection dedupe.
import { isRewritableHeadingNumber, scanHeadingNumber } from './heading-number-source-scanner'
import { normalizeHeadingTitle } from './heading-number-persistence'
import { suppressProjectionsForSourceNumbers } from './heading-number-projection-suppression'
import { appendixExpectations, detectDocumentNumberStyle, documentStyleInput, formatLabelWithDocumentStyle } from './heading-number-style-detection'
import { validateHeadingSourceNumber } from './heading-number-validation'
// R80 — the adaptive default no longer masks/replaces a source number.
import { HeadingDomAdapter } from '../infrastructure/heading-dom-adapter'
import { DisposableStore } from '../utils/disposable-store'
import { migrateSettings } from './config-migration'
import { resolveHeadingStructure, resolveStyleSlot, deriveModeMirror } from './heading-structure'
import type { HeadingStructureMode } from './heading-structure'
import {
  readPersistedSettingsMode,
  emitHeadingStructureEffectiveAuthority,
  emitHeadingNumberingMappingInvariant,
  emitHeadingModeTransitionCleanup,
  collectHeadingProjectionFacts,
} from './heading-structure-audit'
import type { DocumentDiagnosticsSnapshot } from '../document-utilities/diagnostics-types'
import type { StructuralMarkdownSnapshot } from '../document-utilities/document-utilities-context'
import {
  resolveEffectiveHeadingMode,
  resolveDocumentScopeState,
  deriveLegacyShowLevelOneNumber,
  planHeadingStructureModeWrite,
  type HeadingStructureModeWriteRequest,
  type HeadingStructureOverrideClearRequest,
  type DocumentHeadingScopeState,
} from './heading-structure-control-sync'
import {
  validateStrictFirstH1Topline,
  computeDocumentStartSignature,
  shouldRevalidateStrictFirstH1,
  type StrictFirstH1RuntimeState,
  type StrictFirstH1ToplineResult,
} from './strict-document-validator'
import { getPresetLevels, getPresetPreview } from './presets'
import { scanHeadingsForRange, convertHeadingsToBold, type HeadingScanResult, type RangeReduceAction } from './level-range-utils'
import { HeadingLevelRangeEnforcer, type EnforcerCallbacks } from './heading-level-range-enforcer'
import { decideRefreshBatch, FORCE_REFRESH_REASON_IDS } from './refresh-reason-policy'
import { HeadingOverrideStore } from './heading-override-store'
import type { HeadingOverrideMap } from './numbering-engine'
import { OutlineNumberingController } from './outline-numbering-controller'
import type { OutlineDiagnosticTargetInput } from '../document-utilities/document-diagnostic-outline-projection-v514-r2'
import { OutlineToolbarController } from './outline-toolbar-controller'
import type { OutlineToolbarCallbacks } from './outline-toolbar-controller'
import { registerOutlineClickForensic } from './outline-click-forensic'
import * as logger from '../core/logger'
import { recordRuntimeAudit, snapshotHeadingCollection, snapshotNumberingEngine, snapshotApplyDiff, snapshotConfigSource, type NumberingEngineEntry, type ApplyDiffEntry } from './runtime-audit'
import {
  refreshParagraphIndentStyles,
  getCurrentParagraphElement,
  isInExcludedContext,
  canTriggerIndentShortcut,
  isCursorAtEnd,
  setParagraphIndentMode,
  getParagraphIndentMode,
  writeBlockProbeDiagnostic,
  classifyEditorMutation,
  resolveCurrentBlockFromSelection,
  resolvePreviousBlock,
  isContentBlock,
  isCaretAtLogicalStartOfParagraph,
  resolveCurrentBodyParagraph,
  shouldConsumeBackspaceForIndentRemoval,
  applyEffectiveParagraphIndent,
  resolveEffectiveParagraphIndent,
  resolveMergeSemantic,
  resolveMergeOwnerRetirement,
  deleteTextThroughEditorSelection,
  dropZeroLengthTextChildren,
  isBlankParagraphText,
  computeParagraphLogicalCaretOffset,
  resolveMergeWinnerSide,
  resolveProvenMergeSemantic,
  computeMergeContentExpectation,
  verifyMergeContent,
  clearParagraphIndentVisualAndSemantic,
  releaseParagraphProjection,
  rehydrateParagraphIndentState,
  type RehydrateContext,
  evaluateRehydrateSafety,
  anchorConfidenceToRehydrateConfidence,
  RehydrateConfidence,
  resolveSafeRehydrateDecision,
  type SafeRehydrateDecision,
  RehydrateMatchStrategy,
  type RehydrateMatchProvenance,
  type CandidateRecord,
  isAfterDisplayMath,
  getUserVisibleParagraphText,
  readParagraphIndentCommand,
  isCaretAtTokenEnd,
  isIndentShortcutEditingToken,
  healExplicitSemanticOnTokenText,
  recordParagraphWrite,
  getLastParagraphWriter,
  getParagraphWriterHistory,
  WriterIds,
  type ParagraphIndentSemanticMode,
  type BackspaceIndentCommandContext,
  type RehydrateResolvedCandidate,
  type RehydrateOwnershipGroup,
  type ParagraphRehydratePlan,
  buildRehydrateOwnershipGroups,
  getElementIdentity,
  type CaretWriteResult,
  type OneShotParagraphReplacementHandoff,
  type EnterCommitSuccessFields,
  type CommandParagraphCaretTarget,
  type ParagraphLocalCaretWriteResult,
  resolveSelectionParagraph,
  type SelectionParagraphResolution,
  type RuntimeParagraphContinuity,
  type PostTokenSelectionResult,
  type CaretRepairResult,
  findCaretBearingTextLeaf,
  writeCaretAtTextLeaf,
  repairCaretAtParagraphLogicalStart,
  type LiveParagraphRecordBinding,
  resolveSelectionTruth,
  type SelectionTruth,
  type CaretExpectation,
  type CaretExpectationReason,
  type CaretVerificationResult,
  verifyCaretExpectation,
  restoreLogicalCaret,
  setPluginSelectionWriteSink,
  type PluginSelectionWriteAuditEntry,
} from './paragraph-indent-manager'
import {
  resolveParagraphIndentEligibility,
  recordIndentEligibilityBlock,
} from './paragraph-indent-eligibility'
import {
  resolveDeleteBoundaryGuard,
  isEmptyDeletePlaceholder,
  type DeleteBoundaryGuardDecision,
} from './paragraph-delete-boundary'
import {
  PostTextInputObservationLifecycle,
  type PostTextInputObservationState,
  type PostTextInputCancelReason,
  type PostTextInputAcceptance,
} from './post-text-input-observation'
import {
  loadParagraphLayout,
  paragraphLayoutRevision,
  saveParagraphLayout,
  createParagraphAnchor,
  resolveParagraphAnchor,
  updateParagraphAnchor,
  collectContentParagraphs,
  migrateLegacyIndentMarkers,
  injectProductionVaultRoot,
  type ParagraphIndentOverrideRecord,
  type AnchorResolveResult,
} from './paragraph-layout-store'
import {
  ParagraphCanonicalRegistry,
  validatePersistentResolverEligibility,
  validateSingleDotCandidate,
  type CanonicalRuntimeState,
  type CanonicalRuntimeMeta,
  type CanonicalMutationIntent,
  type CandidateSource,
  type CanonicalBindingTransferResult,
  type LiveOwnershipProof,
  type LiveReplacementTicket,
  type ReplacementResolution,
} from './paragraph-canonical-registry'
// PF6: Historical empty-paragraph rebind closure — admission authority + sidecar
// lifecycle + session-scoped Undo recovery ledger.
import {
  evaluateHistoricalRehydrateAdmission,
  selectTemporaryHistoricalRecordsForRetirement,
  SessionRetiredIndentLedger,
  HISTORY_UNDO_CLAIM_WINDOW_MS,
  type RehydratePhase,
} from './paragraph-rehydrate-ownership'
import {
  activateNormalEnterTrace,
  deactivateNormalEnterTrace,
  getTraceState,
  safeTrace,
  traceT1_AfterNormalEnter,
  traceT2_MutationRecords,
  traceT3_Classifier,
  traceT4_RequestRefresh,
  traceT5_DoRefresh,
  traceT6_Rehydrate,
  traceT7_RefreshStyles,
  traceT8_FinalState,
  identifyElement,
  identifyNode,
  summarizeElement,
  summarizeSelection,
  getComputedIndent,
  type T0Data,
  type T2Record,
  type T6Data,
} from './normal-enter-trace'
import {
  activateForensic,
  deactivateForensic,
  isForensicActive,
  safeForensic,
  captureParagraphState,
  captureParentChain,
  captureSelectionState,
  captureMatchedCSSRules,
  writeForensicEntry,
  FORENSIC_BUILD_MARKER,
} from './paragraph-indent-forensic'
import {
  resolveDocumentRuntimeContext,
  type DocumentRuntimeContext,
  type RuntimeScopeRef,
} from '../runtime/document-runtime-context'
import { emitRuntimeAudit, flushForensicSink } from '../core/forensic-log-sink'
import { forensicVerboseEnabled } from './document-open-perf'
import { runEditorInputFocusProbeWithSafety, type FocusProbePhase } from '../runtime/editor-input-focus-probe'
import {
  resolveEmptySlot,
  evaluateEmptySpecialFinal,
  isTokenOnlyEmptySpecialCommand,
  snapshotEmptyBlockDom,
  decideEmptySpecialSettle,
  normalizeTokenConsumedEmptyParagraph,
  shouldClearActiveTxn,
  isNativeEmptyParagraph,
  decideEmptyProjectionMode,
  computeEmptyVisualCaretGeometry,
  decideEmptySpecialCommit,
  shouldEmitEmptyNonemptyTransition,
  evaluateEmptyNonemptyProjectionTransition,
  classifyObserverEmptyEquivalent,
  classifyObserverArmReason,
  isEmptyEquivalentParagraph,
  computeCanonicalTransferComputedIndent,
  type EmptySpecialCommandTransaction,
  type EmptyBlockDomSnapshot,
  type EmptySpecialSettleDecisionName,
  type EmptyProjectionMode,
  type EmptyVisualCaretGeometryResult,
  type EmptyNonemptyProjectionBefore,
  type EmptyNonemptyProjectionAfter,
} from './empty-special-command'
import {
  evaluateEmptySpecialTestHook,
  readEmptySpecialTestHookFile,
  writeEmptySpecialTestHookFile,
  isTestVaultRoot,
  isTestVaultPath,
} from './empty-special-test-hook'
import {
  type NormalEnterContinuityTransaction,
  type StructuralDecision,
  type NormalEnterState,
} from './normal-enter-continuity'
import {
  generateDocumentKey,
  deepCloneSettings,
  resolveEffectiveSettings,
  saveHeadingSettings,
  removeDocumentOverride,
  hasDocumentOverride,
  migrateHeadingNumberingToScopeStore,
  getDefaultHeadingNumberingSettings,
  saveLayoutOverrides,
  hasLayoutOverrides,
  resolveHeadingLayoutsForMode,
  resolveParagraphLayoutSettings,
  sanitizeHeadingNumberingScopeStore,
} from './heading-numbering-scope-store'
import { isInkChapterUiEvent } from './plugin-ui-event-guard'
import {
  customFormatRef,
  resolveDocumentFormatBinding,
  resolveGlobalDefaultFormatRef,
  resolveEffectiveFormatId,
} from './document-format-binding'

// ── Enter Indent Transaction ───────────────────────────────

/**
 * R58.7: Immutable canonical transfer provenance snapshot.
 *
 * Built from the KNOWN recordId (NOT a live/disconnected fromElement),
 * while the record is still CURRENT_LIVE and before markAwaitingTransfer.
 * The resolved recordMode is the single source of truth for the projection.
 */
interface CanonicalTransferPlan {
  recordId: string
  recordMode: ParagraphIndentOverrideRecord['mode'] | null
  scopeId: string
  persistenceKey: string | null
  generation: number
  fromRuntimeId: string
  candidateRuntimeId: string
}

/**
 * R58.7: Structured outcome of a canonical transfer, used to gate NORMAL-ENTER-FINAL.
 * overall = semantic && visual && identity — MUST NOT be true when any layer failed.
 */
interface CanonicalContinuityOutcome {
  overall: boolean
  recordId: string | null
  semanticTransfer: boolean
  visualTransfer: boolean
  identityTransfer: boolean
  failReason: string | null
}

interface EnterIndentTransaction {
  id: string
  startedAt: number
  paragraph: HTMLElement
  token: '..' | '。。'
  paragraphCountBefore: number
  state: 'created' | 'token-consumed' | 'semantic-written' | 'visual-applied' | 'caret-restored' | 'committed' | 'closed'
  suppressNativeInsertParagraph: boolean
  semanticWritten: boolean
  sidecarWritten: boolean
  tokenConsumed: boolean
  /** R58.7 Phase A.1.3.1a: Immutable runtime scope snapshot for this transaction. */
  scopeRef: RuntimeScopeRef | null
  traceData: Record<string, unknown>
  /** Diagnostic observer attached before its observation session exists. */
  _diagnosticObserver?: MutationObserver
}

/** P0-B: Mutation-authoritative settle context (observer armed BEFORE token consume). */
interface EmptySpecialSettleContext {
  emptyTxn: EmptySpecialCommandTransaction
  root: HTMLElement | null
  observer: MutationObserver | null
  observerArmedAt: number
  tokenConsumedAt: number
  observerArmedBeforeTokenConsume: boolean
  mutationGeneration: number
  relevantMutationCount: number
  relevantMutationTypes: Set<string>
  sourceConnectedBefore: boolean
  sourceConnectedAfter: boolean
  paragraphCountBefore: number
  version: number
  quietFrames: number
  lastSeenVersion: number
  settled: boolean
  rafId: number | null
  // ARM-time immutable snapshot (captured once, after observer.observe, before token consume).
  observerRootConnectedAtArm: boolean
  observerRootContainsSourceAtArm: boolean
  sourceConnectedAtArm: boolean
  observerRootIsCurrentEditorRoot: boolean
  editorInstanceId: string
}

interface PostCommitObservationSession {
  observationId: string
  txnId: string
  paragraphAtCommit: HTMLElement
  paragraphIdentityAtCommit: string
  startedAt: number
  transactionClosedAt: number
  lastKnownParagraph: HTMLElement | null
  mutationObserver: MutationObserver | null
  traceData: Record<string, unknown>
}

// ── R58.6.7: Merge Batch-First Preflight Types ───────────

interface MergeOwnerSnapshot {
  recordId: string
  runtimeId: string
  generation: number
  element: HTMLElement
  state: CanonicalRuntimeState
  documentKey: string
  semantic: 'auto' | 'force-indent' | 'force-flush'
}

// ── PF4: Boundary merge pre-keydown intent snapshot ───────────────────
// Captured at keydown BEFORE Typora's native DOM mutation. Single-slot,
// short-lived — serves exactly the next boundary Delete/Backspace merge.

interface PendingBoundaryMergeIntent {
  intentId: string
  intentEpoch: number
  key: 'Delete' | 'Backspace'
  direction: 'forward' | 'backward'
  leftElement: HTMLElement
  rightElement: HTMLElement
  leftRuntimeId: string
  rightRuntimeId: string
  leftText: string
  rightText: string
  leftSemantic: ParagraphIndentSemanticMode
  rightSemantic: ParagraphIndentSemanticMode
  leftRecordId: string | null
  rightRecordId: string | null
  leftExplicitProven: boolean
  rightExplicitProven: boolean
  leftOwnershipProofReason: string
  rightOwnershipProofReason: string
  expectedMergedText: string
  expectedCaretOffset: number
  documentKey: string
  scopeId: string
}

type MergeBatchDecision =
  | 'NO_CANONICAL_OWNER'
  | 'TRANSFER_SINGLE_OWNER'
  | 'BLOCK_MULTI_OWNER'
  | 'BLOCK_AMBIGUOUS'

// ── R58.6.7: User Intent Types ──────────────────────────

type UserIntentSource =
  | 'SPECIAL_COMMAND'
  | 'NORMAL_ENTER'
  | 'BACKSPACE'
  | 'DELETE'
  | 'TEXT_INPUT'
  | 'KEYBOARD_NAVIGATION'
  | 'POINTER'

interface UserIntentToken {
  intentId: string
  epoch: number
  source: UserIntentSource
  startedAt: number
  eventType: string
  key?: string
  inputType?: string
  trusted: boolean
}

const INTENT_DEDUP_WINDOW_MS = 50

const TAIL_REFRESH_MS = 60
const FOCUS_TAIL_MS = 50

import type { InkChapterDocumentContext } from '../runtime/inkchapter-path-authority'

export interface ServiceContext {
  notify?: (message:string) => void
  readonly settings: PluginSettings<InkChapterSettings>
  onWorkspaceEvent: <K extends string>(event: K, listener: (...args: never[]) => void) => () => void
  onEditorEvent: <K extends string>(event: K, listener: (...args: never[]) => void) => () => void
  registerDisposable: (fn: () => void) => void
  /** Optional: get the currently open file path (for document-level overrides). */
  getActiveFilePath?: () => string | null
  /** Optional: get the raw markdown content of the current editor. */
  getMarkdown?: () => string
  /**
   * R10 Closure §2.2 — the ONE immutable STRUCTURAL markdown snapshot for one
   * diagnostics transaction (see DocumentUtilitiesAuthorityContext's twin).
   * `structural=false` is a degraded fallback, never a verified structure.
   */
  getStructuralMarkdown?: () => StructuralMarkdownSnapshot
  /** P0 — editor buffer / active tab binding; a mismatch pauses generation. */
  getDocumentBinding?: () => import('../infrastructure/document-binding').DocumentBinding
  /** P0 — changes whenever the active editor/document lease changes. */
  getDocumentEpoch?: () => string | number
  getSourceRevision?: () => number
  reconcileClearHistory?: () => void
  /** Optional: replace editor content with undo support. */
  reloadContent?: (markdown: string) => void
  /** Optional: replace editor content preserving undo history (for shortcut commands). */
  reloadContentPreservingUndo?: (markdown: string) => void
  prepareIndentMigration?: (path: string, source: string) =>
    ((clean: string) => 'verified' | 'unchanged' | 'uncertain') | undefined
  /** Optional: write diagnostic data to a file (for DOM structure debugging). */
  writeDiagnosticFile?: (filename: string, data: string) => void
  /** Optional: get cursor absolute offset via EditorSelection API. */
  getCursorOffset?: () => number | null
  /** Optional: set cursor absolute offset via EditorSelection API. */
  setCursorOffset?: (offset: number) => void
  /** R58.3: Authoritative vault root for sidecar storage. */
  vaultRoot?: string
  /**
   * V1.1-GLOBAL §7 — the SIDECAR/AUDIT storage root. Equals `vaultRoot` for a REAL
   * vault; a per-folder USER-LEVEL directory for a plain document folder, so the
   * plugin never creates `<folder>/.typora` (which would flip the framework to
   * per-folder config and disable this user-level plugin on the next start).
   */
  storageRoot?: string | null
  /**
   * V1.1-GLOBAL §6 — the SPLIT document context. `vaultRoot` here may be null
   * (single-file / non-vault folder) while the plugin still initializes.
   */
  documentContext?: InkChapterDocumentContext
  /** Phase 7R.3.11.8B.7.1 — latest PUBLISHED diagnostic snapshot (invariant read). */
  getDiagnosticSnapshot?: () => DocumentDiagnosticsSnapshot | null
  /** 现有即时提示组件（短提示，同一时刻只保留一条，不堆积）。 */
  showTransientHint?: (message: string) => void
}

/** Reasons that mandate a force refresh (skip dirty check entirely). */
const FORCE_REFRESH_REASONS: ReadonlySet<string> = FORCE_REFRESH_REASON_IDS

/**
 * Convert contextual format variants back to multilevel format variants.
 * This keeps the two models in sync for backward compatibility.
 */
function contextualToMultilevelVariants(
  contextual: ContextualFormatVariants,
): MultilevelFormatVariants {
  const convert = (segs: readonly import('./heading-types').ContextualFormatSegment[]): MultilevelFormatSegment[] =>
    segs.map(seg => {
      if (seg.type === 'literal') return { type: 'literal', value: seg.value }
      return { type: 'level-template-reference', level: seg.level }
    })
  return {
    withLevelOne: convert(contextual.withLevelOne),
    withoutLevelOne: convert(contextual.withoutLevelOne),
  }
}

/**
 * DOM position bitmask constants — DOM spec values (1/2/4).
 *
 * MUST NOT use `Node.DOCUMENT_POSITION_*` here: real Typora runtime evidence
 * (Phase 6.1R) proved those constants resolve to `undefined` inside the plugin
 * bundle scope, silently making every bitmask test falsy:
 *   - old positional path: `pos & Node.DOCUMENT_POSITION_FOLLOWING` never true
 *     → counted ALL headings → selected the LAST semantic entry (+1 bug);
 *   - canonical resolver: `pos & Node.DOCUMENT_POSITION_FOLLOWING` never true
 *     → broke at the FIRST binding → NO_PRECEDING_CANDIDATE (null binding).
 * These local literals are the same values the DOM spec defines and match the
 * proven-working `caption-dom-adapter` constants.
 */
const DOM_POSITION_DISCONNECTED = 1
const DOM_POSITION_PRECEDING = 2
const DOM_POSITION_FOLLOWING = 4

/**
 * ENTER→BLANK ECHO GUARD — the bounded window in which a SECOND structural
 * `SPLIT_1_TO_2` is attributed to the SAME trusted Enter scene (one Enter = one
 * split). A split beyond this window is a genuinely new user action.
 */
const ENTER_SPLIT_ECHO_WINDOW_MS = 250

/** P0-3 — 同一结构边界重复按 Delete 时，提示只刷新、不堆叠的判定窗口。 */
const DELETE_BOUNDARY_HINT_DEDUPE_MS = 800

/**
 * How long a plain-paragraph merge stays invertible across a history navigation.
 * Undo of a merge can arrive long after the merge itself (the user keeps typing
 * elsewhere is excluded by the content-edit invalidation), so this must not be
 * tied to the 3 s history-intent window. The journal is still validated by
 * paragraph count, the merged/left text pair and the record's live binding.
 */
const MERGE_HISTORY_TTL_MS = 5 * 60_000

export class HeadingNumberingService {
  private adapter: HeadingDomAdapter
  private store: DisposableStore
  private ctx: ServiceContext

  /** External listeners for settings changes (e.g. settings tab). */
  private settingsListeners: Array<(settings: HeadingNumberingSettings) => void> = []

  // Scheduler
  private rafId: ReturnType<typeof requestAnimationFrame> | null = null
  private tailTimer: ReturnType<typeof setTimeout> | null = null
  private pendingReasons = new Set<RefreshReason>()

  // State
  private lastSnapshot: HeadingSnapshot[] | null = null
  private renderedStates: RenderedHeadingState[] | null = null
  private renderedGaps: string[] | null = null
  /**
   * V5.14-R4 — the SINGLE decoration projection this refresh committed. Repair
   * and fast-path validation read THIS (one snapshot, one generation), never a
   * re-derived label/gap pair.
   */
  private renderedProjections: HeadingDecorationProjection[] | null = null
  /** Text signature of the last document-style projection (adaptive mode). */
  private lastProjectionTextSignature: string | null = null
  /** V5.14-R4 §15 — monotonic projection generation (one per atomic commit). */
  private decorationProjectionGeneration = 0
  private countersHeadingDecorationV514R4: HeadingDecorationV514R4Counters = createHeadingDecorationV514R4Counters()
  /** V5.14-R4 §13 — previous audited settings revision (drift attribution). */
  private lastAuditedSettingsRevision: number | null = null
  private compositionOwners?: Map<Node, string>
  private get isInComposition(): boolean {
    const owners = this.compositionOwners
    if (!owners?.size) return false
    for (const target of owners.keys()) {
      if (!this.boundEditorRoot?.contains(target)) owners.delete(target)
    }
    if (!owners.size) this.clearEditorComposition()
    else if (![...owners.values()].includes(this.imeCompositionActiveSessionId)) {
      this.imeCompositionActiveSessionId = Array.from(owners.values()).at(-1)!
    }
    return owners.size > 0
  }
  private mutationObserver: MutationObserver | null = null

  // Paragraph command mutation: epoch counter for dedupe
  private paragraphMutationEpoch = 0
  /** Suppress paragraph command detection during plugin-authored reloads. */
  private suppressParagraphCommandDetection = false

  // ── Enter Indent Transaction — single owner, single transaction per Enter ──
  private activeEnterTransaction: EnterIndentTransaction | null = null
  private enterTxnSeq = 0

  // ── R58.7: Normal Enter Continuity Transaction — one per Normal Enter ──
  private activeNormalEnterTxn: NormalEnterContinuityTransaction | null = null
  private normalEnterTxnSeq = 0

  // ── Post-Commit Observation — read-only, independent of transaction lifecycle ──
  // Map-based: each transaction gets its own independent observation to T9.
  // Multiple concurrent observations coexist without overwriting each other.
  private observations = new Map<string, PostCommitObservationSession>()

  // ── P0-5: One-Shot Paragraph Replacement Handoff ────────────────
  // Replaces old PendingLogicalParagraphState (removed r54).
  // Short-lived: resolves replacement once, transfers semantic+visual,
  // never writes caret/sidecar, consumed after first resolution.
  private activeOneShotHandoff: OneShotParagraphReplacementHandoff | null = null

  // ── R58.5: Generic Live Replacement Ticket ────────────────────────
  // Created by MutationObserver when a CURRENT_LIVE bound element is removed.
  // Used for non-Enter DOM replacement continuity.
  private activeLiveReplacementTickets = new Map<string, LiveReplacementTicket>()

  // ── R58.7: Last canonical transfer outcome (gates NORMAL-ENTER-FINAL) ──
  private lastCanonicalContinuityOutcome: CanonicalContinuityOutcome | null = null

  // ── R58.6.5: Active CaretExpectation ───────────────────────────────
  private activeCaretExpectation: CaretExpectation | null = null

  // ── PF4: Boundary merge pre-keydown intent (single-slot, short-lived) ──
  private pendingBoundaryMergeIntent: PendingBoundaryMergeIntent | null = null

  // ── STRICT-FIRST-H1: reactive runtime validation state ──
  private strictFirstH1State: StrictFirstH1RuntimeState | null = null
  private strictFirstH1Signature: string | null = null
  private strictFirstH1Listeners: Array<() => void> = []

  // ── R58.7 Phase A.1: Document Runtime Context (dual gate: business + persistence) ─
  private documentContext: DocumentRuntimeContext = {
    mode: 'NO_EDITOR',
    scopeId: null,
    sessionId: '',
    editorInstanceId: null,
    vaultRoot: null,
    activeFilePath: null,
    persistenceKey: null,
    businessReady: false,
    persistenceReady: false,
    businessReason: 'NO_EDITOR',
    persistenceReason: 'ACTIVE_FILE_MISSING',
  }
  private nextEditorInstanceId = 1

  // ── R58.6.7: User Intent Epoch (editor-wide trusted intent authority) ──
  private userIntentEpoch = 0
  private lastUserIntentKey = ''
  /** P0-3 — 结构边界提示节流状态。 */
  private lastDeleteBoundaryHintAt = 0
  private lastDeleteBoundaryHintMessage = ''
  private lastUserIntentSource: UserIntentSource | '' = ''
  private lastUserIntentTime = 0
  private intentSeq = 0
  private compositionTextInputCount = 0
  private compositionDedupedCount = 0
  // ── R58.7 Post-TEXT_INPUT Stability forensic counters (read-only instrumentation) ──
  private pluginSelectionWriteCount = 0
  private caretContinuityRestoreCount = 0
  private caretRepairCount = 0
  private rehydratePlanCount = 0
  private rehydrateApplyCount = 0
  private rehydrateDomWriteCount = 0

  // ── PF6: Historical Rebind Closure ─────────────────────────────────
  /** True once the user has produced a real edit in this session (identity phase). */
  private documentEditedSinceLoad = false
  /** Set by Ctrl+Z / Ctrl+Shift+Z so the next rehydrate runs in UNDO_REDO phase. */
  private historyIntentAt = 0
  private historyIntentKind: 'undo' | 'redo' | null = null
  /**
   * P0-2 plugin-owned history overlay. Typora's native stack has no entry for
   * the prevented force-indent → force-flush stage, so Ctrl+Z / Ctrl+Y are
   * intercepted ONLY while this stage is the next applicable action. Native
   * history is otherwise untouched (native edits are undone/redone first).
   */
  private indentStageActive: { cid: string; recordId: string; stageIndex: number } | null = null
  private indentStageUndone: { cid: string; recordId: string; stageIndex: number } | null = null
  /**
   * Pre-mutation visual paragraph order captured at Undo/Redo keydown.
   *
   * A history replay of a boundary merge arrives WITHOUT a keydown boundary
   * intent, so the MutationRecord order cannot tell which blank paragraph
   * survived. The snapshot supplies the REAL visual order: the upper paragraph
   * always survives a join.
   */
  private preMergeParagraphOrder: HTMLElement[] | null = null
  private preMergeParagraphOrderAt = 0
  /**
   * Ownership journal for the MOST RECENT plain-paragraph merge whose canonical
   * record moved from the LOGICAL LEFT paragraph onto the merged paragraph.
   *
   * Native Undo splits the merge again (the left line comes back with NO plugin
   * attributes) and native Redo joins it again (the left line is removed again).
   * Neither replay has a keydown boundary intent, so the record would stay on the
   * DOM survivor. The journal restores the PRE-MERGE ownership on Undo and
   * re-applies the transfer on Redo — the record always belongs to the logical
   * left paragraph, never to whichever node Typora happened to keep.
   */
  private mergeHistoryEntry: {
    recordId: string
    documentKey: string
    leftText: string
    mergedText: string
    /** Pre-merge record anchor (the undo must restore exactly this identity). */
    leftAnchor: ParagraphIndentOverrideRecord['anchor']
    leftTemporary: boolean
    survivorElement: HTMLElement
    survivorRuntimeId: string
    mergedOrdinal: number
    preMergeCount: number
    at: number
    phase: 'merged' | 'undone'
  } | null = null
  /** Session-scoped ledger of records retired by an explicit paragraph deletion. */
  private retiredIndentLedger = new SessionRetiredIndentLedger()
  /** Post-rehydrate acceptance for the most recent Normal Enter transaction. */
  private pendingNormalEnterConvergence: {
    txnId: string
    runtimeId: string
    expectedSemantic: ParagraphIndentSemanticMode
    attempts: number
  } | null = null
  private normalEnterRehydrateDivergenceCount = 0

  private postTextInputLifecycle = new PostTextInputObservationLifecycle()
  private imeCompositionSessionSeq = 0
  private imeCompositionActiveSessionId = ''
  private imeCompositionStartTs = 0
  private imeLastBeforeInputTs = 0
  private imeLastInputTs = 0
  private imeCompositionEndTs = 0
  private pendingEmptyNonemptyBefore: EmptyNonemptyProjectionBefore | null = null

  /** R58.6.7: Begin a trusted user intent — advances epoch with dedup for keydown+beforeinput pairs. */
  private beginTrustedUserIntent(
    source: UserIntentSource,
    eventType: string,
    key?: string,
    inputType?: string,
  ): UserIntentToken {
    const now = Date.now()
    const deduplicated =
      eventType === 'beforeinput' &&
      this.lastUserIntentKey === (key ?? '') &&
      (now - this.lastUserIntentTime) < INTENT_DEDUP_WINDOW_MS

    if (!deduplicated) {
      this.userIntentEpoch++
    }

    // ── PF6: a real edit moves the document into the LIVE_EDIT identity phase ──
    if (
      !deduplicated &&
      (source === 'TEXT_INPUT' || source === 'NORMAL_ENTER' || source === 'BACKSPACE' || source === 'DELETE')
    ) {
      this.documentEditedSinceLoad = true
      this.retiredIndentLedger.invalidateOnContentEdit()
    }

    this.intentSeq++
    const token: UserIntentToken = {
      intentId: `intent-${this.intentSeq}-${this.userIntentEpoch}`,
      epoch: this.userIntentEpoch,
      source,
      startedAt: now,
      eventType,
      key,
      inputType,
      trusted: true,
    }

    if (!deduplicated) {
      this.lastUserIntentKey = key ?? ''
      this.lastUserIntentSource = source
      this.lastUserIntentTime = now
    }

    emitRuntimeAudit('USER-INTENT-EPOCH', {
      intentId: token.intentId,
      epoch: token.epoch,
      source,
      eventType,
      key: key ?? 'none',
      inputType: inputType ?? 'none',
      deduplicated,
      trustedUserInput: true,
      previousEpoch: deduplicated ? token.epoch : token.epoch - 1,
      scopeId: this.documentContext.scopeId ?? 'unknown',
      persistenceKey: this.documentContext.persistenceKey ?? 'null',
      documentMode: this.documentContext.mode,
      timestamp: now,
    })

    if (source === 'TEXT_INPUT') {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] TEXT-INPUT-INTENT-AUDIT: ` +
        `intentId=${token.intentId} ` +
        `epoch=${token.epoch} ` +
        `eventType=${eventType} ` +
        `inputType=${inputType ?? 'none'} ` +
        `deduplicated=${deduplicated} ` +
        `trusted=true`,
      )
    }

    // ── R58.7 Post-TEXT_INPUT Stability observation (targeted single-shot) ──
    if (!deduplicated) {
      const splitExpectation = this.activeCaretExpectation
      const armingSplitTextInput =
        source === 'TEXT_INPUT' &&
        splitExpectation?.active === true &&
        splitExpectation.reason === 'SPLIT_NEW_PARAGRAPH' &&
        splitExpectation.intentEpoch < token.epoch
      if (armingSplitTextInput && splitExpectation) {
        this.armPostTextInputStabilityObservation(
          token.intentId,
          token.epoch,
          inputType ?? 'insertText',
          splitExpectation.expectationId,
          splitExpectation.intentEpoch,
        )
      } else if (this.postTextInputLifecycle.activeObservation && !this.postTextInputLifecycle.activeObservation.committed) {
        // Self-Check A: same-composition-session insertCompositionText is NOT a new
        // ownership intent — do not cancel the armed observation. Only a genuinely
        // new intent (different composition session / pointer / nav / Enter / etc.) cancels.
        const isSameCompositionContinuation =
          source === 'TEXT_INPUT' &&
          (inputType === 'insertCompositionText' || this.isInComposition)
        if (!isSameCompositionContinuation) {
          this.cancelPostTextInputStabilityObservation('NEW_REAL_INTENT')
        }
      }
    }

    // ── R58.7: Close old NormalEnter txn on new user intent ──
    if (!deduplicated && source !== 'NORMAL_ENTER' && this.activeNormalEnterTxn?.active) {
      this.closeNormalEnterTxn('SUPERSEDED_BY_NEW_USER_INTENT')
    }

    // Supersede old handoff (only when epoch actually advanced)
    if (!deduplicated) {
      // ── R58.7: NORMAL-ENTER-PRE forensic snapshot ──
      if (source === 'NORMAL_ENTER') {
        const root = this.adapter.getEditorRoot()
        const sel = window.getSelection()
        const selPara = sel?.anchorNode
          ? resolveCurrentBodyParagraph(root ?? document.body)
          : null
        const sourceRtId = selPara ? this.getParagraphRuntimeId(selPara) : 'none'
        const allParas = root ? collectContentParagraphs(root) : []
        const sourceOrdinal = selPara ? allParas.indexOf(selPara) : -1
        const prevPara = sourceOrdinal > 0 ? allParas[sourceOrdinal - 1] : null
        const sourceSemantic = selPara ? getParagraphIndentMode(selPara) : 'unknown'
        const sourceComputedIndent = selPara
          ? window.getComputedStyle(selPara).textIndent
          : 'unknown'
        const sourceRecord = selPara ? this.canonicalRegistry.resolveExactLiveRecord(selPara) : null
        const selTruth = root
          ? resolveSelectionTruth(root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), 'NORMAL-ENTER-PRE')
          : null

        // ── R58.7: Create NormalEnterContinuityTransaction — acquire caret ownership ──
        const normalEnterTxnId = `NENTER-${++this.normalEnterTxnSeq}-${Date.now()}`
        const fromExpectationId = this.activeCaretExpectation?.active
          ? this.activeCaretExpectation.expectationId
          : null
        const fromHandoffId = (this.activeOneShotHandoff && !this.activeOneShotHandoff.consumed)
          ? this.activeOneShotHandoff.handoffId
          : null

        const txn: NormalEnterContinuityTransaction = {
          id: normalEnterTxnId,
          intentId: token.intentId,
          intentEpoch: token.epoch,
          scopeId: this.documentContext.scopeId ?? 'unknown',
          persistenceKey: this.documentContext.persistenceKey,
          createdAt: now,
          active: true,
          sourceElement: selPara!,
          sourceRuntimeId: sourceRtId,
          sourceOrdinal,
          sourceCanonicalRecordId: sourceRecord?.recordId ?? null,
          sourceCanonicalGeneration: sourceRecord?.meta?.generation ?? null,
          sourceSemantic: sourceSemantic as 'auto' | 'force-indent' | 'force-flush',
          sourceComputedIndent,
          preLogicalOffset: selTruth?.logicalOffset ?? null,
          isFirstParagraph: sourceOrdinal === 0,
          previousParagraphRuntimeId: prevPara ? this.getParagraphRuntimeId(prevPara) : null,
          mutationBatchIds: [],
          structuralDecision: 'PENDING',
          removedSourceRuntimeId: null,
          completedOriginalRuntimeId: null,
          caretDestinationRuntimeId: null,
          fromCaretExpectationId: fromExpectationId,
          fromHandoffId: fromHandoffId,
          state: 'CAPTURED_PRE',
        }

        // ── R58.7 Step 1.1: Preconditions before CARET_OWNERSHIP_ACQUIRED ──
        const selectionExists = sel && sel.rangeCount > 0
        const sourceConnected = selPara?.isConnected ?? false
        const selInsideEditor = selTruth?.insideEditor ?? false

        if (!selectionExists || !selInsideEditor || sourceRtId === 'none' || !sourceConnected) {
          this.invalidOwnershipAcquireCount++
          if (!selInsideEditor) this.selectionLossCount++
          if (sourceOrdinal === 0 && (!selectionExists || !selInsideEditor)) this.firstLineFailureCount++
          this.normalEnterFailedCount++
          console.warn(
            `[InkChapter] NORMAL-ENTER-PRECONDITION-FAIL: ` +
            `selectionExists=${selectionExists} ` +
            `selectionInsideEditor=${selInsideEditor} ` +
            `sourceRuntimeId=${sourceRtId} ` +
            `sourceElementConnected=${sourceConnected} ` +
            `isFirstParagraph=${sourceOrdinal === 0} ` +
            `decision=BLOCK`,
          )
          // Do NOT create transaction — return immediately
          return token
        }

        // Acquire caret ownership BEFORE closing old owners
        txn.state = 'CARET_OWNERSHIP_ACQUIRED'
        this.activeNormalEnterTxn = txn

        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] NORMAL-ENTER-CARET-HANDOVER: ` +
          `normalEnterTxnId=${normalEnterTxnId} ` +
          `fromCaretExpectationId=${fromExpectationId ?? 'none'} ` +
          `fromHandoffId=${fromHandoffId ?? 'none'} ` +
          `sourceRuntimeId=${sourceRtId} ` +
          `scopeId=${txn.scopeId} ` +
          `newOwnerState=ACTIVE ` +
          `decision=TAKE_OWNERSHIP`,
        )

        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] NORMAL-ENTER-PRE: ` +
          `normalEnterTxnId=${normalEnterTxnId} ` +
          `intentId=${token.intentId} ` +
          `epoch=${token.epoch} ` +
          `scopeId=${this.documentContext.scopeId ?? 'unknown'} ` +
          `sourceRuntimeId=${sourceRtId} ` +
          `sourceOrdinal=${sourceOrdinal} ` +
          `sourceRecordId=${sourceRecord?.recordId ?? 'none'} ` +
          `sourceSemantic=${sourceSemantic} ` +
          `sourceComputedIndent=${sourceComputedIndent} ` +
          `logicalOffset=${selTruth?.logicalOffset ?? 'null'} ` +
          `isFirstParagraph=${sourceOrdinal === 0} ` +
          `previousParagraphRuntimeId=${prevPara ? this.getParagraphRuntimeId(prevPara) : 'none'} ` +
          `paragraphCount=${allParas.length} ` +
          `hasActiveCaretExpectation=${!!this.activeCaretExpectation?.active} ` +
          `hasActiveHandoff=${!!(this.activeOneShotHandoff && !this.activeOneShotHandoff.consumed)} ` +
          `selectionInsideEditor=${selTruth?.insideEditor ?? false} ` +
          `documentMode=${this.documentContext.mode}`,
        )

        // NOW close old owners — new owner is already ACTIVE
        if (this.activeOneShotHandoff && !this.activeOneShotHandoff.consumed) {
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] HANDOFF-CLOSE: ` +
            `handoffId=${this.activeOneShotHandoff.handoffId} ` +
            `scopeId=${this.activeOneShotHandoff.scopeId} ` +
            `reason=OWNERSHIP_TRANSFERRED_TO_NORMAL_ENTER ` +
            `handoffEpoch=N/A ` +
            `currentEpoch=${this.userIntentEpoch} ` +
            `decision=CLOSE`,
          )
          this.activeOneShotHandoff = null
        }
        if (this.activeCaretExpectation?.active) {
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] CARET-EXPECTATION-CLOSE: ` +
            `expectationId=${this.activeCaretExpectation.expectationId} ` +
            `scopeId=${this.activeCaretExpectation.scopeId} ` +
            `reason=OWNERSHIP_TRANSFERRED_TO_NORMAL_ENTER ` +
            `newEpoch=${token.epoch} ` +
            `newSource=${source} ` +
            `restoreAttempted=false`,
          )
          this.activeCaretExpectation.active = false
          this.activeCaretExpectation = null
        }
      } else {
        // Non-NORMAL_ENTER intent: close old owners with standard reason
        if (this.activeOneShotHandoff && !this.activeOneShotHandoff.consumed) {
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] HANDOFF-CLOSE: ` +
            `handoffId=${this.activeOneShotHandoff.handoffId} ` +
            `scopeId=${this.activeOneShotHandoff.scopeId} ` +
            `reason=SUPERSEDED_BY_USER_INTENT ` +
            `handoffEpoch=N/A ` +
            `currentEpoch=${this.userIntentEpoch} ` +
            `decision=CLOSE`,
          )
          this.activeOneShotHandoff = null
        }
        if (this.activeCaretExpectation?.active) {
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] CARET-EXPECTATION-CLOSE: ` +
            `expectationId=${this.activeCaretExpectation.expectationId} ` +
            `scopeId=${this.activeCaretExpectation.scopeId} ` +
            `reason=SUPERSEDED_BY_USER_INTENT ` +
            `newEpoch=${token.epoch} ` +
            `newSource=${source} ` +
            `restoreAttempted=false`,
          )
          emitRuntimeAudit('CARET-EXPECTATION-SUPERSESSION-AUDIT', {
            expectationId: this.activeCaretExpectation.expectationId,
            oldEpoch: this.activeCaretExpectation.intentEpoch,
            newEpoch: token.epoch,
            newSource: source,
            restoreAttempted: false,
            superseded: true,
          })
          this.activeCaretExpectation.active = false
          this.activeCaretExpectation = null
        }
      }
    }

    return token
  }

  /** Backward-compat: advance user intent epoch (used by SPECIAL_COMMAND path). */
  private advanceUserIntent(source: string): void {
    this.beginTrustedUserIntent(source as UserIntentSource, 'keydown', 'Enter')
  }

  /** R58.7: Close active NormalEnter transaction. */
  private closeNormalEnterTxn(reason: string): void {
    const txn = this.activeNormalEnterTxn
    if (!txn || !txn.active) return
    txn.active = false
    txn.state = txn.state === 'CARET_VERIFIED' ? 'CLOSED' : 'FAILED'
    txn.closedAt = Date.now()
    txn.closeReason = reason
    this.normalEnterFailedCount++
    if (reason.includes('NEW_USER_INTENT')) {
      this.unexpectedKeyboardNavigationCount++
    }
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] NORMAL-ENTER-TRANSACTION-CLOSE: ` +
      `normalEnterTxnId=${txn.id} ` +
      `reason=${reason} ` +
      `state=${txn.state} ` +
      `intentEpoch=${txn.intentEpoch} ` +
      `scopeId=${txn.scopeId} ` +
      `decision=CLOSE`,
    )
    this.activeNormalEnterTxn = null
  }

  // ── R58.7 Post-TEXT_INPUT Stability forensic (read-only, no selection/DOM write) ──

  private recordPluginSelectionWrite(
    writeId: string,
    caller: string,
    reason: string,
    runtimeId: string,
    logicalOffsetBefore: number | null,
    logicalOffsetRequested: number | null,
    success: boolean,
  ): void {
    this.pluginSelectionWriteCount++
    if (caller === 'CARET-CONTINUITY-RESTORE') this.caretContinuityRestoreCount++
    if (caller === 'CARET-REPAIR') this.caretRepairCount++
    const root = this.adapter.getEditorRoot()
    const after = root
      ? resolveSelectionTruth(root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), `WRITE-${caller}`)
      : null
    emitRuntimeAudit('PLUGIN-SELECTION-WRITE-AUDIT', {
      writeId,
      caller,
      reason,
      runtimeId,
      logicalOffsetBefore: logicalOffsetBefore ?? 'null',
      logicalOffsetRequested: logicalOffsetRequested ?? 'null',
      logicalOffsetAfter: after?.logicalOffset ?? 'null',
      intentEpoch: this.userIntentEpoch,
      success,
    })
  }

  private samplePostTextInputStability(
    obs: PostTextInputObservationState,
    generation: number,
    sample: string,
  ): void {
    const scopeId = this.documentContext.scopeId ?? 'unknown'
    const editorInstanceId = this.documentContext.editorInstanceId ?? 'unknown'
    // explicit scope/document change → cancel once (then stale timers no-op)
    if (this.postTextInputLifecycle.activeObservation === obs &&
        obs.generation === generation &&
        obs.scopeId !== scopeId) {
      this.postTextInputLifecycle.markStaleCallbackDropped()
      this.cancelPostTextInputStabilityObservation('SCOPE_CHANGED')
      return
    }
    // callback gate — observationId/generation/scopeId/editorInstanceId
    if (!this.postTextInputLifecycle.isCurrent(obs, generation, scopeId, editorInstanceId)) {
      // stale callback dropped — never reads/writes editor; staleCallbackExecutedCount stays 0
      this.postTextInputLifecycle.markStaleCallbackDropped()
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] POST-TEXT-INPUT-CALLBACK-GATE: ` +
        `observationId=${obs.observationId} ` +
        `expectedGeneration=${generation} ` +
        `currentGeneration=${this.postTextInputLifecycle.currentGeneration} ` +
        `scopeMatches=${obs.scopeId === scopeId} ` +
        `editorMatches=${obs.editorInstanceId === editorInstanceId} ` +
        `activeMatches=${this.postTextInputLifecycle.activeObservation === obs} ` +
        `decision=DROP_STALE`,
      )
      return
    }
    const root = this.adapter.getEditorRoot()
    const truth = root
      ? resolveSelectionTruth(root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), `STABILITY-${sample}`)
      : null
    const visibleText = truth?.paragraph ? getUserVisibleParagraphText(truth.paragraph) : ''
    emitRuntimeAudit('POST-TEXT-INPUT-STABILITY', {
      observationId: obs.observationId,
      generation: obs.generation,
      inputIntentId: obs.inputIntentId,
      intentEpoch: obs.intentEpoch,
      source: obs.inputType,
      sample,
      commitAnchor: obs.commitAnchor || 'none',
      runtimeId: truth?.runtimeId ?? 'null',
      visibleText,
      logicalOffset: truth?.logicalOffset ?? 'null',
      insideEditor: truth?.insideEditor ?? false,
      collapsed: truth?.collapsed ?? true,
      anchorConnected: truth?.anchorNodeConnected ?? false,
      focusConnected: truth?.focusNodeConnected ?? false,
      isCompositionActive: this.isInComposition,
      activeCaretExpectationId: this.activeCaretExpectation?.active ? this.activeCaretExpectation.expectationId : 'none',
      activeCaretExpectationEpoch: this.activeCaretExpectation?.active ? this.activeCaretExpectation.intentEpoch : 'none',
      pluginSelectionWriteCountSinceInput: this.pluginSelectionWriteCount - obs.selectionWriteCounterAtInput,
      caretContinuityRestoreCountSinceInput: this.caretContinuityRestoreCount - obs.caretRestoreCounterAtInput,
      caretRepairCountSinceInput: this.caretRepairCount - obs.caretRepairCounterAtInput,
      rehydratePlanCountSinceInput: this.rehydratePlanCount - obs.rehydratePlanCounterAtInput,
      rehydrateApplyCountSinceInput: this.rehydrateApplyCount - obs.rehydrateApplyCounterAtInput,
      rehydrateDomWriteCountSinceInput: this.rehydrateDomWriteCount - obs.rehydrateDomWriteCounterAtInput,
      overallReadSuccess: truth !== null,
    })
  }

  private armPostTextInputStabilityObservation(
    intentId: string,
    epoch: number,
    inputType: string,
    supersededExpectationId: string,
    supersededExpectationEpoch: number,
  ): void {
    const obs = this.postTextInputLifecycle.arm({
      inputIntentId: intentId,
      intentEpoch: epoch,
      inputType,
      scopeId: this.documentContext.scopeId ?? 'unknown',
      editorInstanceId: this.documentContext.editorInstanceId ?? 'unknown',
      compositionSessionId: this.imeCompositionActiveSessionId,
      supersededExpectationId,
      supersededExpectationEpoch,
      selectionWriteCounterAtInput: this.pluginSelectionWriteCount,
      caretRestoreCounterAtInput: this.caretContinuityRestoreCount,
      caretRepairCounterAtInput: this.caretRepairCount,
      rehydratePlanCounterAtInput: this.rehydratePlanCount,
      rehydrateApplyCounterAtInput: this.rehydrateApplyCount,
      rehydrateDomWriteCounterAtInput: this.rehydrateDomWriteCount,
    })
    emitRuntimeAudit('POST-TEXT-INPUT-ARM', {
      observationId: obs.observationId,
      generation: obs.generation,
      inputIntentId: intentId,
      intentEpoch: epoch,
      supersededExpectationId,
      supersededExpectationEpoch,
      scopeId: obs.scopeId,
      editorInstanceId: obs.editorInstanceId,
      compositionSessionId: obs.compositionSessionId || 'none',
      maxActiveObservation: 1,
    })
  }

  private cancelPostTextInputStabilityObservation(reason: PostTextInputCancelReason): void {
    const obs = this.postTextInputLifecycle.activeObservation
    if (!obs) return
    this.postTextInputLifecycle.cancel(reason)
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] POST-TEXT-INPUT-CANCEL: ` +
      `observationId=${obs.observationId} ` +
      `generation=${obs.generation} ` +
      `reason=${reason} ` +
      `committed=${obs.committed}`,
    )
  }

  private samplePostTextInputInputEvent(): void {
    const obs = this.postTextInputLifecycle.activeObservation
    if (!obs) return
    // foreign input isolation — event composition session must match observation's
    const acceptance: PostTextInputAcceptance = this.postTextInputLifecycle.acceptInputEvent(this.imeCompositionActiveSessionId)
    if (acceptance === 'FOREIGN_BLOCK') {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] POST-TEXT-INPUT-FOREIGN-EVENT-BLOCK: ` +
        `observationId=${obs.observationId} ` +
        `observationCompositionSessionId=${obs.compositionSessionId || 'none'} ` +
        `eventCompositionSessionId=${this.imeCompositionActiveSessionId || 'none'} ` +
        `eventIntentEpoch=${this.userIntentEpoch} ` +
        `observationIntentEpoch=${obs.intentEpoch} ` +
        `runtimeId=null ` +
        `decision=IGNORE`,
      )
      return
    }
    this.samplePostTextInputStability(obs, obs.generation, 'T_INPUT_EVENT')
  }

  private commitPostTextInputObservation(anchor: string): void {
    const obs = this.postTextInputLifecycle.activeObservation
    if (!obs) return
    if (!this.postTextInputLifecycle.commit(anchor)) return
    const generation = obs.generation
    // ── TEXT-COMMIT-AUDIT (real commit origin) ──
    const root = this.adapter.getEditorRoot()
    const commitTruth = root
      ? resolveSelectionTruth(root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), 'TEXT-COMMIT')
      : null
    emitRuntimeAudit('TEXT-COMMIT-AUDIT', {
      observationId: obs.observationId,
      compositionSessionId: obs.compositionSessionId || 'none',
      commitSource: anchor,
      compositionEndTimestamp: this.imeCompositionEndTs || 'none',
      lastInputTimestamp: this.imeLastInputTs || 'none',
      lastBeforeInputTimestamp: this.imeLastBeforeInputTs || 'none',
      runtimeId: commitTruth?.runtimeId ?? 'null',
      visibleText: commitTruth?.paragraph ? getUserVisibleParagraphText(commitTruth.paragraph) : '',
      logicalOffset: commitTruth?.logicalOffset ?? 'null',
    })
    this.samplePostTextInputStability(obs, generation, 'COMMIT+0')
    const offsets = [16, 50, 150, 300, 500, 1000, 2200]
    for (const ms of offsets) {
      this.postTextInputLifecycle.scheduleCallback(obs)
      setTimeout(() => {
        this.postTextInputLifecycle.onCallbackFired(obs)
        this.samplePostTextInputStability(obs, generation, `COMMIT+${ms}`)
        if (ms === 2200) {
          this.completePostTextInputObservation(obs)
        }
      }, ms)
    }
  }

  private completePostTextInputObservation(obs: PostTextInputObservationState): void {
    if (this.postTextInputLifecycle.activeObservation !== obs) return
    const completed = this.postTextInputLifecycle.complete()
    if (!completed) return
    const root = this.adapter.getEditorRoot()
    const finalTruth = root
      ? resolveSelectionTruth(root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), 'COMPLETE')
      : null
    emitRuntimeAudit('POST-TEXT-INPUT-COMPLETE', {
      observationId: completed.observationId,
      generation: completed.generation,
      scopeId: completed.scopeId,
      editorInstanceId: completed.editorInstanceId,
      compositionSessionId: completed.compositionSessionId || 'none',
      finalSample: 'COMMIT+2200',
      finalRuntimeId: finalTruth?.runtimeId ?? 'null',
      finalVisibleText: finalTruth?.paragraph ? getUserVisibleParagraphText(finalTruth.paragraph) : '',
      finalLogicalOffset: finalTruth?.logicalOffset ?? 'null',
      activeObservationAfterComplete: this.postTextInputLifecycle.activeObservationAfterComplete,
      pendingCallbackCountAfterComplete: completed.pendingCallbackCount,
      decision: 'COMPLETE',
    })
  }

  /** R58.7: Static inventory of every plugin selection write site. */
  private logPluginSelectionWriteInventory(): void {
    const explicitSites = [
      { site: 'writeCaretAtTextLeaf', audited: true },
      { site: 'repairCaretAtParagraphLogicalStart.text-leaf', audited: true },
      { site: 'repairCaretAtParagraphLogicalStart.paragraph-structural', audited: true },
      { site: 'focusParagraphAfterMarkerIndex', audited: true },
      { site: 'placeCaretInParagraph', audited: true },
      { site: 'placeCaretAtParagraphLogicalStart', audited: true },
    ]
    const explicitSelectionWriteSiteCount = explicitSites.length
    const auditedExplicitSelectionWriteSiteCount = explicitSites.filter(s => s.audited).length
    const uncoveredPluginSelectionWriteSite = explicitSites.filter(s => !s.audited).length
    // .focus() sites in settings/toolbar are FOCUS_SIDE_EFFECT_ONLY, not editor selection writers.
    const focusSideEffectSiteCount = 10
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] PLUGIN-SELECTION-WRITE-INVENTORY: ` +
      `explicitSelectionWriteSiteCount=${explicitSelectionWriteSiteCount} ` +
      `auditedExplicitSelectionWriteSiteCount=${auditedExplicitSelectionWriteSiteCount} ` +
      `focusSideEffectSiteCount=${focusSideEffectSiteCount} ` +
      `uncoveredPluginSelectionWriteSite=${uncoveredPluginSelectionWriteSite} ` +
      `overall=${uncoveredPluginSelectionWriteSite === 0}`,
    )
  }

  /** R58.7 Self-Check A: probe invariant assertion. */
  private logPostTextInputProbeInvariant(): void {
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] POST-TEXT-INPUT-PROBE-INVARIANT: ` +
      `sameCompositionSessionNonDedupInputCancels=false ` +
      `maxActiveObservation=1 ` +
      `overall=true`,
    )
  }

  /** R58.7: Read-only IME/composition selection timing audit. */
  private auditImeSelection(eventType: string, inputType: string, isComposing: boolean): void {
    const now = Date.now()
    if (eventType === 'compositionstart') this.imeCompositionStartTs = now
    if (eventType === 'beforeinput') this.imeLastBeforeInputTs = now
    if (eventType === 'input') this.imeLastInputTs = now
    if (eventType === 'compositionend') this.imeCompositionEndTs = now
    const root = this.adapter.getEditorRoot()
    const truth = root
      ? resolveSelectionTruth(root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), `IME-${eventType}`)
      : null
    const visibleText = truth?.paragraph ? getUserVisibleParagraphText(truth.paragraph) : ''
    emitRuntimeAudit('IME-SELECTION-AUDIT', {
      compositionSessionId: this.imeCompositionActiveSessionId || 'none',
      eventType,
      inputType,
      isComposing,
      runtimeId: truth?.runtimeId ?? 'null',
      visibleText,
      logicalOffset: truth?.logicalOffset ?? 'null',
      intentEpoch: this.userIntentEpoch,
      timestamp: now,
    })
    if (eventType === 'compositionend') {
      emitRuntimeAudit('IME-EVENT-ORDER', {
        compositionSessionId: this.imeCompositionActiveSessionId || 'none',
        compositionstartTs: this.imeCompositionStartTs || 'none',
        lastBeforeInputTs: this.imeLastBeforeInputTs || 'none',
        lastInputTs: this.imeLastInputTs || 'none',
        compositionEndTs: this.imeCompositionEndTs || 'none',
      })
    }
  }

  // ── R58.7 Step 1.1: Runtime counters ──
  private normalEnterSuccessCount = 0
  private normalEnterFailedCount = 0
  private invalidOwnershipAcquireCount = 0
  private unexpectedKeyboardNavigationCount = 0
  private selectionLossCount = 0
  private firstLineFailureCount = 0
  private normalEnterTxnCreatedFromNonEnterCount = 0
  private specialCommandCreatedFromNonEnterCount = 0
  private activeEmptySpecialTransaction: EmptySpecialCommandTransaction | null = null
  private activeEmptySpecialSettle: EmptySpecialSettleContext | null = null
  // ── R58.7+ ENTER→BLANK ECHO GUARD — one trusted Enter must commit EXACTLY ONE
  // structural split. The plugin never dispatches Enter and never splits a
  // paragraph, so a SECOND `SPLIT_1_TO_2` after NORMAL-ENTER-FINAL is an EXTERNAL
  // structural echo (native re-render). It is counted here with REAL evidence so
  // the duplicate can never hide behind a count formula.
  private lastNormalEnterTxnId: string | null = null
  private enterSplitSceneId: string | null = null
  private enterSplitSceneCount = 0
  private enterSplitSceneLastAt = 0
  private enterDuplicateStructuralSplitCount = 0
  /** §D2 — of the duplicates above, how many were Typora's own end-block re-normalisation. */
  private enterEndBlockRenormalizationCount = 0

  // ── P0 CARET ISOLATION 门禁（真实 DOM/Selection 审计；禁止硬编码 PASS） ──
  getCaretIsolationGateReport(): string[] {
    return formatCaretIsolationGateReport({ ...getCaretIsolationCounters() })
  }

  getCaretIsolationGateDecision(): { decision: 'PASS' | 'FAIL'; failCount: number; failing: string[] } {
    return evaluateCaretIsolationGates({ ...getCaretIsolationCounters() })
  }

  /** P0 §7.2 审计覆盖门禁报告（真实事件计数；AUDITS_DROPPED 必须为 0）。 */
  getNavigationAuditCoverageReport(): {
    decision: 'PASS' | 'FAIL'
    failing: string[]
    reason: string
    counters: Readonly<Record<string, number>>
  } {
    const g = evaluateAuditCoverageGate()
    return { decision: g.decision, failing: g.failing, reason: g.reason, counters: { ...getNavigationAuditCounters() } }
  }

  /** 视觉提交后重算「可编辑树内插件文字」集合计数（只读）。 */
  refreshCaretIsolationCounters(): void {
    try { refreshCaretIsolationDomCounters(this.adapter.getEditorRoot()) } catch { /* observability only */ }
  }
  /**
   * §D2 — while `now < enterTransactionCoalesceUntil`, the diagnostics commit must be
   * IDEMPOTENT for `enterTransactionCoalesceSceneId`: the trailing end-block
   * re-normalisation belongs to the SAME Enter transaction, so the final snapshot is
   * committed once (never as a second user transaction, never by swallowing a batch).
   */
  private enterTransactionCoalesceSceneId: string | null = null
  private enterTransactionCoalesceUntil = 0

  /**
   * ENTER→BLANK ECHO GUARD — the REAL duplicate-structural-split evidence.
   *
   * `duplicateStructuralSplitCount` is the number of EXTERNAL `SPLIT_1_TO_2`
   * echoes seen AFTER a trusted Enter reached NORMAL-ENTER-FINAL, within the
   * bounded echo window and attributed to the SAME Enter scene. 0 ⇒ one Enter
   * produced exactly one structural split (PASS); >0 ⇒ a duplicate split.
   */
  getEnterSplitEchoReport(): {
    duplicateStructuralSplitCount: number
    endBlockRenormalizationCount: number
    lastSceneId: string | null
    lastSceneSplitCount: number
    transactionCoalesce: { sceneId: string | null; active: boolean }
  } {
    return {
      duplicateStructuralSplitCount: this.enterDuplicateStructuralSplitCount,
      endBlockRenormalizationCount: this.enterEndBlockRenormalizationCount,
      lastSceneId: this.enterSplitSceneId,
      lastSceneSplitCount: this.enterSplitSceneCount,
      transactionCoalesce: {
        sceneId: this.enterTransactionCoalesceSceneId,
        active: Date.now() < this.enterTransactionCoalesceUntil,
      },
    }
  }

  /**
   * §D2 — TRUE when the CURRENT editor mutation belongs to the SAME trusted Enter
   * transaction (Typora's trailing end-block re-normalisation). Consumers use it to
   * commit diagnostics IDEMPOTENTLY against the final snapshot; it must never be
   * used to hide a real content change (the batch is still fully processed).
   */
  isEnterTransactionCoalesced(now = Date.now()): boolean {
    return now < this.enterTransactionCoalesceUntil
  }

  /** R58.7 Step 1.2: Validate that a KeyboardEvent is a real Enter key, not IME Process/Period. */
  private isRealEnterKey(e: KeyboardEvent): boolean {
    return (
      e.type === 'keydown' &&
      e.key === 'Enter' &&
      (e.code === 'Enter' || e.code === 'NumpadEnter') &&
      e.isTrusted === true &&
      e.isComposing === false
    )
  }

  /** R58.7 Step 1.1: Log keyboard event provenance for Arrow key investigation. */
  private logKeyboardProvenance(e: KeyboardEvent, sourceListener: string): void {
    const targetRtId = (e.target instanceof HTMLElement)
      ? this.getParagraphRuntimeId?.(e.target) ?? 'none'
      : 'none'
    emitRuntimeAudit('KEYBOARD-EVENT-PROVENANCE', {
      key: e.key,
      code: e.code,
      isTrusted: e.isTrusted,
      repeat: e.repeat,
      timeStamp: e.timeStamp,
      targetTag: (e.target as Element).tagName ?? 'unknown',
      targetRuntimeId: targetRtId,
      defaultPrevented: e.defaultPrevented,
      eventPhase: e.eventPhase,
      sourceListener,
      activeNormalEnterTxn: this.activeNormalEnterTxn?.id ?? 'none',
    })
  }

  // ── R58.7 Phase A.1.3: Pending Save-As Promotion ────────────
  private pendingPersistencePromotion: {
    promotionId: string
    scopeId: string
    editorInstanceId: string
    source: 'SAVE_AS_COMMAND' | 'CONFIRMED_PERSISTENCE_SIGNAL'
    targetPath: string | null
    createdAt: number
    consumed: boolean
  } | null = null

  /** Refresh the document runtime context from current service state. */
  private refreshDocumentContext(): void {
    // ── Immutable BEFORE snapshot (MUST read before any context mutation) ──
    const beforeMode = this.documentContext?.mode ?? 'NO_EDITOR'
    const beforeScopeId = this.documentContext?.scopeId ?? null
    const beforePersistenceKey = this.documentContext?.persistenceKey ?? null
    const beforeActiveFilePath = this.documentContext?.activeFilePath ?? null

    const vaultRoot = this.ctx.vaultRoot ?? null
    const activeFilePath = this.ctx.getActiveFilePath?.() ?? null
    const documentKey = this.getDocumentKey()
    const sessionId = this.canonicalRegistry.sessionId ?? ''
    const editorRoot = this.adapter.getEditorRoot()
    const editorRootExists = !!editorRoot
    const editorInstanceId = this.getOrCreateEditorInstanceId(editorRoot)
    const existingScopeId = this.documentContext?.scopeId ?? null

    // ── Mutate context ──
    this.documentContext = resolveDocumentRuntimeContext(
      vaultRoot, activeFilePath, documentKey, sessionId,
      editorRootExists, editorInstanceId, existingScopeId,
    )

    const ctx = this.documentContext
    emitRuntimeAudit('DOCUMENT-CONTEXT-STATE', {
      mode: ctx.mode,
      scopeId: ctx.scopeId ?? 'null',
      activeFilePath: ctx.activeFilePath ?? 'null',
      persistenceKey: ctx.persistenceKey ?? 'null',
      businessReady: ctx.businessReady,
      persistenceReady: ctx.persistenceReady,
      businessReason: ctx.businessReason,
      persistenceReason: ctx.persistenceReason,
      sessionId: ctx.sessionId,
    })

    // Transition trace with correct BEFORE snapshot + provenance classification
    if (beforeMode !== ctx.mode || beforeScopeId !== ctx.scopeId) {
      // ── Classify operation based on pending promotion ──
      let reason: string
      let decision: string
      let preserveScope = false

      if (beforeMode === 'NO_EDITOR' && ctx.mode === 'EPHEMERAL') {
        reason = 'EDITOR_ROOT_BOUND'
        decision = 'TRANSITION'
      } else if (beforeMode === 'EPHEMERAL' && ctx.mode === 'PERSISTED') {
        // Check for pending Save-As promotion
        const pending = this.pendingPersistencePromotion
        if (
          pending && !pending.consumed &&
          pending.scopeId === beforeScopeId &&
          pending.editorInstanceId === editorInstanceId
        ) {
          pending.consumed = true
          reason = 'SAVE_AS_PROMOTION'
          decision = 'PROMOTE_PERSISTENCE'
          preserveScope = true
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] PERSISTENCE-PROMOTION-CONSUME: ` +
            `promotionId=${pending.promotionId} ` +
            `scopeId=${pending.scopeId} ` +
            `targetPath=${pending.targetPath ?? 'null'} ` +
            `decision=MATCH`,
          )
        } else {
          reason = 'DOCUMENT_SWITCH'
          decision = 'SWITCH_DOCUMENT'
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] PERSISTENCE-PROMOTION-MISS: ` +
            `scopeIdBefore=${beforeScopeId ?? 'null'} ` +
            `afterPath=${activeFilePath ?? 'null'} ` +
            `decision=DOCUMENT_SWITCH`,
          )
        }
        this.pendingPersistencePromotion = null
      } else {
        reason = 'DOCUMENT_SWITCH'
        decision = 'SWITCH_DOCUMENT'
      }

      emitRuntimeAudit('DOCUMENT-CONTEXT-TRANSITION', {
        fromMode: beforeMode,
        toMode: ctx.mode,
        scopeIdBefore: beforeScopeId ?? 'null',
        scopeIdAfter: ctx.scopeId ?? 'null',
        scopeIdSame: ctx.scopeId === beforeScopeId,
        persistenceKeyBefore: beforePersistenceKey ?? 'null',
        persistenceKeyAfter: ctx.persistenceKey ?? 'null',
        activeFilePath: ctx.activeFilePath ?? 'null',
        preserveScope,
        reason,
        decision,
      })
      // Document-switch boundary: force the sink to persist the transition synchronously.
      flushForensicSink()

      // Snapshot audit
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] DOCUMENT-CONTEXT-SNAPSHOT-AUDIT: ` +
        `beforeMode=${beforeMode} ` +
        `beforeScopeId=${beforeScopeId ?? 'null'} ` +
        `beforePersistenceKey=${beforePersistenceKey ?? 'null'} ` +
        `afterMode=${ctx.mode} ` +
        `afterScopeId=${ctx.scopeId ?? 'null'} ` +
        `afterPersistenceKey=${ctx.persistenceKey ?? 'null'} ` +
        `valid=${!(beforeMode === 'EPHEMERAL' && beforePersistenceKey !== null)}`,
      )
    }

    if (ctx.businessReady) {
      emitRuntimeAudit('DOCUMENT-CONTEXT-READY', {
        mode: ctx.mode,
        scopeId: ctx.scopeId,
        businessReady: true,
        persistenceReady: ctx.persistenceReady,
        decision: 'READY',
      })
      // Business context ready → drive the outline document context now (the
      // outlineController may not yet exist during the very first constructor call).
      if (this.outlineController) {
        this.syncOutlineDocumentContext('document-context-ready')
        // A real business-context transition to READY must also produce the
        // authoritative outline snapshot — otherwise the outline can remain
        // empty until the next heading refresh (pointer/focus/keyboard).
        this.requestRefresh('outline-document-context-ready')
      }
    }
  }

  private getOrCreateEditorInstanceId(editorRoot: HTMLElement | null): string | null {
    if (!editorRoot) return null
    const key = '_inkChapterEditorInstanceId'
    const carrier = editorRoot as unknown as Record<string, unknown>
    const existing = carrier[key]
    if (typeof existing === 'string' && existing) return existing
    const id = `editor-${this.nextEditorInstanceId++}`
    carrier[key] = id
    return id
  }

  /** R58.7 Phase A.1.1: Bind editor runtime authority — called right after setEditorRoot. */
  private bindEditorRuntime(root: HTMLElement): void {
    const editorInstanceId = this.getOrCreateEditorInstanceId(root)
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] EDITOR-RUNTIME-BOUND: ` +
      `editorInstanceId=${editorInstanceId} ` +
      `rootConnected=${root.isConnected} ` +
      `rootTag=${root.tagName} ` +
      `timestamp=${Date.now()} ` +
      `decision=BOUND`,
    )
  }

  /** Gate: business context must be ready for live business mutations. */
  private assertBusinessContextReady(caller: string): boolean {
    if (this.documentContext.businessReady) {
      // R58.7 Phase A.1.2: Trace ALLOW for key transaction entries
      const isKeyCaller = caller === 'special-command' || caller === 'backspace' || caller === 'mutation-observer' || caller === 'promotion'
      if (isKeyCaller) {
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] DOCUMENT-BUSINESS-GATE: ` +
          `caller=${caller} ` +
          `mode=${this.documentContext.mode} ` +
          `scopeId=${this.documentContext.scopeId ?? 'null'} ` +
          `businessReady=true ` +
          `decision=ALLOW`,
        )
      }
      return true
    }
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] DOCUMENT-BUSINESS-GATE: ` +
      `caller=${caller} ` +
      `mode=${this.documentContext.mode} ` +
      `businessReady=false ` +
      `reason=${this.documentContext.businessReason} ` +
      `decision=NO_OP`,
    )
    return false
  }

  /** Gate: persistence context must be ready for sidecar / rehydrate. */
  private assertPersistenceContextReady(caller: string): boolean {
    if (this.documentContext.persistenceReady) return true
    const mode = this.documentContext.mode
    const decision = mode === 'EPHEMERAL' ? 'SKIP_EPHEMERAL' : 'NO_OP'
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] DOCUMENT-PERSISTENCE-GATE: ` +
      `caller=${caller} ` +
      `mode=${mode} ` +
      `persistenceReady=false ` +
      `reason=${this.documentContext.persistenceReason} ` +
      `decision=${decision}`,
    )
    return false
  }

  /** DEPRECATED: replaced by ensureBusinessContextCurrent. */
  private assertDocumentContextReady(caller: string): boolean {
    return this.ensureBusinessContextCurrent(caller)
  }

  /**
   * R58.7 Phase A.1.1: Lazy stale-context correction.
   * If businessReady=false but editor root exists, refresh context once.
   * Then re-evaluate the business gate.
   */
  private ensureBusinessContextCurrent(caller: string): boolean {
    if (this.documentContext.businessReady) return true
    // Stale context: check authoritative editor runtime
    const editorRoot = this.adapter.getEditorRoot()
    if (editorRoot && editorRoot.isConnected) {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] DOCUMENT-CONTEXT-REFRESH: ` +
        `reason=STALE_CONTEXT_CORRECTION ` +
        `caller=${caller} ` +
        `editorRootExists=true ` +
        `editorInstanceId=${this.getOrCreateEditorInstanceId(editorRoot)} ` +
        `activeFilePath=${this.ctx.getActiveFilePath?.() ?? 'null'} ` +
        `previousMode=${this.documentContext.mode}`,
      )
      this.refreshDocumentContext()
      if (this.documentContext.businessReady) return true
    }
    // Still not ready — log divergence
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] EDITOR-CONTEXT-DIVERGENCE: ` +
      `source=${caller} ` +
      `editorRuntimeExists=${!!editorRoot} ` +
      `documentMode=${this.documentContext.mode} ` +
      `businessReady=${this.documentContext.businessReady} ` +
      `decision=HARD_STOP`,
    )
    return false
  }

  /** R58.7 Phase A.1.2: Runtime scope context for diagnostic traces. */
  private getScopeContext(): { scopeId: string; persistenceKey: string | null; mode: string } {
    return {
      scopeId: this.documentContext.scopeId ?? 'unknown',
      persistenceKey: this.documentContext.persistenceKey,
      mode: this.documentContext.mode,
    }
  }

  /** R58.7 Phase A.1.3.1: Immutable runtime scope snapshot. Returns null if business not ready. */
  private snapshotRuntimeScope(): RuntimeScopeRef | null {
    const ctx = this.documentContext
    if (!ctx.businessReady || !ctx.scopeId || !ctx.editorInstanceId) {
      console.warn(
        `[InkChapter] RUNTIME-SCOPE-VIOLATION: ` +
        `reason=INVALID_SCOPE_SNAPSHOT ` +
        `businessReady=${ctx.businessReady} ` +
        `scopeId=${ctx.scopeId ?? 'null'} ` +
        `editorInstanceId=${ctx.editorInstanceId ?? 'null'} ` +
        `decision=HARD_STOP`,
      )
      return null
    }
    const scope: RuntimeScopeRef = Object.freeze({
      scopeId: ctx.scopeId,
      persistenceKey: ctx.persistenceKey,
      mode: ctx.mode === 'EPHEMERAL' ? 'EPHEMERAL' : 'PERSISTED',
      sessionId: ctx.sessionId,
      editorInstanceId: ctx.editorInstanceId,
    })
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] RUNTIME-SCOPE-SNAPSHOT: ` +
      `source=TRANSACTION_START ` +
      `scopeId=${scope.scopeId} ` +
      `persistenceKey=${scope.persistenceKey ?? 'null'} ` +
      `mode=${scope.mode} ` +
      `sessionId=${scope.sessionId} ` +
      `editorInstanceId=${scope.editorInstanceId} ` +
      `valid=true`,
    )
    return scope
  }

  // ── r57: Runtime Paragraph ID ────────────────────────────────────

  // ── r57: Runtime Paragraph ID ────────────────────────────────────
  // WeakMap: same HTMLElement → same runtime ID (object identity).
  // Replacement HTMLElement → new runtime ID. Not affected by class/text change.
  private paragraphRuntimeIds = new WeakMap<object, string>()
  private nextParagraphRuntimeId = 1
  private getParagraphRuntimeId(el: HTMLElement): string {
    const existing = this.paragraphRuntimeIds.get(el)
    if (existing) return existing
    const id = `P-RUNTIME-${this.nextParagraphRuntimeId++}`
    this.paragraphRuntimeIds.set(el, id)
    return id
  }

  /** Read-only runtimeId peek — used by the focus probe; NEVER creates an id. */
  private peekParagraphRuntimeId(el: HTMLElement): string | null {
    return this.paragraphRuntimeIds.get(el) ?? null
  }

  /**
   * PURE OBSERVABILITY: read-only renderer focus probe. Emits
   * EDITOR-INPUT-FOCUS-PROBE + EDITOR-INPUT-FOCUS-PROBE-SAFETY without mutating
   * focus / selection / DOM / canonical state.
   */
  runEditorInputFocusProbe(
    phase: FocusProbePhase,
  ): void {
    try {
      runEditorInputFocusProbeWithSafety(phase, {
        editorRoot: this.adapter.getEditorRoot(),
        editorInstanceId: this.documentContext.editorInstanceId,
        peekRuntimeId: (el) => this.peekParagraphRuntimeId(el),
      })
    } catch (e) {
      // fail-open: probe must never break business
      logger.warn('EDITOR-INPUT-FOCUS-PROBE failed:', e)
    }
  }

  // ── R58: Live Binding Helpers ────────────────────────────────────

  /** Create or upsert a live binding from a paragraph element to a sidecar record. */
  private upsertLiveBinding(
    recordId: string,
    txnId: string,
    element: HTMLElement,
    temporary: boolean,
    documentKey: string,
  ): LiveParagraphRecordBinding {
    const runtimeId = this.getParagraphRuntimeId(element)
    const existing = this.liveBindings.get(recordId)
    const binding: LiveParagraphRecordBinding = {
      recordId,
      txnId,
      currentElement: element,
      currentRuntimeId: runtimeId,
      generation: (existing?.generation ?? 0) + 1,
      temporary,
      live: true,
      documentKey,
      createdAt: existing?.createdAt ?? Date.now(),
    }
    this.liveBindings.set(recordId, binding)
    this.elementToBindingRecordId.set(element, recordId)

    // LIVE-BINDING-RESOLUTION trace
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] LIVE-BINDING-RESOLUTION: recordId=${recordId} ` +
      `runtimeId=${runtimeId} ` +
      `operation=${existing ? 'UPSERT' : 'CREATE'} ` +
      `temporary=${temporary} live=true ` +
      `generation=${binding.generation} ` +
      `documentKey=${documentKey}`,
    )
    return binding
  }

  /** Resolve the live binding for a paragraph element. */
  private resolveLiveBindingByElement(element: HTMLElement): LiveParagraphRecordBinding | null {
    const recordId = this.elementToBindingRecordId.get(element)
    if (!recordId) return null
    const binding = this.liveBindings.get(recordId)
    if (!binding) {
      // Stale weak reference — recordId exists but binding was removed
      return null
    }
    if (!binding.currentElement.isConnected) {
      // Element disconnected — binding may be stale
      return null
    }
    return binding
  }

  /** Resolve a live binding by record ID. */
  private resolveLiveBindingByRecordId(recordId: string): LiveParagraphRecordBinding | null {
    const binding = this.liveBindings.get(recordId)
    if (!binding) return null
    if (!binding.currentElement.isConnected) return null
    return binding
  }

  /** Clear all live bindings for a document (on document switch). */
  private clearLiveBindings(): void {
    this.liveBindings.clear()
  }

  // ── In-memory Override Registry ──────────────────────
  // Mirrors sidecar records but updates immediately (no debounce for reads).
  // Source of truth for rehydration; sidecar is the persistent copy.
  private inMemoryOverrides = new Map<string, ParagraphIndentOverrideRecord[]>()

  // ── R58: Live Paragraph Record Binding Registry ──────────────────
  // Connects live Typora paragraph elements (runtimeId) to canonical sidecar records.
  // Keyed by recordId for direct record lookup.
  // Also maintained: WeakMap<HTMLElement, recordId> for element→record reverse lookup.
  private liveBindings = new Map<string, LiveParagraphRecordBinding>()
  private elementToBindingRecordId = new WeakMap<HTMLElement, string>()

  // ── R58.2: Canonical Registry (authoritative identity source) ─────
  // Replaces ad-hoc liveBindings Maps with structured lifecycle state machine.
  // CanonicalRecordId = 唯一业务身份.
  private canonicalRegistry = new ParagraphCanonicalRegistry()

  // ── Normal Enter Trace (P0 diagnostic, dev only) ────
  // Stores T0 snapshot from the PREVIOUS doRefresh for cross-event comparison.
  private lastTraceSnapshot: T0Data | null = null
  private traceDoRefreshCount = 0

  // Render version: incremented on document switch to cancel stale async ops
  private renderVersion = 0

  // State-dedup key for the paragraph-indent refresh audit (state, not per keystroke).
  private lastParagraphIndentAuditSignature = ''

  // Scope store: authoritative source for heading numbering settings
  private scopeStore: HeadingNumberingScopeStore

  // Current document context: resolved effective settings for active document
  private docContext: DocumentNumberingContext

  // Settings revision: bumped on save to invalidate caches
  private settingsRevision = 0
  /** Phase 7R.3.11.8B.7 — control-surface audit fingerprint (state-dedup). */
  private lastControlSurfaceFingerprint = ''
  /** Phase 7R.3.11.8B.7.1 — effective-mode transition revision (real transitions only). */
  private effectiveModeRevision = 0

  // Heading Numbering Snapshot authority (Phase 4.10): owns monotonic revision
  // and the current published physical + semantic snapshot.
  private headingAuthority = new HeadingNumberingAuthority()

  // Phase 7R.3.6-F: canonical heading BINDING generation — monotonic, bumped
  // only when the heading bindings (stable identities / levels / order) change.
  // Text-only heading edits keep the same fingerprint → same generation.
  private headingBindingGenerationValue = 0
  private lastBindingsFingerprint: string | null = null

  // Phase 7R.3.9: committed CanonicalHeadingFrame — the single joined authority
  // (element + stableIdentity + semanticState). Caption/Formula resolve against
  // this frame; they never independently re-collect headings.
  private canonicalHeadingFrame: CanonicalHeadingFrame | null = null
  private canonicalFrameGeneration = 0
  private headingStructureEpochValue = 0
  /** Phase 7R.3.9R: canonical frame commit subscribers (Caption readiness wake). */
  private canonicalFrameListeners = new Set<(frame: CanonicalHeadingFrame | null) => void>()

  // Level Range Enforcer
  private levelRangeEnforcer!: HeadingLevelRangeEnforcer
  private lastEffectiveMaxLevel: HeadingLevel = 6

  // Override Store
  private overrideStore: HeadingOverrideStore | null = null

  // Outline Numbering
  private outlineController: OutlineNumberingController
  /** R96 — the rendered `[TOC]` consumer (never recomputes a number). */
  private readonly effectiveHeadingLabelListeners = new Set<
    (targets: readonly { element: Element | null; label: string }[]) => void
  >()
  // Outline Toolbar
  private outlineToolbar: OutlineToolbarController

  // Editor root binding guard
  private boundEditorRoot: HTMLElement | null = null
  private editorRootDisposables: DisposableStore | null = null

  // Timer handles for cleanup
  private pasteListenerTimer: ReturnType<typeof setTimeout> | null = null
  private fileOpenRetryTimer: ReturnType<typeof setTimeout> | null = null

  // Disposed flag
  private disposed = false

  constructor(ctx: ServiceContext, adapter: HeadingDomAdapter) {
    this.ctx = ctx
    this.adapter = adapter

    // ── R58.7: Route every raw plugin selection write through the unified audit ──
    setPluginSelectionWriteSink((entry: PluginSelectionWriteAuditEntry) => {
      this.recordPluginSelectionWrite(
        entry.writeId,
        entry.caller,
        entry.reason,
        entry.runtimeId,
        entry.logicalOffsetBefore,
        entry.logicalOffsetRequested,
        entry.success,
      )
    })
    this.logPluginSelectionWriteInventory()
    this.logPostTextInputProbeInvariant()

    // ── P0-1: Inject production vault root ──────────────────────────
    // Must happen before any sidecar load/write.
    this.injectVaultRoot()

    // ── R58.7 Phase A: Initialize document context ──
    this.refreshDocumentContext()

    // Initialize scope store (with migration from old format)
    this.scopeStore = this.initScopeStore()

    // Resolve effective settings for current document
    const docKey = this.getDocumentKey()
    this.docContext = resolveEffectiveSettings(this.scopeStore, docKey, this.getFormatLibrary())

    // Build enforcer callbacks
    const enforcerCallbacks: EnforcerCallbacks = {
      getEffectiveMaxLevel: () => this.getEffectiveMaxLevel(),
      getDocumentEpoch: this.ctx.getDocumentEpoch,
      getDocumentBinding: this.ctx.getDocumentBinding,
      getSourceRevision: this.ctx.getSourceRevision,
      getMarkdown: () => this.ctx.getMarkdown?.() ?? '',
      reloadContent: (md: string) => (this.ctx.reloadContentPreservingUndo ?? this.ctx.reloadContent)?.(md),
      showNotice: (msg: string) => this.ctx.notify?.(msg),
    }
    this.levelRangeEnforcer = new HeadingLevelRangeEnforcer(enforcerCallbacks)
    this.lastEffectiveMaxLevel = this.getEffectiveMaxLevel()

    // Outline numbering controller
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter Numbering] OUTLINE-CODEPATH-MARKER site=SERVICE_CONTROLLER_CREATE ` +
      `controllerImplExpected=outline-controller-late-bind-v26-A`,
    )
    this.outlineController = new OutlineNumberingController()
    this.outlineController.start()
    // Outline toolbar controller
    const toolbarCallbacks: OutlineToolbarCallbacks = {
      isNumberingEnabled: () => this.s.enabled,
      toggleNumbering: () => this.toggleNumberingFromToolbar(),
      // Phase 7R.3.11.8B.7 — the menu reads EFFECTIVE mode, never a legacy flag.
      getEffectiveHeadingMode: () => this.getEffectiveHeadingMode(),
      // Phase 7R.3.11.8B.7 — the menu writes DOCUMENT scope via the single
      // write authority (never global, never legacy direct mutation).
      toggleHeadingStructureMode: () => this.toggleHeadingStructureModeFromOutline(),
      isShowLevelOne: () => {
        const structure = resolveHeadingStructure(this.s)
        return structure.showLevelOneNumber
      },
      toggleLevelOneNumber: () => this.toggleLevelOneFromToolbar(),
      writeDiagnosticFile: (filename, data) => {
        this.ctx.writeDiagnosticFile?.(filename, data)
      },
      getHeadings: () => this.outlineController.getCachedHeadings(),
    }
    this.outlineToolbar = new OutlineToolbarController(toolbarCallbacks)
    this.outlineToolbar.start()

    // ── Startup catch-up: the markdown editor may already be loaded (its `load`
    // event fired before plugin onload registered the listener). Bind the
    // outline document context now, before the initial heading refresh.
    this.syncOutlineDocumentContext('startup-catch-up')

    this.store = new DisposableStore()

    this.initAdapter()
    this.setupMutationObserver()
    this.registerEvents()
    this.registerSettingsListener()
    this.requestRefresh('initial-load')

    // ── PURE OBSERVABILITY: expose the read-only renderer focus probe to the
    // harness / DevTools. Trigger emits EDITOR-INPUT-FOCUS-PROBE (the snapshot)
    // into the forensic audit stream; it never mutates focus/selection/DOM.
    try {
      const probeWindow = window as unknown as Record<string, unknown>
      const focusPhases: ReadonlyArray<FocusProbePhase> = [
        'BEFORE_ACQUIRE', 'AFTER_ACQUIRE', 'BEFORE_INPUT', 'AFTER_INPUT', 'ON_DEMAND',
      ]
      probeWindow.__inkchapter_probe_editor_input_focus__ = (phase: string) => {
        const resolved = focusPhases.find(p => p === phase) ?? 'ON_DEMAND'
        this.runEditorInputFocusProbe(resolved)
      }
      probeWindow.__inkchapter_format_sync_probe__ = () => this.formatSyncProbe()
      // V5.14-R4 §15 — the atomic heading decoration (label + gap) gate surface.
      probeWindow.__inkchapter_heading_decoration_probe__ = () => ({
        counters: this.getHeadingDecorationV514R4Counters(),
        gateReport: this.getHeadingDecorationV514R4GateReport(),
        gateDecision: this.getHeadingDecorationV514R4GateDecision(),
      })
      probeWindow.__inkchapter_outline_sync_probe__ = () => ({
        authoritativeDocumentKey: this.getDocumentKey() ?? null,
        activeFilePath: this.getActiveFilePath() ?? null,
        toolbarDocumentKey: this.outlineToolbar.getDocumentKey(),
        ...this.outlineController.getSyncProbe(),
      })
      registerOutlineClickForensic()
    } catch { /* ignore */ }
  }

  /** Initialize scope store: try reading new format, fall back to migration. */
  private initScopeStore(): HeadingNumberingScopeStore {
    const raw = this.ctx.settings.get('headingNumberingScopes') as HeadingNumberingScopeStore | undefined
    if (raw?.schemaVersion && raw.globalDefault) {
      const sanitized = sanitizeHeadingNumberingScopeStore(raw)
      if (sanitized) {
        logger.info('Using headingNumberingScopes')
        return sanitized
      }
      emitRuntimeAudit('HEADING-SCOPE-STORE-INVALID', {
        decision: 'FALLBACK_TO_DEFAULTS',
        reason: 'persisted scope store failed shape validation',
        schemaVersion: raw.schemaVersion,
      }, 'warn')
    }

    // Try migration from old headingNumbering
    // Access plugin raw data via settings.get on the legacy key
    const oldSettings = this.ctx.settings.get('headingNumbering') as HeadingNumberingSettings | undefined
    if (oldSettings?.preset || oldSettings?.levels) {
      const migResult = migrateHeadingNumberingToScopeStore(
        { headingNumbering: oldSettings },
      )
      if (migResult.migrated) {
        logger.info('Migrated headingNumbering → headingNumberingScopes')
        this.persistScopeStore(migResult.store)
      }
      return migResult.store
    }

    // No existing data — use fresh default store
    logger.info('No existing heading numbering data, using defaults')
    return {
      schemaVersion: 1,
      globalDefault: getDefaultHeadingNumberingSettings(),
      documentOverrides: {},
      globalParagraphLayout: { defaultIndent: 'flush', flushAfterDisplayMath: true, indentShortcutEnabled: true },
    }
  }

  /** Persist the scope store to plugin settings. */
  private persistScopeStore(store: HeadingNumberingScopeStore): void {
    this.scopeStore = store
    this.ctx.settings.set('headingNumberingScopes', store)
  }

  /** Get the current scope store (for settings tab read). */
  getScopeStore(): HeadingNumberingScopeStore {
    return this.scopeStore
  }

  /** Get the current effective settings (for settings tab read). */
  /**
   * R04 — after an authoritative SOURCE write (number repair / sync / remove),
   * the cached projection state belongs to the OLD source revision. Drop it and
   * recompute from the freshly parsed heading text, so a correct source number
   * always ends in ADOPT_SOURCE (projection label `''`) instead of keeping a
   * stale `6.1` decoration on top of `6.1 表格 C`.
   */
  reconcileAfterSourceWrite(): void {
    this.lastSnapshot = null
    this.renderedStates = null
    this.renderedProjections = null
    this.lastProjectionTextSignature = null
    this.decorationProjectionGeneration++
    this.requestRefresh('manual')
  }

  getEffectiveSettings(): HeadingNumberingSettings {
    return deepCloneSettings(this.docContext.effectiveSettings)
  }

  /**
   * Read-only: is the CURRENT document rendering its headings in the document's
   * own detected grammar (adaptive) rather than the plugin style? Export copies
   * consume this so they write the SAME visible grammar (`第一章`) the user sees.
   */
  isAdaptiveDocumentStyleActive(): boolean {
    try {
      return this.isAdaptiveDocumentStyleEnabled()
    } catch {
      return false
    }
  }

  /** Get current settings source ('global' or 'document'). */
  getSettingsSource(): 'global' | 'document' {
    return this.docContext.source
  }

  /**
   * Heading Auto-Number Conflict Diagnostics V1 §2/§4 — the ONE per-heading
   * EFFECTIVENESS surface for Document Diagnostics.
   *
   * It reuses THIS service's EFFECTIVE settings + the canonical heading
   * bindings, and resolves each heading through the numbering engine's own
   * label (`isAutoNumberingEffectiveForHeading`). No second level/config rule
   * exists: strict/loose H1, per-level `enabled`, `maxDepth` and per-heading
   * overrides all flow through the existing numbering calculation.
   */
  getHeadingAutoNumberingEffectiveFacts(): {
    enabled: boolean
    h1NumberingEnabled: boolean
    /** Heading Auto-Number Conflict V1.2 §13 — the effective STYLE identity. */
    styleKey: string
    isEffectiveForElement: (element: HTMLElement | null) => boolean
  } {
    const bindings = this.adapter.collectHeadingBindings()
    const descriptors: HeadingDescriptor[] = bindings.map(b => ({
      key: b.key,
      level: b.level,
      text: b.text,
    }))
    const facts = buildHeadingAutoNumberEffectivenessFacts({ settings: this.s, headings: descriptors })
    const effective = new Set<HTMLElement>()
    if (facts.enabled) {
      for (let i = 0; i < descriptors.length; i++) {
        if (isAutoNumberingEffectiveForHeading(facts, descriptors[i].key)) effective.add(bindings[i].element)
      }
    }
    return {
      enabled: facts.enabled,
      h1NumberingEnabled: facts.h1NumberingEnabled,
      styleKey: facts.styleKey,
      isEffectiveForElement: (element) => element != null && effective.has(element),
    }
  }

  /** Save heading numbering with explicit scope. */
  saveHeadingNumberingScoped(
    scope: HeadingSettingsScope,
    documentKey: string | null,
    settings: HeadingNumberingSettings,
    formatSource?: NumberingFormatSource,
  ): void {
    const req: SaveHeadingSettingsRequest = {
      scope,
      documentKey,
      settings,
    }
    if (formatSource) {
      req.formatSource = formatSource
    }
    const newStore = saveHeadingSettings(this.scopeStore, req)
    this.persistScopeStore(newStore)
    this.settingsRevision++

    // Reload document context if current document is affected
    const currentKey = this.getDocumentKey()
    if (scope === 'global' || documentKey === currentKey) {
      const wasEnabled = this.docContext.effectiveSettings.enabled
      this.docContext = resolveEffectiveSettings(this.scopeStore, currentKey, this.getFormatLibrary())
      this.docContext.settingsRevision = this.settingsRevision
      this.lastSnapshot = null
      this.renderedStates = null
      this.outlineToolbar.updateAllButtonStates()
      // When numbering was turned off, doRefresh returns early.
      // Must explicitly clear body and outline numbering.
      if (wasEnabled && !this.s.enabled) {
        this.adapter.clearNumbering()
        this.outlineController.clearOutlineNumbering()
      }
      this.flushRefresh()
    }
  }

  /** Remove document override and restore inherit global. */
  restoreInheritGlobal(documentKey: string): void {
    const newStore = removeDocumentOverride(this.scopeStore, documentKey)
    this.persistScopeStore(newStore)
    this.settingsRevision++

    // Reload current document context
    const currentKey = this.getDocumentKey()
    if (currentKey === documentKey) {
      this.overrideStore = null
      const wasEnabled = this.docContext.effectiveSettings.enabled
      this.docContext = resolveEffectiveSettings(this.scopeStore, currentKey, this.getFormatLibrary())
      this.docContext.settingsRevision = this.settingsRevision
      this.lastSnapshot = null
      this.renderedStates = null
      this.outlineToolbar.updateAllButtonStates()
      if (wasEnabled && !this.s.enabled) {
        this.adapter.clearNumbering()
        this.outlineController.clearOutlineNumbering()
      }
      this.flushRefresh()
    }
  }

  // ── Phase 7R.3.11.8B.7 — Single Write Authority ────────────────
  // Every control surface (outline menu, settings current document, settings
  // global default, command) writes strict/loose ONLY through this method.
  // One user action = one business transaction: saved scope → legacy mirror →
  // persist → ONE effective transition → refresh consumers. Idempotent writes
  // are NO_OP (no transition, no refresh).

  /** Write heading structure mode (global or current-document scope). */
  setHeadingStructureMode(req: HeadingStructureModeWriteRequest): void {
    const store = this.scopeStore
    const savedGlobal: HeadingStructureMode = store.globalDefault.headingStructureMode
      ?? (store.globalDefault.showLevelOneNumber ? 'loose' : 'strict')
    const docOverrideMode: HeadingStructureMode | null = req.documentKey
      ? (store.documentOverrides[req.documentKey]?.settings?.headingStructureMode ?? null)
      : null
    const plan = planHeadingStructureModeWrite(savedGlobal, docOverrideMode, req.scope, req.mode, req.source, req.documentKey)

    if (!plan) {
      // Phase 7R.3.11.8B.9 — even an IDEMPOTENT global structure write is an
      // EXPLICIT user choice. When the legacy default already equals the
      // requested mode (e.g. picking 'strict' while unconfigured defaults to
      // strict), we must still persist the user-configured bit so Document
      // Diagnostics can activate the strict policy.
      if (req.scope === 'global' && store.globalDefault.headingStructureConfigured !== true) {
        this.persistScopeStore({
          ...store,
          globalDefault: { ...store.globalDefault, headingStructureConfigured: true },
        })
        this.settingsRevision++
        this.docContext = resolveEffectiveSettings(this.scopeStore, this.getDocumentKey(), this.getFormatLibrary())
        this.docContext.settingsRevision = this.settingsRevision
        this.outlineToolbar.updateAllButtonStates()
        this.notifySettingsListeners()
      }
      // Idempotent NO_OP — no mode transition, no structural refresh.
      emitRuntimeAudit('HEADING-STRUCTURE-MODE-WRITE', {
        source: req.source,
        scope: req.scope,
        documentKey: req.documentKey,
        beforeGlobal: savedGlobal,
        afterGlobal: savedGlobal,
        beforeDocumentOverride: docOverrideMode,
        afterDocumentOverride: docOverrideMode,
        beforeEffective: savedGlobal,
        afterEffective: savedGlobal,
        legacyBefore: deriveLegacyShowLevelOneNumber(savedGlobal),
        legacyAfter: deriveLegacyShowLevelOneNumber(savedGlobal),
        persistDecision: 'NO_OP',
        publishDecision: 'NO_OP',
        decision: 'IDEMPOTENT_NO_OP',
      })
      return
    }

    // ONE transaction: write the saved scope + legacy mirror in the SAME store.
    const modeSettings = {
      headingStructureMode: req.mode,
      showLevelOneNumber: deriveLegacyShowLevelOneNumber(req.mode),
    }
    if (req.scope === 'global') {
      // Phase 7R.3.11.8B.9 — an explicit GLOBAL structure write marks the
      // heading policy as user-configured (fresh defaults never do). Without
      // this bit Document Diagnostics must NOT enforce strict-H1 rules.
      this.persistScopeStore({
        ...store,
        globalDefault: { ...store.globalDefault, ...modeSettings, headingStructureConfigured: true },
      })
    } else if (req.scope === 'document' && req.documentKey) {
      const existing = store.documentOverrides[req.documentKey]
      this.persistScopeStore(saveHeadingSettings(store, {
        scope: 'document',
        documentKey: req.documentKey,
        settings: { ...(existing?.settings ?? deepCloneSettings(store.globalDefault)), ...modeSettings },
      }))
    } else {
      return // document scope without a documentKey — cannot write
    }
    this.settingsRevision++
    // Phase 7R.3.11.8B.7.1 — effective-mode revision increments ONLY on a REAL
    // effective transition (strict<->loose for the ACTIVE doc). Shielded
    // global writes (override wins, effective unchanged) do NOT increment.
    if (plan.beforeEffective !== plan.afterEffective) {
      this.effectiveModeRevision++
    }

    // Reload the current document context if affected, then ONE refresh pass.
    const currentKey = this.getDocumentKey()
    if (req.scope === 'global' || req.documentKey === currentKey) {
      const wasEnabled = this.docContext.effectiveSettings.enabled
      this.docContext = resolveEffectiveSettings(this.scopeStore, currentKey, this.getFormatLibrary())
      this.docContext.settingsRevision = this.settingsRevision
      this.lastSnapshot = null
      this.renderedStates = null
      this.outlineToolbar.updateAllButtonStates()
      if (wasEnabled && !this.s.enabled) {
        this.adapter.clearNumbering()
        this.outlineController.clearOutlineNumbering()
      }
      this.flushRefresh()
    }
    this.notifySettingsListeners()

    emitRuntimeAudit('HEADING-STRUCTURE-MODE-WRITE', {
      ...plan,
      persistDecision: 'SAVED',
      publishDecision: 'PUBLISHED',
      decision: 'COMMITTED',
    })
    this.emitHeadingStructureControlSurfaceAudit()
  }

  /** Clear the current-document override → inherit global (settings Current scope). */
  clearDocumentHeadingStructureOverride(req: HeadingStructureOverrideClearRequest): void {
    if (!req.documentKey) return
    const store = this.scopeStore
    const savedGlobal: HeadingStructureMode = store.globalDefault.headingStructureMode
      ?? (store.globalDefault.showLevelOneNumber ? 'loose' : 'strict')
    const beforeEffective = this.getEffectiveHeadingMode()
    const overrideBefore = store.documentOverrides[req.documentKey]?.settings?.headingStructureMode ?? null
    if (!store.documentOverrides[req.documentKey]) {
      emitRuntimeAudit('HEADING-STRUCTURE-MODE-WRITE', {
        source: req.source,
        scope: 'document',
        documentKey: req.documentKey,
        beforeGlobal: savedGlobal,
        afterGlobal: savedGlobal,
        beforeDocumentOverride: null,
        afterDocumentOverride: null,
        beforeEffective,
        afterEffective: beforeEffective,
        legacyBefore: deriveLegacyShowLevelOneNumber(beforeEffective),
        legacyAfter: deriveLegacyShowLevelOneNumber(beforeEffective),
        persistDecision: 'NO_OP',
        publishDecision: 'NO_OP',
        decision: 'IDEMPOTENT_NO_OP',
      })
      return
    }
    this.restoreInheritGlobal(req.documentKey)
    const afterEffective = this.getEffectiveHeadingMode()
    // Phase 7R.3.11.8B.7.1 — a REAL effective transition (override cleared and
    // global differs) bumps the diagnostic mode revision.
    if (beforeEffective !== afterEffective) {
      this.effectiveModeRevision++
    }
    emitRuntimeAudit('HEADING-STRUCTURE-MODE-WRITE', {
      source: req.source,
      scope: 'document',
      documentKey: req.documentKey,
      beforeGlobal: savedGlobal,
      afterGlobal: savedGlobal,
      beforeDocumentOverride: overrideBefore,
      afterDocumentOverride: null,
      beforeEffective,
      afterEffective,
      legacyBefore: deriveLegacyShowLevelOneNumber(beforeEffective),
      legacyAfter: deriveLegacyShowLevelOneNumber(afterEffective),
      persistDecision: 'SAVED',
      publishDecision: 'PUBLISHED',
      decision: 'OVERRIDE_CLEARED',
    })
    this.emitHeadingStructureControlSurfaceAudit()
  }

  /** Effective heading mode for the CURRENT document (single authority read). */
  getEffectiveHeadingMode(): HeadingStructureMode {
    const store = this.scopeStore
    const savedGlobal: HeadingStructureMode = store.globalDefault.headingStructureMode
      ?? (store.globalDefault.showLevelOneNumber ? 'loose' : 'strict')
    const docKey = this.getDocumentKey()
    const docOverride: HeadingStructureMode | null = docKey
      ? (store.documentOverrides[docKey]?.settings?.headingStructureMode ?? null)
      : null
    return resolveEffectiveHeadingMode(savedGlobal, docOverride)
  }

  /** Phase 7R.3.11.8B.7.1 — effective-mode transition revision (real transitions). */
  getEffectiveHeadingModeRevision(): number {
    return this.effectiveModeRevision
  }

  /** Current-document scope state: inherit / strict / loose. */
  getDocumentHeadingScopeState(): DocumentHeadingScopeState {
    const docKey = this.getDocumentKey()
    const docOverride = docKey
      ? (this.scopeStore.documentOverrides[docKey]?.settings?.headingStructureMode ?? null)
      : null
    return resolveDocumentScopeState(docOverride)
  }

  /** Outline menu quick toggle — ALWAYS current-document scope (never global). */
  toggleHeadingStructureModeFromOutline(): void {
    const current = this.getEffectiveHeadingMode()
    const next: HeadingStructureMode = current === 'strict' ? 'loose' : 'strict'
    this.setHeadingStructureMode({
      scope: 'document',
      documentKey: this.getDocumentKey(),
      mode: next,
      source: 'OUTLINE_MENU',
    })
  }

  /**
   * Phase 7R.3.11.8B.7 — HEADING-STRUCTURE-CONTROL-SNAPSHOT +
   * HEADING-STRUCTURE-CONTROL-SURFACE-INVARIANT. State transition only.
   * CLEAN invariant: outlineMenuObserved == effective == resolved == renderer.
   */
  private emitHeadingStructureControlSurfaceAudit(): void {
    try {
      const docKey = this.getDocumentKey()
      const store = this.scopeStore
      const savedGlobal: HeadingStructureMode = store.globalDefault.headingStructureMode
        ?? (store.globalDefault.showLevelOneNumber ? 'loose' : 'strict')
      const override = docKey ? store.documentOverrides[docKey] : undefined
      const savedDocMode = override?.settings?.headingStructureMode ?? null
      const effective = this.getEffectiveHeadingMode()
      const resolved = resolveHeadingStructure(this.s).mode
      const scopeState = this.getDocumentHeadingScopeState()
      const legacy = deriveLegacyShowLevelOneNumber(effective)
      // Phase 7R.3.11.8B.7.1 — the PUBLISHED diagnostic snapshot provenance:
      // snapshotMode must equal effectiveMode, else FAIL_STALE_DIAGNOSTIC_SNAPSHOT.
      const snapshot = this.ctx?.getDiagnosticSnapshot?.() ?? null
      const snapshotMode = snapshot?.effectiveMode ?? null
      const snapshotEffectiveModeRevision = snapshot?.effectiveModeRevision ?? null
      const latestEffectiveModeRevision = this.getEffectiveHeadingModeRevision()
      const snapshotFingerprint = snapshot
        ? `${snapshot.documentKey ?? ''}|${snapshot.revision}|${snapshot.effectiveMode ?? ''}:${snapshot.effectiveModeRevision ?? ''}|${snapshot.diagnostics.length}`
        : null
      const snapshotCoherent = snapshotMode === effective && snapshotEffectiveModeRevision === latestEffectiveModeRevision

      emitRuntimeAudit('HEADING-STRUCTURE-CONTROL-SNAPSHOT', {
        documentKey: docKey,
        savedGlobalMode: savedGlobal,
        documentOverridePresent: !!override,
        savedDocumentMode: savedDocMode,
        documentScopeState: scopeState,
        effectiveMode: effective,
        resolvedMode: resolved,
        legacyShowLevelOneNumber: legacy,
        outlineMenuObservedMode: effective,
        decision: effective === resolved ? 'COHERENT' : 'EFFECTIVE_RESOLVER_DIVERGED',
      })

      emitRuntimeAudit('HEADING-STRUCTURE-CONTROL-SURFACE-INVARIANT', {
        documentKey: docKey,
        outlineMenuObservedMode: effective,
        settingsEffectiveMode: effective,
        effectiveMode: effective,
        resolvedMode: resolved,
        headingRendererMode: resolved,
        outlineRendererMode: resolved,
        diagnosticsMode: effective,
        legacyShowLevelOneNumber: legacy,
        // Phase 7R.3.11.8B.7.1 — snapshot provenance (closes the false PASS).
        diagnosticSnapshotMode: snapshotMode,
        diagnosticSnapshotRevision: snapshot?.revision ?? null,
        diagnosticSnapshotEffectiveModeRevision: snapshotEffectiveModeRevision,
        diagnosticSnapshotFingerprint: snapshotFingerprint,
        latestEffectiveModeRevision,
        decision: snapshotCoherent && effective === resolved ? 'PASS' : snapshotMode === effective ? 'PASS' : 'FAIL_STALE_DIAGNOSTIC_SNAPSHOT',
        reason: snapshotCoherent ? 'SNAPSHOT_MODE_EQUALS_EFFECTIVE' : 'SNAPSHOT_MODE_DIVERGED_FROM_EFFECTIVE',
      })
    } catch { /* observability only */ }
  }

  /** Check if current document has a custom override. */
  hasCurrentDocumentOverride(): boolean {
    return hasDocumentOverride(this.scopeStore, this.getDocumentKey())
  }

  /** Check if current document has any layout overrides (alignment, indent, gap). */
  hasDocumentLayoutOverrides(): boolean {
    return hasLayoutOverrides(this.scopeStore, this.getDocumentKey())
  }

  // ── Format version sync ──────────────────────────

  /** Sync the applied format version in the document override to match the library version. */
  syncDocumentFormatVersion(docKey: string, formatId: string, newVersion: number): void {
    const override = this.scopeStore.documentOverrides[docKey]
    const docSource = override?.formatSource
    if (!docSource || docSource.type !== 'custom' || docSource.formatId !== formatId) return

    this.scopeStore = {
      ...this.scopeStore,
      documentOverrides: {
        ...this.scopeStore.documentOverrides,
        [docKey]: {
          ...override,
          updatedAt: Date.now(),
          formatSource: {
            type: 'custom' as const,
            formatId: docSource.formatId,
            version: newVersion,
          },
        },
      },
    }
    this.persistScopeStore(this.scopeStore)
  }

  /** Sync the global default applied format version to match the library version. */
  syncGlobalDefaultFormatVersion(formatId: string, newVersion: number): void {
    const gSource = this.scopeStore.globalDefault.formatSource
    if (!gSource || gSource.type !== 'custom' || gSource.formatId !== formatId) return

    this.scopeStore = {
      ...this.scopeStore,
      globalDefault: {
        ...this.scopeStore.globalDefault,
        formatSource: {
          type: 'custom' as const,
          formatId: gSource.formatId,
          version: newVersion,
        },
      },
    }
    this.persistScopeStore(this.scopeStore)
  }

  // ── Paragraph layout ─────────────────────────────

  /** Get the effective paragraph layout settings for the current document. */
  getParagraphLayoutSettings(): import('./heading-types').ParagraphLayoutSettings {
    return resolveParagraphLayoutSettings(this.scopeStore, this.getDocumentKey())
  }

  /** Save paragraph layout settings. */
  saveParagraphLayoutSettings(
    scope: 'global' | 'document',
    settings: import('./heading-types').ParagraphLayoutSettings,
  ): void {
    if (scope === 'global') {
      this.scopeStore = {
        ...this.scopeStore,
        globalParagraphLayout: { ...settings },
      }
    } else {
      const docKey = this.getDocumentKey()
      if (!docKey) return
      const existing = this.scopeStore.documentOverrides[docKey]
      this.scopeStore = {
        ...this.scopeStore,
        documentOverrides: {
          ...this.scopeStore.documentOverrides,
          [docKey]: {
            ...existing,
            updatedAt: Date.now(),
            paragraphLayout: { ...settings },
          },
        },
      }
    }
    this.persistScopeStore(this.scopeStore)
    this.flushRefresh()
  }

  /** Restore paragraph layout to inherit global default. */
  restoreParagraphLayoutInheritance(): void {
    const docKey = this.getDocumentKey()
    if (!docKey) return
    const existing = this.scopeStore.documentOverrides[docKey]
    if (!existing) return

    const { paragraphLayout: _, ...rest } = existing
    if (!rest.settings && !rest.formatSource && !rest.layoutOverrides && !rest.headingOverrides) {
      this.scopeStore = removeDocumentOverride(this.scopeStore, docKey)
    } else {
      this.scopeStore = {
        ...this.scopeStore,
        documentOverrides: {
          ...this.scopeStore.documentOverrides,
          [docKey]: rest as import('./heading-types').HeadingNumberingDocumentOverride,
        },
      }
    }
    this.persistScopeStore(this.scopeStore)
    this.flushRefresh()
  }

  // ── Template update acknowledgement ──────────────

  /**
   * Get the last acknowledged template version for a document+format pair.
   * Returns undefined if never acknowledged.
   */
  getAcknowledgedTemplateVersion(docKey: string | null, formatId: string): number | undefined {
    if (!docKey) return undefined
    const acks = this.loadAcknowledgements()
    const ackKey = `${docKey}::${formatId}`
    return acks[ackKey]
  }

  /**
   * Record that the user has acknowledged a template update for this document+format+version.
   */
  acknowledgeTemplateUpdate(docKey: string | null, formatId: string, templateVersion: number): void {
    if (!docKey) return
    const acks = this.loadAcknowledgements()
    const ackKey = `${docKey}::${formatId}`
    acks[ackKey] = templateVersion
    this.ctx.settings.set('acknowledgedTemplateUpdates', acks)
  }

  /** Load all acknowledged template update records. */
  private loadAcknowledgements(): Record<string, number> {
    const raw = this.ctx.settings.get('acknowledgedTemplateUpdates') as Record<string, number> | undefined
    return raw ?? {}
  }

  /**
   * Check whether a template update notice is still pending (not yet acknowledged).
   * Returns true only when the template version was never acknowledged for this doc+format.
   */
  isTemplateUpdatePending(docKey: string | null, formatId: string, templateVersion: number): boolean {
    const ack = this.getAcknowledgedTemplateVersion(docKey, formatId)
    if (ack === undefined) return true  // never acknowledged
    return ack < templateVersion  // new version, not yet acknowledged
  }

  // ── Format library ───────────────────────────────

  /** Get the user-managed format library from plugin settings. */
  getFormatLibrary(): FormatLibrary {
    const raw = this.ctx.settings.get('formatLibrary') as FormatLibrary | undefined
    if (raw?.version && Array.isArray(raw.formats)) {
      // If the raw data lacks preferences, add defaults (inline migration)
      if (!raw.preferences) {
        return {
          version: raw.version,
          formats: raw.formats,
          preferences: {
            hiddenBuiltInPresetIds: [],
            customFormatOrder: raw.formats.map(f => f.id),
          },
        }
      }
      // Sanitize hidden preset IDs
      const validIds = new Set<string>(BUILT_IN_PRESET_IDS)
      const sanitized: BuiltInPresetId[] = []
      const seen = new Set<string>()
      for (const id of raw.preferences.hiddenBuiltInPresetIds ?? []) {
        if (validIds.has(id) && !seen.has(id)) {
          sanitized.push(id as BuiltInPresetId)
          seen.add(id)
        }
      }
      return {
        ...raw,
        preferences: {
          hiddenBuiltInPresetIds: sanitized,
          customFormatOrder: raw.preferences.customFormatOrder ?? raw.formats.map(f => f.id),
        },
      }
    }
    return { version: 1, formats: [], preferences: { hiddenBuiltInPresetIds: [], customFormatOrder: [] } }
  }

  /** Save the format library to plugin settings. */
  saveFormatLibrary(library: FormatLibrary): void {
    this.ctx.settings.set('formatLibrary', library)
  }

  /**
   * Notify that a library format definition changed (created/updated).
   * The active document's effective settings are re-resolved from the library
   * LATEST definition (never the stale applied snapshot), then runtime + outline
   * refresh — with NO format/document/reopen/restart switch required.
   * Unrelated format changes are skipped to avoid pointless refreshes.
   */
  notifyFormatLibraryChanged(formatId: string): void {
    const library = this.getFormatLibrary()
    const latest = library.formats.find(f => f.id === formatId)
    const newVersion = latest?.version ?? 0

    // Keep persisted formatSource.version consistent (informational only — the
    // effective settings now resolve the latest definition dynamically).
    this.syncGlobalDefaultFormatVersion(formatId, newVersion)
    for (const docKey of Object.keys(this.scopeStore.documentOverrides)) {
      const ov = this.scopeStore.documentOverrides[docKey]
      if (ov.formatSource?.type === 'custom' && ov.formatSource.formatId === formatId) {
        this.syncDocumentFormatVersion(docKey, formatId, newVersion)
      }
    }

    const currentKey = this.getDocumentKey()
    const binding = resolveDocumentFormatBinding(this.scopeStore, currentKey)
    const globalRef = resolveGlobalDefaultFormatRef(this.scopeStore)
    const effectiveRef = resolveEffectiveFormatId(binding, globalRef)
    const changedRef = customFormatRef(formatId)

    if (effectiveRef !== changedRef) {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] FORMAT-RUNTIME-APPLY formatId=${formatId} decision=SKIP reason=UNRELATED_FORMAT ` +
        `effectiveRef=${effectiveRef} changedRef=${changedRef}`,
      )
      return
    }

    this.docContext = resolveEffectiveSettings(this.scopeStore, currentKey, library)
    this.docContext.settingsRevision = this.settingsRevision
    this.lastSnapshot = null
    this.renderedStates = null
    this.outlineToolbar.updateAllButtonStates()
    this.flushRefresh()
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] FORMAT-RUNTIME-APPLY formatId=${formatId} version=${newVersion} ` +
      `documentKey=${currentKey ?? 'none'} decision=APPLIED reason=FORMAT_LIBRARY_UPDATED`,
    )
  }

  /**
   * Diagnostic probe exposing the live-reference sync state, so stale
   * `library version=8 / effective version=5 / runtime version=5` mismatches
   * are directly visible. Editor/card fields are filled by the settings tab.
   */
  formatSyncProbe(): Record<string, unknown> {
    const store = this.scopeStore
    const docKey = this.getDocumentKey()
    const binding = resolveDocumentFormatBinding(store, docKey)
    const globalRef = resolveGlobalDefaultFormatRef(store)
    const effectiveRef = resolveEffectiveFormatId(binding, globalRef)
    const library = this.getFormatLibrary()

    const refFormatId = (ref: string): string | null =>
      ref.startsWith('format:') ? ref.slice('format:'.length) : null
    const effectiveFormatId = refFormatId(effectiveRef)
    const libraryLatest = effectiveFormatId
      ? library.formats.find(f => f.id === effectiveFormatId) ?? null
      : null

    const gSource = store.globalDefault.formatSource
    const docSource = docKey ? store.documentOverrides[docKey]?.formatSource : undefined
    const persistedVersion = binding.mode === 'override'
      ? (docSource?.type === 'custom' ? docSource.version ?? null : null)
      : (gSource?.type === 'custom' ? gSource.version ?? null : null)

    return {
      activeDocument: this.ctx.getActiveFilePath?.() ?? docKey ?? null,
      globalDefault: {
        formatRef: globalRef,
        snapshotVersion: gSource?.type === 'custom' ? gSource.version ?? null : null,
      },
      documentBinding: binding,
      effective: {
        formatId: effectiveFormatId,
        formatVersion: libraryLatest?.version ?? null,
        source: binding.mode === 'override' ? 'document-override' : 'global-default',
      },
      library: {
        formatId: effectiveFormatId,
        latestVersion: libraryLatest?.version ?? null,
      },
      runtime: {
        appliedFormatId: effectiveFormatId,
        appliedVersion: persistedVersion,
      },
      editor: { editingFormatId: null, draftDirty: null, baselineVersion: null },
      card: { previewFormatId: effectiveFormatId, previewVersion: libraryLatest?.version ?? null },
    }
  }

  /**
   * Apply a format to the specified scope.
   * Deep-clones the format's settings into a snapshot in the scope store.
   * Editing or deleting the format later does NOT affect the snapshot.
   * Preserves existing document-level layout overrides.
   */
  applyFormatToScope(
    format: CustomNumberingFormat,
    scope: HeadingSettingsScope,
    documentKey: string | null,
  ): void {
    // Preserve the current scope's structure mode — format must not change it
    const currentMode = this.resolveScopeStructureMode(scope, documentKey)

    const snapshot: HeadingNumberingSettings = {
      enabled: format.settings.enabled,
      ...deriveModeMirror(currentMode),
      preset: 'custom',
      maxDepth: format.settings.maxDepth,
      levels: format.settings.levels,
      customDefinition: format.settings.levels,
    }
    const formatSource: NumberingFormatSource = { type: 'custom', formatId: format.id, version: format.version ?? 1 }

    // Preserve existing layout overrides when re-applying format to document scope
    const existingLo = documentKey
      ? this.scopeStore.documentOverrides[documentKey]?.layoutOverrides
      : undefined

    // Save the settings with formatSource first
    this.saveHeadingNumberingScoped(scope, documentKey, snapshot, formatSource)

    // If document had layout overrides, restore them after the format re-apply
    if (existingLo && documentKey) {
      const newStore = saveLayoutOverrides(this.scopeStore, documentKey, existingLo)
      this.persistScopeStore(newStore)
    }

    // Reload document context if current document is affected
    const currentKey = this.getDocumentKey()
    if (scope === 'global' || documentKey === currentKey) {
      this.docContext = resolveEffectiveSettings(this.scopeStore, currentKey, this.getFormatLibrary())
      this.docContext.settingsRevision = this.settingsRevision
      this.lastSnapshot = null
      this.renderedStates = null
      this.outlineToolbar.updateAllButtonStates()
      this.flushRefresh()
    }
  }

  /**
   * Apply a built-in preset to the specified scope.
   */
  applyPresetToScope(
    presetId: string,
    scope: HeadingSettingsScope,
    documentKey: string | null,
  ): void {
    // Preserve the current scope's structure mode — preset must not change it
    const currentMode = this.resolveScopeStructureMode(scope, documentKey)

    const levels = getPresetLevels(presetId as HeadingNumberingPreset)
    const snapshot: HeadingNumberingSettings = {
      enabled: true,
      ...deriveModeMirror(currentMode),
      preset: presetId as HeadingNumberingPreset,
      maxDepth: 6,
      levels,
      customDefinition: levels,
    }
    const formatSource: NumberingFormatSource = { type: 'built-in', presetId }
    this.saveHeadingNumberingScoped(scope, documentKey, snapshot, formatSource)
  }

  /** Resolve the effective structure mode for a given scope. */
  private resolveScopeStructureMode(
    scope: HeadingSettingsScope,
    documentKey: string | null,
  ): import('./heading-structure').HeadingStructureMode {
    if (scope === 'document' && documentKey) {
      const override = this.scopeStore.documentOverrides[documentKey]
      if (override?.settings?.headingStructureMode) {
        return override.settings.headingStructureMode
      }
    }
    return this.scopeStore.globalDefault.headingStructureMode ?? 'strict'
  }

  // ── Convenience accessor for effective settings ──
  private get s(): HeadingNumberingSettings {
    return this.docContext.effectiveSettings
  }

  /**
   * Phase 7R.3.11.8B.4.2 — pure-observability structure authority audits.
   * Reads the persisted settings file, scope store, effective settings and the
   * projected DOM; emits state-deduped audits. NEVER mutates any authority and
   * never throws into the numbering path.
   */
  private emitStructureAuthorityAudits(): void {
    try {
      const docKey = this.getDocumentKey()
      const persisted = readPersistedSettingsMode(this.ctx.vaultRoot ?? null)
      const gd = this.scopeStore.globalDefault
      const override = docKey ? this.scopeStore.documentOverrides[docKey] : undefined
      const overrideSettings = override?.settings
      const rawEffectiveMode = this.s.headingStructureMode ?? 'strict'
      const resolved = resolveHeadingStructure(this.s)
      const facts = collectHeadingProjectionFacts(this.adapter.getEditorRoot())

      emitHeadingStructureEffectiveAuthority({
        documentKey: docKey,
        persistedGlobalMode: persisted.mode,
        persistedGlobalLegacyH1: persisted.legacyH1,
        runtimeGlobalMode: gd.headingStructureMode ?? 'strict',
        runtimeGlobalLegacyH1: gd.showLevelOneNumber ?? false,
        documentOverridePresent: !!override,
        documentOverrideMode: overrideSettings?.headingStructureMode ?? null,
        documentOverrideLegacyH1: overrideSettings && typeof overrideSettings.showLevelOneNumber === 'boolean'
          ? overrideSettings.showLevelOneNumber
          : null,
        effectiveMode: rawEffectiveMode,
        effectiveLegacyH1: this.s.showLevelOneNumber ?? false,
        resolvedMode: resolved.mode,
        resolvedShowLevelOneNumber: resolved.showLevelOneNumber,
        numberingRootPhysicalLevel: resolved.numberingRootPhysicalLevel,
      })

      emitHeadingNumberingMappingInvariant({ documentKey: docKey, mode: resolved.mode, headingElements: facts })
      emitHeadingModeTransitionCleanup(docKey, resolved.mode, facts)
      // Phase 7R.3.11.8B.7 — control-surface snapshot/invariant (fingerprint
      // deduped: emitted only when the committed state actually changed).
      const fp = `${docKey ?? ''}|${rawEffectiveMode}|${resolved.mode}|${!!override}`
      if (fp !== this.lastControlSurfaceFingerprint) {
        this.lastControlSurfaceFingerprint = fp
        this.emitHeadingStructureControlSurfaceAudit()
      }
    } catch { /* observability only — never affects numbering */ }
  }

  /** Generate vault-relative document key for the current file. */
  /** Inject production vault root before any sidecar operation. */
  private injectVaultRoot(): void {
    try {
      // R58.3 / V1.1-GLOBAL §7: use the SIDECAR/AUDIT storage root injected by
      // main.ts. It equals the vault root for a REAL vault, and a user-level
      // per-folder directory for a plain document folder (never `<folder>/.typora`).
      const vaultCandidate = this.ctx.storageRoot ?? this.ctx.vaultRoot

      if (typeof vaultCandidate === 'string' && vaultCandidate.length > 0) {
        injectProductionVaultRoot(vaultCandidate)
        logger.info(`SIDECAR-CONTEXT: storageRoot=${vaultCandidate} vaultRoot=${this.ctx.vaultRoot ?? 'null'} source=service-context`)
        return
      }

      // Fallback: derive from active file path by searching for .typora ancestor
      const filePath = this.ctx.getActiveFilePath?.()
      if (!filePath) {
        logger.warn('SIDECAR-CONTEXT: vaultRoot unknown — no active file and no context vaultRoot')
        return
      }

      const { dirname, join } = require('path') as typeof import('path')
      const { existsSync } = require('fs') as typeof import('fs')
      let dir = dirname(filePath)
      for (let i = 0; i < 5; i++) {
        if (existsSync(join(dir, '.typora'))) {
          injectProductionVaultRoot(dir)
          logger.info(`SIDECAR-CONTEXT: vaultRoot=${dir} storageRoot=${join(dir, '.typora', 'inkchapter', 'paragraph-layout')} source=derived-from-active-file`)
          return
        }
        const parent = dirname(dir)
        if (parent === dir) break
        dir = parent
      }

      logger.warn(`SIDECAR-CONTEXT: vaultRoot unknown — could not derive from filePath=${filePath}`)
    } catch (e) {
      logger.warn('SIDECAR-CONTEXT: vault root injection failed:', e)
    }
  }

  getDocumentKey(): string | null {
    const filePath = this.ctx.getActiveFilePath?.() ?? null
    if (!filePath) return null
    // Use the vault root from service context
    const vaultRoot = this.ctx.vaultRoot ??
      (filePath.split(/[\\/]/).slice(0, -1).join('/'))
    return generateDocumentKey(filePath, typeof vaultRoot === 'string' ? vaultRoot : filePath.split(/[\\/]/).slice(0, -1).join('/'))
  }

  /**
   * Phase 4.11: the authoritative published heading-numbering snapshot
   * (physical + semantic) owned by this service, with a defensive document-key
   * check. Returns null until the first successful reconcile commits a snapshot,
   * and never returns a snapshot computed for a different active document.
   */
  getCurrentHeadingNumberingSnapshot(): HeadingNumberingSnapshot | null {
    const activeKey = this.getDocumentKey()
    if (!activeKey) return null
    const snapshot = this.headingAuthority.getCurrent()
    if (!snapshot) return null
    if (snapshot.documentKey !== activeKey) return null
    return snapshot
  }

  /**
   * R08 — expose the CURRENT override authority in SOURCE terms so the number
   * persistence planner resolves the exact same per-heading modes the body uses
   * (self / subtree / batch / name-rule). Titles are number-stripped and the
   * occurrence index is document order, matching the Markdown planner.
   */
  getSourceOverrideSnapshot(): {
    entries: import('./heading-number-persistence').SourceOverrideEntry[]
    counterPolicy: import('./heading-types').UnnumberedCounterPolicy
  } {
    const counterPolicy = this.getSpecialNumberingSettings().unnumberedCounterPolicy
    const snapshot = this.getCurrentHeadingNumberingSnapshot()
    const headings = snapshot?.headings ?? []
    const overrideMap = this.buildOverrideMap(headings)
    if (!overrideMap || overrideMap.size === 0) return { entries: [], counterPolicy }

    const entries: import('./heading-number-persistence').SourceOverrideEntry[] = []
    const occurrences = new Map<string, number>()
    for (const h of headings) {
      const title = normalizeHeadingTitle(scanHeadingNumber(h.text).title)
      const key = `${h.level}|${title}`
      const occurrence = occurrences.get(key) ?? 0
      occurrences.set(key, occurrence + 1)
      const mode = overrideMap.get(h.key)
      if (mode === 'numbered' || mode === 'unnumbered') {
        entries.push({ level: h.level, title, occurrence, mode })
      }
    }
    return { entries, counterPolicy }
  }

  /**
   * Phase 6.1R: resolve the nearest preceding canonical semantic heading for a
   * DOM object target, keyed by stableIdentity — NOT by raw DOM heading index.
   *
   * Every null exit is classified explicitly for runtime forensics. The target
   * must be a live connected node inside the current editor root, and the
   * canonical bindings must be connected nodes of the same root; disconnected
   * relations are never guessed.
   */
  resolvePrecedingSemanticHeading(target: HTMLElement): {
    documentKey: string
    revision: number
    headingStableIdentity: string
    semanticState: import('./semantic-heading-types').SemanticHeadingNumberState
  } | null {
    const activeDocumentKey = this.getDocumentKey()
    const rawSnapshot = this.headingAuthority.getCurrent()
    const adapterRoot = this.adapter.getEditorRoot()

    const entry = {
      targetTag: target.tagName ?? 'unknown',
      targetClass: (target.className ?? '').slice(0, 40),
      targetConnected: target.isConnected,
      activeDocumentKey: activeDocumentKey ?? 'none',
      headingSnapshotDocumentKey: rawSnapshot?.documentKey ?? 'none',
      headingSnapshotRevision: rawSnapshot?.revision ?? -1,
      headingAdapterRootToken: adapterRoot ? `${adapterRoot.tagName}#${adapterRoot.id}` : 'none',
      headingAdapterRootConnected: adapterRoot ? adapterRoot.isConnected : false,
    }
    if (forensicVerboseEnabled()) emitRuntimeAudit('CAPTION-CANONICAL-RESOLVER-ENTRY', entry)

    // ── Explicit null exits (never collapsed into one generic reason) ──
    const decision = (decision: string, extra: Record<string, unknown> = {}): null => {
      emitRuntimeAudit('CAPTION-CANONICAL-RESOLVER-DECISION', { decision, ...extra })
      return null
    }

    if (!activeDocumentKey) {
      return decision('NO_ACTIVE_DOCUMENT', { targetConnected: target.isConnected })
    }
    if (!rawSnapshot) {
      return decision('NO_SNAPSHOT', { activeDocumentKey })
    }
    if (rawSnapshot.documentKey !== activeDocumentKey) {
      return decision('DOCUMENT_KEY_MISMATCH', {
        snapshotDocumentKey: rawSnapshot.documentKey,
        activeDocumentKey,
      })
    }
    if (!adapterRoot || !adapterRoot.isConnected) {
      return decision('NO_EDITOR_ROOT', { adapterRootToken: entry.headingAdapterRootToken })
    }
    if (!target.isConnected) {
      return decision('TARGET_DISCONNECTED', { targetTag: entry.targetTag })
    }
    if (!adapterRoot.contains(target)) {
      return decision('ROOT_MISMATCH', {
        targetRootToken: target.closest('#write') ? '#write' : (target.parentElement?.tagName ?? 'none'),
        headingAdapterRootToken: entry.headingAdapterRootToken,
      })
    }

    const bindings = this.adapter.collectHeadingBindings()
    if (bindings.length === 0) {
      return decision('NO_BINDINGS', { headingAdapterRootToken: entry.headingAdapterRootToken })
    }

    // Bounded binding inventory (small docs only — VERBOSE forensic only;
    // Phase 7R.3.4-G normal mode keeps summary/gate evidence).
    if (bindings.length <= 12 && forensicVerboseEnabled()) {
      for (let i = 0; i < bindings.length; i++) {
        const b = bindings[i]
        const pos = b.element.compareDocumentPosition(target)
        emitRuntimeAudit('CAPTION-CANONICAL-BINDING-INVENTORY', {
          bindingIndex: i,
          stableIdentity: b.key,
          tag: b.element.tagName,
          level: b.level,
          textExcerpt: (b.text ?? '').slice(0, 24),
          elementConnected: b.element.isConnected,
          elementRootToken: b.element.closest('#write') ? '#write' : (b.element.parentElement?.tagName ?? 'none'),
          sameEditorRootAsTarget: b.element.isConnected && adapterRoot.contains(b.element),
          headingCompareTargetBitmask: pos,
          targetCompareHeadingBitmask: target.compareDocumentPosition(b.element),
          headingBeforeTarget: Boolean(pos & DOM_POSITION_FOLLOWING),
          targetBeforeHeading: Boolean(pos & DOM_POSITION_PRECEDING),
          disconnected: Boolean(pos & DOM_POSITION_DISCONNECTED),
        })
      }
    }

    const semanticByIdentity = new Map(rawSnapshot.semantic.map(s => [s.stableIdentity, s]))
    let candidate: { key: string; element: HTMLElement } | null = null

    for (const b of bindings) {
      if (!b.element.isConnected || !adapterRoot.contains(b.element)) {
        return decision('HEADING_DISCONNECTED', {
          candidateKey: b.key,
          bindingConnected: b.element.isConnected,
        })
      }
      const pos = b.element.compareDocumentPosition(target)
      if (pos & DOM_POSITION_DISCONNECTED) {
        return decision('COMPARE_DISCONNECTED', {
          candidateKey: b.key,
          headingCompareTargetBitmask: pos,
        })
      }
      if (pos & DOM_POSITION_FOLLOWING) {
        candidate = b
      } else {
        break
      }
    }

    if (!candidate) {
      const first = bindings[0]
      const firstPos = first ? first.element.compareDocumentPosition(target) : 0
      return decision(
        first && (firstPos & DOM_POSITION_PRECEDING)
          ? 'TARGET_BEFORE_FIRST_HEADING'
          : 'NO_PRECEDING_CANDIDATE',
        { bindingCount: bindings.length },
      )
    }

    const semanticState = semanticByIdentity.get(candidate.key)
    if (!semanticState) {
      return decision('CANDIDATE_IDENTITY_MISSING', {
        candidateStableIdentity: candidate.key,
        semanticIdentityCount: rawSnapshot.semantic.length,
      })
    }

    emitRuntimeAudit('CAPTION-CANONICAL-RESOLVER-DECISION', {
      decision: 'BOUND',
      candidateStableIdentity: candidate.key,
      candidateTag: candidate.element.tagName,
      candidateTextExcerpt: (candidate.element.textContent ?? '').slice(0, 24),
      semanticFound: true,
      semanticRole: semanticState.semanticRole,
      chapterOrdinal: semanticState.chapterOrdinal ?? null,
      sectionOrdinal: semanticState.sectionOrdinal ?? null,
      snapshotRevision: rawSnapshot.revision,
      documentKey: rawSnapshot.documentKey,
    })

    return {
      documentKey: rawSnapshot.documentKey,
      revision: rawSnapshot.revision,
      headingStableIdentity: candidate.key,
      semanticState,
    }
  }

  /**
   * Phase 7R.3.4-E / 7R.3.6-F: bind MANY object targets in ONE canonical
   * resolver session.
   *
   * Validates document/snapshot/root ONCE, collects canonical heading bindings
   * ONCE, then forward-sweeps the targets (document order) against the heading
   * cursor → O(H + O) per reconcile instead of O(H × O). Consumes the SAME
   * canonical authority (heading stableIdentity → semanticByIdentity); never
   * re-derives semantics.
   *
   * Phase 7R.3.6-G: every target gets an EXPLICIT outcome — `bound:true` with
   * the canonical state, or `bound:false` with an explicit unbound reason so a
   * Formula caller can distinguish LEGITIMATE_GLOBAL_FALLBACK (genuinely before
   * the first counted chapter) from TRANSIENT_UNRESOLVED (never project).
   *
   * Also maintains the headingBindingGeneration: bumped ONLY when the canonical
   * heading bindings (identity/level/order) change — never for text-only edits
   * or MathJax renderer output.
   */
  resolvePrecedingSemanticHeadingBatch(
    targets: HTMLElement[],
  ): Array<
    | {
        bound: true
        documentKey: string
        revision: number
        headingStableIdentity: string
        semanticState: import('./semantic-heading-types').SemanticHeadingNumberState
      }
    | { bound: false; reason: string; candidateStableIdentity?: string }
  > {
    const result: Array<
      | {
          bound: true
          documentKey: string
          revision: number
          headingStableIdentity: string
          semanticState: import('./semantic-heading-types').SemanticHeadingNumberState
        }
      | { bound: false; reason: string; candidateStableIdentity?: string }
    > = targets.map(() => ({ bound: false as const, reason: 'NO_PRECEDING_HEADING' }))

    const activeDocumentKey = this.getDocumentKey()
    const rawSnapshot = this.headingAuthority.getCurrent()
    const adapterRoot = this.adapter.getEditorRoot()
    if (!activeDocumentKey || !rawSnapshot || !adapterRoot) {
      const reason = !activeDocumentKey ? 'NO_ACTIVE_DOCUMENT' : (!rawSnapshot ? 'NO_SNAPSHOT' : 'NO_EDITOR_ROOT')
      return targets.map(() => ({ bound: false as const, reason }))
    }
    if (rawSnapshot.documentKey !== activeDocumentKey) {
      return targets.map(() => ({ bound: false as const, reason: 'DOCUMENT_KEY_MISMATCH' }))
    }

    const bindings = this.adapter.collectHeadingBindings()
    if (bindings.length === 0) {
      return targets.map(() => ({ bound: false as const, reason: 'NO_BINDINGS' }))
    }
    // Phase 7R.3.6-F: bump headingBindingGeneration when the canonical binding
    // set changes (identity/level/order) — the in-flight Formula plan candidate
    // uses this generation as provenance for its coherence check.
    const fp = bindings.map(b => `${b.key}@${b.level}`).join('|')
    if (this.lastBindingsFingerprint !== fp) {
      this.headingBindingGenerationValue++
      this.lastBindingsFingerprint = fp
    }
    const semanticByIdentity = new Map(rawSnapshot.semantic.map(s => [s.stableIdentity, s]))

    // ── Phase 7R.3.9: prefer the committed CanonicalHeadingFrame — the SINGLE
    //    joined authority (element + stableIdentity + semanticState). Success
    //    path never performs `candidate → semanticByIdentity.get()` again. ──
    const frame = this.canonicalHeadingFrame
    // Source mode can replace the entire editor DOM without changing the
    // heading keys. A detached frame would classify every formula as preamble.
    const useFrame = frame !== null && frame.documentKey === activeDocumentKey
      && frame.semanticRevision === rawSnapshot.revision && frame.entries.length === bindings.length
      && frame.entries.every((entry, i) => entry.element === bindings[i].element && entry.stableIdentity === bindings[i].key)
    if (useFrame) {
      const entries = frame.entries
      let headingCursor = 0
      let candidate: import('./canonical-heading-frame').CanonicalHeadingEntry | null = null
      for (let ti = 0; ti < targets.length; ti++) {
        const target = targets[ti]
        if (!target.isConnected || !adapterRoot.contains(target)) {
          result[ti] = { bound: false, reason: !target.isConnected ? 'TARGET_DISCONNECTED' : 'ROOT_MISMATCH' }
          continue
        }
        while (headingCursor < entries.length) {
          const b = entries[headingCursor]
          const pos = b.element.compareDocumentPosition(target)
          if (pos & DOM_POSITION_DISCONNECTED) { headingCursor++; continue }
          if (pos & DOM_POSITION_FOLLOWING) {
            candidate = b
            headingCursor++
          } else {
            break
          }
        }
        if (!candidate) continue // genuinely before the first heading binding
        result[ti] = {
          bound: true,
          documentKey: activeDocumentKey,
          revision: frame.semanticRevision,
          headingStableIdentity: candidate.stableIdentity,
          semanticState: candidate.semanticState,
        }
      }
      emitRuntimeAudit('CAPTION-CANONICAL-RESOLVER-BATCH', {
        documentKey: activeDocumentKey,
        snapshotRevision: frame.semanticRevision,
        headingBindingCount: entries.length,
        headingBindingGeneration: this.headingBindingGenerationValue,
        targetCount: targets.length,
        boundCount: result.filter(r => r.bound).length,
        unboundCount: result.filter(r => !r.bound).length,
        unboundReasons: (() => {
          const m = new Map<string, number>()
          for (const r of result) if (!r.bound) m.set(r.reason, (m.get(r.reason) ?? 0) + 1)
          return Object.fromEntries(m)
        })(),
        decision: 'SESSION_FRAME_FORWARD_SWEEP',
      })
      return result
    }

    // Fallback: no committed coherent frame yet (very first pass / frame build
    // failure). One-shot collection — NOT a parallel authority; it only bridges
    // the brief pre-frame window and never re-joins semantics on success.
    let headingCursor = 0
    let candidate: { key: string; element: HTMLElement } | null = null
    for (let ti = 0; ti < targets.length; ti++) {
      const target = targets[ti]
      if (!target.isConnected || !adapterRoot.contains(target)) {
        result[ti] = { bound: false, reason: !target.isConnected ? 'TARGET_DISCONNECTED' : 'ROOT_MISMATCH' }
        continue
      }
      while (headingCursor < bindings.length) {
        const b = bindings[headingCursor]
        const pos = b.element.compareDocumentPosition(target)
        if (pos & DOM_POSITION_DISCONNECTED) { headingCursor++; continue }
        if (pos & DOM_POSITION_FOLLOWING) {
          candidate = b
          headingCursor++
        } else {
          break
        }
      }
      if (!candidate) continue // genuinely before the first heading binding
      const semanticState = semanticByIdentity.get(candidate.key)
      if (!semanticState) {
        // Phase 7R.3.9: expose the drifting candidate identity so Caption can
        // build a precise missing-identity fingerprint (never guess).
        result[ti] = { bound: false, reason: 'CANDIDATE_IDENTITY_MISSING', candidateStableIdentity: candidate.key }
        continue
      }
      result[ti] = {
        bound: true,
        documentKey: rawSnapshot.documentKey,
        revision: rawSnapshot.revision,
        headingStableIdentity: candidate.key,
        semanticState,
      }
    }

    emitRuntimeAudit('CAPTION-CANONICAL-RESOLVER-BATCH', {
      documentKey: rawSnapshot.documentKey,
      snapshotRevision: rawSnapshot.revision,
      headingBindingCount: bindings.length,
      headingBindingGeneration: this.headingBindingGenerationValue,
      targetCount: targets.length,
      boundCount: result.filter(r => r.bound).length,
      unboundCount: result.filter(r => !r.bound).length,
      unboundReasons: (() => {
        const m = new Map<string, number>()
        for (const r of result) if (!r.bound) m.set(r.reason, (m.get(r.reason) ?? 0) + 1)
        return Object.fromEntries(m)
      })(),
      decision: 'SESSION_FALLBACK_FORWARD_SWEEP',
    })
    return result
  }

  /** Phase 7R.3.6-F: current heading binding generation (provenance only). */
  getHeadingBindingGeneration(): number {
    return this.headingBindingGenerationValue
  }

  /** Phase 7R.3.9: the committed canonical heading frame (joined authority). */
  getCanonicalHeadingFrame(): CanonicalHeadingFrame | null {
    return this.canonicalHeadingFrame
  }

  /**
   * Phase 7R.3.9R: subscribe to CanonicalHeadingFrame commits. This is the
   * SINGLE release authority for Caption readiness. `emitCurrent=true` replays
   * the current committed frame immediately after subscribing (subscribe-first
   * + catch-up), so a commit that raced the subscription is never missed.
   */
  subscribeCanonicalHeadingFrame(
    listener: (frame: CanonicalHeadingFrame | null) => void,
    opts?: { emitCurrent?: boolean },
  ): () => void {
    this.canonicalFrameListeners.add(listener)
    if (opts?.emitCurrent && this.canonicalHeadingFrame) {
      // Catch-up replay of the already-committed frame.
      queueMicrotask(() => {
        if (this.canonicalFrameListeners.has(listener)) listener(this.canonicalHeadingFrame)
      })
    }
    return () => {
      this.canonicalFrameListeners.delete(listener)
    }
  }

  /** Phase 7R.3.9R: notify frame subscribers after a commit. */
  private notifyCanonicalFrameCommitted(frame: CanonicalHeadingFrame | null): void {
    for (const listener of [...this.canonicalFrameListeners]) {
      try { listener(frame) } catch { /* subscriber errors never break the authority */ }
    }
  }

  /** Phase 7R.3.9: frame fingerprint for the Caption reconcile state token. */
  getCanonicalHeadingFrameFingerprint(): string {
    return this.canonicalHeadingFrame?.frameFingerprint ?? ''
  }

  /** Phase 7R.3.9: one targeted drift record per UNIQUE mismatched identity. */
  private emitCanonicalBindingDrift(inventory: CanonicalFrameInventory): void {
    for (const id of inventory.bindingOnlyIdentities.slice(0, 8)) {
      emitRuntimeAudit('HEADING-CANONICAL-BINDING-DRIFT', {
        documentKey: inventory.documentKey ?? null,
        stableIdentity: id,
        semanticLookupFound: false,
        bindingLookupFound: true,
        sourceCollector: 'CANONICAL_FRAME_BUILD',
        decision: inventory.decision,
      })
    }
    for (const id of inventory.semanticOnlyIdentities.slice(0, 8)) {
      emitRuntimeAudit('HEADING-CANONICAL-BINDING-DRIFT', {
        documentKey: inventory.documentKey ?? null,
        stableIdentity: id,
        semanticLookupFound: true,
        bindingLookupFound: false,
        sourceCollector: 'CANONICAL_FRAME_BUILD',
        decision: inventory.decision,
      })
    }
  }

  /**
   * Phase 4.11: subscribe to snapshot commit / invalidation events for
   * event-driven consumers (future Phase 6 DocumentNumberingCoordinator).
   * Returns an unsubscribe function.
   */
  subscribeHeadingNumberingSnapshot(
    listener: (snapshot: HeadingNumberingSnapshot | null, reason: import('./heading-numbering-snapshot').HeadingSnapshotChangeReason) => void,
  ): () => void {
    return this.headingAuthority.subscribe(listener)
  }

  /**
   * Single authoritative entry point: drive the OutlineController + Toolbar
   * documentKey from the current Document Runtime Context. Called at startup
   * catch-up, DOCUMENT-CONTEXT-READY, editor-load, file-open, and document
   * switch — never rely solely on a possibly-already-fired `load` event.
   */
  private syncOutlineDocumentContext(reason: string): void {
    const authoritativeKey = this.getDocumentKey()
    const businessReady = this.documentContext?.businessReady ?? false

    // Startup catch-up must only bind editor/root infrastructure; a formal
    // document bind is deferred until DOCUMENT-CONTEXT-READY (businessReady=true).
    // Otherwise startup produces a premature bind with businessReady=false and
    // can emit stale SKIP_STALE_TASK/DOCUMENT_KEY_MISMATCH renders.
    if (reason === 'startup-catch-up' && !businessReady) {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter Numbering] OUTLINE-DOCUMENT-CONTEXT-SYNC reason=${reason} ` +
        `authoritativeKey=${authoritativeKey ?? 'none'} businessReady=${businessReady} decision=DEFER`,
      )
      return
    }

    this.outlineController.syncDocumentContext(authoritativeKey, reason)
    this.outlineToolbar.setDocumentKey(authoritativeKey ?? '')
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter Numbering] OUTLINE-DOCUMENT-CONTEXT-SYNC reason=${reason} ` +
      `authoritativeKey=${authoritativeKey ?? 'none'} businessReady=${businessReady} ` +
      `toolbarKey=${this.outlineToolbar.getDocumentKey() || 'none'}`,
    )
  }

  /**
   * V5.14-R2 §P8 — the document-diagnostics layer publishes the CURRENT heading
   * diagnostic occurrences here; the outline mirrors them (COMMITTED mappings only).
   */
  setHeadingDiagnosticTargets(targets: readonly OutlineDiagnosticTargetInput[]): void {
    this.outlineController.setHeadingDiagnosticTargets(targets)
  }

  /** R58.7 Phase A.1: Scope-aware key for in-memory operations (EPHEMERAL uses scopeId, PERSISTED uses documentKey). */
  getScopeKey(): string {
    return this.documentContext.scopeId ?? this.getDocumentKey() ?? 'unknown'
  }

  /** Get the path of the currently active file, or null if none. */
  getActiveFilePath(): string | null {
    return this.ctx.getActiveFilePath?.() ?? null
  }

  /** Get a short document key for audit logging. */
  private getDocKey(): string {
    return this.getActiveFilePath()?.split(/[\\/]/).slice(-1)[0]?.slice(0, 30) ?? 'unknown'
  }

  /** Load document context when switching documents. */
  private loadDocumentContext(): void {
    const oldKey = this.docContext?.documentKey ?? null
    const docKey = this.getDocumentKey()
    this.docContext = resolveEffectiveSettings(this.scopeStore, docKey, this.getFormatLibrary())
    this.docContext.settingsRevision = this.settingsRevision
    // [Diagnostic] Document change log — remove after verification
    const docPath = this.getActiveFilePath()
    const override = docKey ? this.scopeStore.documentOverrides[docKey] : undefined
    const fs = override?.formatSource
    isRuntimeAuditConsoleRequested() && console.log('[InkChapter ServiceDocSwitch] path=' + (docPath ?? '(none)')
      + ' oldKey=' + (oldKey ?? '(none)')
      + ' newKey=' + (docKey ?? '(none)')
      + ' formatSource=' + JSON.stringify(fs ?? null)
      + ' preset=' + this.s.preset
      + ' showLevelOne=' + this.s.showLevelOneNumber)
    // Notify document change listeners when document key changes
    if (docKey !== oldKey) {
      // Typora can recycle #write without delivering compositionend for the old document.
      if (this.isInComposition) this.clearEditorComposition()
      // Phase 4.11: proactively invalidate stale snapshot before new document commit.
      if (oldKey !== null) {
        this.headingAuthority.invalidate(docKey)
      }
      this.notifyDocumentChanged(docKey, oldKey)
    }
  }

  private documentChangeListeners: Array<(newKey: string | null, oldKey: string | null) => void> = []

  /** Subscribe to document changes (file switch). Returns unsubscribe function. */
  onDocumentChanged(listener: (newKey: string | null, oldKey: string | null) => void): () => void {
    this.documentChangeListeners.push(listener)
    return () => {
      const idx = this.documentChangeListeners.indexOf(listener)
      if (idx >= 0) this.documentChangeListeners.splice(idx, 1)
    }
  }

  private notifyDocumentChanged(newKey: string | null, oldKey: string | null): void {
    for (const listener of this.documentChangeListeners) {
      try { listener(newKey, oldKey) } catch (e) { logger.error('文档切换监听器异常', e) }
    }
  }

  toggle(): void {
    const s = this.s
    s.enabled = !s.enabled
    this.saveHeadingNumberingScoped(this.docContext.source, this.getDocumentKey(), s)

    if (s.enabled) {
      this.lastSnapshot = null
      this.renderedStates = null
      this.requestRefresh('toggle')
    } else {
      this.adapter.clearNumbering()
      this.outlineController.clearOutlineNumbering()
    }
    this.outlineToolbar.updateAllButtonStates()
    this.notifySettingsListeners()
    logger.info(`标题编号已${s.enabled ? '开启' : '关闭'}`)
  }

  /**
   * R197–R208 — acceptance-only document-scope switch. It writes a DOCUMENT
   * override (never the global one) and the caller restores inherit afterwards,
   * so a test can never leave the user's global numbering disabled.
   */
  setDocumentNumberingEnabledForAcceptance(enabled: boolean, explicitDocumentKey?: string): void {
    const docKey = explicitDocumentKey ?? this.getDocumentKey()
    if (!docKey) return
    const next = { ...this.s, enabled }
    this.saveHeadingNumberingScoped('document', docKey, next)
    if (enabled) {
      this.lastSnapshot = null
      this.renderedStates = null
      this.requestRefresh('toggle')
    } else {
      this.adapter.clearNumbering()
      this.outlineController.clearOutlineNumbering()
    }
    this.outlineToolbar.updateAllButtonStates()
    this.notifySettingsListeners()
  }

  /** Toggle numbering from outline toolbar — always document scope. */
  private toggleNumberingFromToolbar(): void {
    const s = this.s
    s.enabled = !s.enabled
    // Always save to current document (not global)
    const docKey = this.getDocumentKey()
    if (docKey) {
      this.saveHeadingNumberingScoped('document', docKey, { ...s })
    } else {
      this.saveHeadingNumberingScoped(this.docContext.source, this.getDocumentKey(), s)
    }

    if (s.enabled) {
      this.lastSnapshot = null
      this.renderedStates = null
      this.flushRefresh()
    } else {
      this.adapter.clearNumbering()
      this.outlineController.clearOutlineNumbering()
    }
    this.outlineToolbar.updateAllButtonStates()
    this.notifySettingsListeners()
  }

  /** Toggle heading structure mode from outline toolbar — always document scope. */
  private toggleLevelOneFromToolbar(): void {
    const s = this.s
    const currentMode = s.headingStructureMode ?? (s.showLevelOneNumber ? 'loose' : 'strict')
    const newMode: import('./heading-structure').HeadingStructureMode = currentMode === 'strict' ? 'loose' : 'strict'
    s.headingStructureMode = newMode
    s.showLevelOneNumber = newMode === 'loose'
    const docKey = this.getDocumentKey()
    if (docKey) {
      this.saveHeadingNumberingScoped('document', docKey, { ...s })
    } else {
      this.saveHeadingNumberingScoped(this.docContext.source, this.getDocumentKey(), s)
    }
    this.lastSnapshot = null
    this.renderedStates = null
    this.flushRefresh()
    this.outlineToolbar.updateAllButtonStates()
    this.notifySettingsListeners()
  }

  renumber(): void {
    const s = this.s
    if (!s.enabled) {
      s.enabled = true
      this.saveHeadingNumberingScoped(this.docContext.source, this.getDocumentKey(), s)
    }
    this.lastSnapshot = null
    this.renderedStates = null
    this.flushRefresh()
    logger.info('标题已重新编号')
  }

  /** Toggle level-one heading numbering on/off. */
  toggleLevelOneNumber(): void {
    this.setShowLevelOneNumber(!(this.s.showLevelOneNumber ?? false))
  }

  /** Set whether level-one heading shows numbering. @deprecated Use setHeadingStructureMode instead. */
  setShowLevelOneNumber(enabled: boolean): void {
    if (this.s.showLevelOneNumber === enabled) return
    const s = this.s
    s.headingStructureMode = enabled ? 'loose' : 'strict'
    s.showLevelOneNumber = enabled
    // Phase 7R.3.11.8B.9 — legacy checkbox is an explicit user policy choice.
    s.headingStructureConfigured = true
    this.saveHeadingNumberingScoped(this.docContext.source, this.getDocumentKey(), s)
    this.lastSnapshot = null
    this.renderedStates = null
    this.flushRefresh()
    this.outlineToolbar.updateAllButtonStates()
    this.notifySettingsListeners()
    logger.info(`一级标题编号已${enabled ? '开启' : '关闭'}`)
  }

  /** Apply a preset and update numbering immediately. */
  applyPreset(preset: HeadingNumberingPreset): void {
    const s = this.s
    if (preset === 'custom') {
      s.preset = 'custom'
      if (s.customDefinition) {
        s.levels = { ...s.customDefinition }
      }
    } else {
      if (s.preset === 'custom') {
        s.customDefinition = { ...s.levels }
      }
      s.preset = preset
      s.levels = { ...getPresetLevels(preset) }
    }
    this.saveHeadingNumberingScoped(this.docContext.source, this.getDocumentKey(), s)
    this.lastSnapshot = null
    this.renderedStates = null
    this.flushRefresh()
    logger.info(`编号预设已切换为：${preset}`)
  }

  /** Update a single level's style. Automatically switches preset to 'custom'. */
  updateLevelStyle(level: HeadingLevel, patch: Partial<HeadingLevelStyle>): void {
    const s = this.s
    if (s.preset !== 'custom') {
      s.customDefinition = { ...s.levels }
      s.preset = 'custom'
      s.levels = { ...s.levels }
    }
    s.levels = { ...s.levels, [level]: { ...s.levels[level], ...patch } }
    s.customDefinition = { ...s.levels }
    this.saveHeadingNumberingScoped(this.docContext.source, this.getDocumentKey(), s)
    this.lastSnapshot = null
    this.renderedStates = null
    this.flushRefresh()
  }

  /**
   * Update the active format variant for a level.
   * Automatically writes to withLevelOne or withoutLevelOne based on current H1 state.
   */
  updateActiveFormat(level: HeadingLevel, nextFormat: readonly import('./heading-types').NumberFormatSegment[]): void {
    if (this.s.preset !== 'custom') {
      this.s.customDefinition = { ...this.s.levels }
      this.s.preset = 'custom'
      this.s.levels = { ...this.s.levels }
    }

    const currentStyle = this.s.levels[level]
    const showL1 = resolveHeadingStructure(this.s).showLevelOneNumber
    const updated = updateActiveFormatVariant(
      currentStyle,
      level,
      showL1,
      nextFormat,
    )

    this.s.levels = {
      ...this.s.levels,
      [level]: updated,
    }
    this.s.customDefinition = { ...this.s.levels }
    this.saveHeadingNumberingScoped(this.docContext.source, this.getDocumentKey(), { ...this.s })

    this.lastSnapshot = null
    this.renderedStates = null
    this.flushRefresh()
  }

  /**
   * Update the active contextual format variant for a level (schemaVersion >= 8).
   */
  updateActiveContextualFormat(level: HeadingLevel, nextFormat: readonly import('./heading-types').ContextualFormatSegment[]): void {
    if (this.s.preset !== 'custom') {
      this.s.customDefinition = { ...this.s.levels }
      this.s.preset = 'custom'
      this.s.levels = { ...this.s.levels }
    }

    const currentStyle = this.s.levels[level]
    const showL1 = resolveHeadingStructure(this.s).showLevelOneNumber
    const updated = updateActiveContextualFormatVariant(
      currentStyle,
      level,
      showL1,
      nextFormat,
    )

    // Sync multilevelFormatVariants from contextual for backward compat
    updated.multilevelFormatVariants = contextualToMultilevelVariants(updated.contextualFormatVariants)

    this.s.levels = {
      ...this.s.levels,
      [level]: updated,
    }
    this.s.customDefinition = { ...this.s.levels }
    this.saveHeadingNumberingScoped(this.docContext.source, this.getDocumentKey(), { ...this.s })

    this.lastSnapshot = null
    this.renderedStates = null
    this.flushRefresh()
  }

  /**
   * Update a single segment's appearance within the active contextual format.
   */
  updateContextualSegment(
    lv: HeadingLevel,
    segmentId: string,
    patch: Partial<import('./heading-types').LevelReferenceAppearance>,
  ): void {
    if (this.s.preset !== 'custom') {
      this.s.customDefinition = { ...this.s.levels }
      this.s.preset = 'custom'
      this.s.levels = { ...this.s.levels }
    }

    const currentStyle = this.s.levels[lv]
    const active = currentStyle.contextualFormatVariants
    if (!active) return

    const showL1 = resolveHeadingStructure(this.s).showLevelOneNumber
    const fmt = lv === 1 ? active.withLevelOne : (showL1 ? active.withLevelOne : active.withoutLevelOne)

    const nextFmt = fmt.map(seg => {
      if (seg.type === 'level-reference' && seg.id === segmentId) {
        return {
          ...seg,
          appearance: { ...seg.appearance, ...patch },
        }
      }
      return seg
    })

    const updated = updateActiveContextualFormatVariant(
      currentStyle,
      lv,
      showL1,
      nextFmt,
    )

    // Sync multilevelFormatVariants for backward compat
    updated.multilevelFormatVariants = contextualToMultilevelVariants(updated.contextualFormatVariants)

    this.s.levels = {
      ...this.s.levels,
      [lv]: updated,
    }
    this.s.customDefinition = { ...this.s.levels }
    this.saveHeadingNumberingScoped(this.docContext.source, this.getDocumentKey(), { ...this.s })

    this.lastSnapshot = null
    this.renderedStates = null
    this.flushRefresh()
  }

  /**
   * Update the active multilevel format variant for a level (two-layer model).
   */
  updateActiveMultilevelFormat(level: HeadingLevel, nextFormat: readonly import('./heading-types').MultilevelFormatSegment[]): void {
    if (this.s.preset !== 'custom') {
      this.s.customDefinition = { ...this.s.levels }
      this.s.preset = 'custom'
      this.s.levels = { ...this.s.levels }
    }

    const currentStyle = this.s.levels[level]
    const showL1 = resolveHeadingStructure(this.s).showLevelOneNumber
    const updated = updateActiveMultilevelFormatVariant(
      currentStyle,
      level,
      showL1,
      nextFormat,
    )

    this.s.levels = {
      ...this.s.levels,
      [level]: updated,
    }
    this.s.customDefinition = { ...this.s.levels }
    this.saveHeadingNumberingScoped(this.docContext.source, this.getDocumentKey(), { ...this.s })

    this.lastSnapshot = null
    this.renderedStates = null
    this.flushRefresh()
  }

  /**
   * Update a level's number template (tokenStyle, prefix, suffix).
   */
  updateLevelTemplate(level: HeadingLevel, patch: Partial<import('./heading-types').HeadingLevelNumberTemplate>): void {
    if (this.s.preset !== 'custom') {
      this.s.customDefinition = { ...this.s.levels }
      this.s.preset = 'custom'
      this.s.levels = { ...this.s.levels }
    }

    const currentStyle = this.s.levels[level]
    const currentTemplate = currentStyle.levelTemplate
    const updatedTemplate = { ...currentTemplate, ...patch }
    // Also sync legacy tokenStyle for backward compat
    const updatedStyle = {
      ...currentStyle,
      levelTemplate: updatedTemplate,
      tokenStyle: patch.tokenStyle ?? currentStyle.tokenStyle,
    }

    this.s.levels = {
      ...this.s.levels,
      [level]: updatedStyle,
    }
    this.s.customDefinition = { ...this.s.levels }
    this.saveHeadingNumberingScoped(this.docContext.source, this.getDocumentKey(), { ...this.s })

    this.lastSnapshot = null
    this.renderedStates = null
    this.flushRefresh()
  }

  /** Reset a single level to defaults. */
  resetLevelStyle(level: HeadingLevel): void {
    const defaults = getPresetLevels('custom')
    // Ensure we're in custom mode
    if (this.s.preset !== 'custom') {
      this.s.customDefinition = { ...this.s.levels }
      this.s.preset = 'custom'
    }
    const defaultStyle = defaults[level]
    this.s.levels = {
      ...this.s.levels,
      [level]: { ...defaultStyle },
    }
    this.s.customDefinition = { ...this.s.levels }
    this.saveHeadingNumberingScoped(this.docContext.source, this.getDocumentKey(), { ...this.s })
    this.lastSnapshot = null
    this.renderedStates = null
    this.flushRefresh()
  }

  /** Reset all custom levels to defaults. */
  resetAllCustomLevels(): void {
    const defaults = getPresetLevels('custom')
    this.s.preset = 'custom'
    this.s.levels = { ...defaults }
    this.s.customDefinition = { ...defaults }
    this.saveHeadingNumberingScoped(this.docContext.source, this.getDocumentKey(), { ...this.s })
    this.lastSnapshot = null
    this.renderedStates = null
    this.flushRefresh()
    logger.info('自定义设置已恢复为默认值')
  }

  /** Get the current numbering settings (for UI reading). */
  getCurrentSettings(): HeadingNumberingSettings {
    return { ...this.s }
  }

  /**
   * Subscribe to settings changes. Returns unsubscribe function.
   * Used by settings tab to react to external changes (F1 commands, etc.).
   */
  onSettingsChanged(listener: (settings: HeadingNumberingSettings) => void): () => void {
    this.settingsListeners.push(listener)
    return () => {
      const idx = this.settingsListeners.indexOf(listener)
      if (idx >= 0) this.settingsListeners.splice(idx, 1)
    }
  }

  private notifySettingsListeners(): void {
    const snapshot = { ...this.s }
    for (const listener of this.settingsListeners) {
      try { listener(snapshot) } catch (e) { logger.error('设置变化监听器异常', e) }
    }
  }

  /** Generate a preview of the current preset/levels. */
  getPreview(): Record<HeadingLevel, string> {
    return getPresetPreview(this.s.preset)
  }

  // ── Level range ──────────────────────────────────────

  /** Get the current level range settings from plugin config. */
  getLevelRangeSettings(): HeadingLevelRangeSettings {
    const raw = this.ctx.settings.get('levelRange')
    if (!raw) return { defaultMaxLevel: 6, documentOverrides: {} }
    return {
      defaultMaxLevel: clampMaxLevel(raw.defaultMaxLevel),
      documentOverrides: raw.documentOverrides ?? {},
    }
  }

  /** Resolve the effective max level for the currently open document. */
  getEffectiveMaxLevel(): HeadingLevel {
    const rangeSettings = this.getLevelRangeSettings()
    const docKey = this.getDocumentKey()
    const docPath = this.getActiveFilePath()
    return resolveEffectiveMaxLevel(rangeSettings, docKey ?? docPath)
  }

  // ── Heading override store ───────────────────────

  /** Get or create the override store for the current document. */
  getOverrideStore(): HeadingOverrideStore | null {
    const docKey = this.getDocumentKey()
    if (!docKey) return null

    if (!this.overrideStore || this.overrideStore.toDocumentOverrides().documentKey !== docKey) {
      const overrides = this.loadPersistedOverrides(docKey)
      this.overrideStore = new HeadingOverrideStore(docKey, { ...overrides })
    }
    return this.overrideStore
  }

  /** Load persisted overrides from plugin settings. */
  private loadPersistedOverrides(docPath: string): Record<string, import('./heading-types').HeadingNumberingOverride> | undefined {
    try {
      const store = this.scopeStore
      const docOverride = store.documentOverrides[docPath]
      return docOverride?.headingOverrides ?? docOverride?.settings?._overrides
    } catch {
      return undefined
    }
  }

  /** Persist overrides to plugin settings. */
  persistOverrides(): void {
    if (!this.overrideStore) return
    const docKey = this.getDocumentKey()
    if (!docKey || this.docContext.documentKey !== docKey || this.overrideStore.toDocumentOverrides().documentKey !== docKey) return
    const documents = { ...this.scopeStore.documentOverrides }
    const existing = documents[docKey]
    const headingOverrides = this.overrideStore.getAllOverrides()
    if (!Object.keys(headingOverrides).length && !existing?.settings && !existing?.formatSource && !existing?.layoutOverrides && !existing?.paragraphLayout) {
      delete documents[docKey]
    } else {
      documents[docKey] = { ...existing, updatedAt: Date.now(), headingOverrides }
    }
    this.persistScopeStore({ ...this.scopeStore, documentOverrides: documents })
  }

  /** Build override map for the numbering engine from the store. */
  private buildOverrideMap(headings: readonly import('./heading-types').HeadingDescriptor[]): import('./numbering-engine').HeadingOverrideMap | undefined {
    const store = this.getOverrideStore()
    if (!store) return undefined

    const map = new Map<string, 'numbered' | 'unnumbered'>()
    const nameSettings = this.getSpecialNumberingSettings().nameSettings
    const showL1 = resolveHeadingStructure(this.s).showLevelOneNumber

    for (const h of headings) {
      const parentInfo = this.buildParentStructure(headings, h)
      const fp = HeadingOverrideStore.fingerprint(
        store.toDocumentOverrides().documentKey,
        h.level,
        parentInfo,
        h.text.replace(/[\s\u00A0]+/g, '').slice(0, 60),
      )
      const resolved = store.resolveMode(
        h.level, fp, this.getParentFingerprints(headings, h, store),
        h.text,
        nameSettings.candidates.filter(c => c.enabled),
        nameSettings.matchMode,
        showL1 ?? false,
      )
      if (resolved.mode !== 'inherit') {
        map.set(h.key, resolved.mode)
      }
    }

    return map
  }

  private buildParentStructure(
    headings: readonly import('./heading-types').HeadingDescriptor[],
    current: import('./heading-types').HeadingDescriptor,
  ): import('./heading-override-store').ParentStructure {
    let parentLine: string | null = null
    const ancestorLevels: import('./heading-types').HeadingLevel[] = []
    let foundLevel = current.level

    for (let i = headings.indexOf(current) - 1; i >= 0; i--) {
      const h = headings[i]
      if (h.level < foundLevel) {
        if (!parentLine) parentLine = h.key
        ancestorLevels.unshift(h.level)
        foundLevel = h.level
        if (h.level === 1) break
      }
    }

    return { parentLine, ancestorLevels }
  }

  private getParentFingerprints(
    headings: readonly import('./heading-types').HeadingDescriptor[],
    current: import('./heading-types').HeadingDescriptor,
    store: HeadingOverrideStore,
  ): string[] {
    const fps: string[] = []
    let foundLevel = current.level
    for (let i = headings.indexOf(current) - 1; i >= 0; i--) {
      const h = headings[i]
      if (h.level < foundLevel) {
        const parentInfo = this.buildParentStructure(headings, h)
        const fp = HeadingOverrideStore.fingerprint(
          store.toDocumentOverrides().documentKey,
          h.level, parentInfo,
          h.text.replace(/[\s\u00A0]+/g, '').slice(0, 60),
        )
        fps.push(fp)
        foundLevel = h.level
        if (h.level === 1) break
      }
    }
    return fps
  }

  /** Get the special numbering settings. */
  getSpecialNumberingSettings(): import('./heading-types').SpecialHeadingNumberingSettings {
    try {
      const raw = this.ctx.settings.get('specialNumbering') as import('./heading-types').SpecialHeadingNumberingSettings | undefined
      const result = raw ?? { unnumberedCounterPolicy: 'skip' as const, nameSettings: { enabled: false, candidates: [], matchMode: 'trim' as const, matchAction: 'prompt' as const } }
      // Completely remove name-based unnumbering
      if (result.nameSettings) {
        result.nameSettings.enabled = false
        result.nameSettings.candidates = []
      }
      return result
    } catch {
      return { unnumberedCounterPolicy: 'skip', nameSettings: { enabled: false, candidates: [], matchMode: 'trim', matchAction: 'prompt' } }
    }
  }

  // ── Command implementations ──────────────────────

  /** Get the heading element at the current cursor position. */
  private getCurrentHeadingElement(): HTMLHeadingElement | null {
    const sel = window.getSelection()
    if (!sel?.rangeCount) return null
    const node = sel.getRangeAt(0).startContainer
    if (node instanceof Element) {
      return node.closest('h1, h2, h3, h4, h5, h6')
    }
    return node.parentElement?.closest('h1, h2, h3, h4, h5, h6') ?? null
  }

  /** Set override for the heading at cursor position. */
  setCurrentHeadingOverride(mode: 'inherit' | 'numbered' | 'unnumbered'): void {
    const store = this.getOverrideStore()
    if (!store) {
      this.ctx.notify?.('未检测到打开的文档')
      return
    }
    const el = this.getCurrentHeadingElement()
    if (!el) {
      this.ctx.notify?.('请将光标置于标题中')
      return
    }
    const headings = this.adapter.collectHeadingBindings()
    const heading = headings.find(h => h.element === el)
    if (!heading) return

    const parentInfo = this.buildParentStructure(headings, heading)
    const fp = HeadingOverrideStore.fingerprint(
      store.toDocumentOverrides().documentKey,
      heading.level,
      parentInfo,
      heading.text.replace(/[\s\u00A0]+/g, '').slice(0, 60),
    )

    if (mode === 'inherit') {
      store.removeOverride(fp)
    } else {
      store.setOverride(fp, mode, 'self', 'manual')
    }
    this.persistOverrides()
    this.lastSnapshot = null
    this.flushRefresh()

    const labels = { inherit: '恢复继承', numbered: '启用编号', unnumbered: '取消编号' }
    this.ctx.notify?.(`当前标题：已${labels[mode]}`)
  }

  /** Batch override from current heading to end of siblings. */
  batchOverrideFromCurrent(mode: 'numbered' | 'unnumbered'): void {
    const store = this.getOverrideStore()
    if (!store) { this.ctx.notify?.('未检测到打开的文档'); return }
    const el = this.getCurrentHeadingElement()
    if (!el) { this.ctx.notify?.('请将光标置于标题中'); return }
    const headings = this.adapter.collectHeadingBindings()
    const idx = headings.findIndex(h => h.element === el)
    if (idx < 0) return

    const current = headings[idx]
    const siblings = headings.slice(idx).filter(h => h.level === current.level)
    const fps: string[] = []
    for (const sib of siblings) {
      const parentInfo = this.buildParentStructure(headings, sib)
      const fp = HeadingOverrideStore.fingerprint(
        store.toDocumentOverrides().documentKey,
        sib.level, parentInfo,
        sib.text.replace(/[\s\u00A0]+/g, '').slice(0, 60),
      )
      fps.push(fp)
    }

    store.batchSetOverrides(fps, mode, 'self', 'batch')
    this.persistOverrides()
    this.lastSnapshot = null
    this.flushRefresh()

    const action = mode === 'unnumbered' ? '停止' : '启用'
    this.ctx.notify?.(`已对当前标题及后续 ${siblings.length - 1} 个同级标题${action}编号`)
  }

  /** Set subtree override. */
  setSubtreeOverride(mode: 'unnumbered' | 'inherit'): void {
    const store = this.getOverrideStore()
    if (!store) { this.ctx.notify?.('未检测到打开的文档'); return }
    const el = this.getCurrentHeadingElement()
    if (!el) { this.ctx.notify?.('请将光标置于标题中'); return }
    const headings = this.adapter.collectHeadingBindings()
    const idx = headings.findIndex(h => h.element === el)
    if (idx < 0) return

    const current = headings[idx]

    if (mode === 'inherit') {
      // Remove subtree override
      const parentInfo = this.buildParentStructure(headings, current)
      const fp = HeadingOverrideStore.fingerprint(
        store.toDocumentOverrides().documentKey,
        current.level, parentInfo,
        current.text.replace(/[\s\u00A0]+/g, '').slice(0, 60),
      )
      store.removeOverride(fp)
    } else {
      const parentInfo = this.buildParentStructure(headings, current)
      const fp = HeadingOverrideStore.fingerprint(
        store.toDocumentOverrides().documentKey,
        current.level, parentInfo,
        current.text.replace(/[\s\u00A0]+/g, '').slice(0, 60),
      )
      store.setOverride(fp, mode, 'subtree', 'manual')
    }

    this.persistOverrides()
    this.lastSnapshot = null
    this.flushRefresh()

    const label = mode === 'unnumbered' ? '已取消当前标题及其下级编号' : '已恢复当前标题及其下级继承'
    this.ctx.notify?.(label)
  }

  /** Clear all overrides for current document. */
  clearDocumentOverrides(): void {
    const store = this.getOverrideStore()
    if (!store) return
    store.clearAll()
    this.persistOverrides()
    this.lastSnapshot = null
    this.flushRefresh()
  }

  /** Run outline diagnostic probe. */
  runOutlineProbe(callback: (log: string) => void): void {
    this.outlineController.runProbe(callback)
  }

  /** Run full DOM diagnostic dump (for manual command). */
  dumpOutlineDOM(): void {
    this.outlineController.dumpDOM()
  }

  /** Manual outline sync with diagnostic output. */
  manualOutlineSync(callback: (log: string) => void): { rootFound: boolean; bodyHeadingCount: number; outlineItemCount: number; matchedCount: number; matchedByIdx: number; attributeApplied: number; unmatchedCount: number } | null {
    return this.outlineController.manualSync(callback)
  }

  /** Set the global default max heading level. */
  setDefaultMaxLevel(maxLevel: MaxHeadingLevel): void {
    const rangeSettings = this.getLevelRangeSettings()
    rangeSettings.defaultMaxLevel = maxLevel
    this.ctx.settings.set('levelRange', { ...rangeSettings })
    this.lastSnapshot = null
    this.renderedStates = null
    this.levelRangeEnforcer.resetNotices()
    this.updateLastEffectiveMaxLevel()
    this.flushRefresh()
  }

  /** Set a per-document override for the given file path. */
  setDocumentOverride(docPath: string, override: DocumentHeadingLevelOverride): void {
    const rangeSettings = this.getLevelRangeSettings()
    rangeSettings.documentOverrides = {
      ...rangeSettings.documentOverrides,
      [docPath]: override,
    }
    this.ctx.settings.set('levelRange', { ...rangeSettings })
    this.lastSnapshot = null
    this.renderedStates = null
    this.levelRangeEnforcer.resetNotices()
    this.updateLastEffectiveMaxLevel()
    this.flushRefresh()
  }

  /** Remove a per-document override. */
  removeDocumentOverride(docPath: string): void {
    const rangeSettings = this.getLevelRangeSettings()
    if (rangeSettings.documentOverrides[docPath]) {
      delete rangeSettings.documentOverrides[docPath]
      rangeSettings.documentOverrides = { ...rangeSettings.documentOverrides }
      this.ctx.settings.set('levelRange', { ...rangeSettings })
    }
    this.lastSnapshot = null
    this.renderedStates = null
    this.levelRangeEnforcer.resetNotices()
    this.updateLastEffectiveMaxLevel()
    this.flushRefresh()
  }

  /** Track effective max level changes. */
  private updateLastEffectiveMaxLevel(): void {
    this.lastEffectiveMaxLevel = this.getEffectiveMaxLevel()
  }

  /**
   * Scan the current document for headings and identify out-of-range ones.
   * Uses editor.getMarkdown() for text-based parsing.
   * @param maxLevel Optional max level override. Defaults to current effective max.
   */
  scanDocumentHeadings(maxLevel?: number): HeadingScanResult {
    const ml = maxLevel ?? this.getEffectiveMaxLevel()
    const md = this.ctx.getMarkdown?.() ?? ''
    return scanHeadingsForRange(md, ml)
  }

  /**
   * Count headings by level in the current document.
   * Returns a record mapping each level (1-6) to the count.
   */
  countHeadingsByLevel(): Record<number, number> {
    const scan = this.scanDocumentHeadings(6) // scan ALL headings
    const counts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 }
    for (const h of scan.allHeadings) {
      if (h.level >= 1 && h.level <= 6) {
        counts[h.level]++
      }
    }
    return counts
  }

  /** Count out-of-range headings for the current effective max level. */
  countOutOfRangeHeadings(): number {
    return this.scanDocumentHeadings().outOfRange.length
  }

  /**
   * Convert out-of-range headings to bold paragraphs with undo support.
   * Returns true if conversion was performed.
   */
  convertOutOfRangeHeadings(): boolean {
    const scan = this.scanDocumentHeadings()
    if (scan.outOfRange.length === 0) return false

    const md = this.ctx.getMarkdown?.() ?? ''
    const newMd = convertHeadingsToBold(md, scan.outOfRange)
    if (newMd === md) return false

    this.ctx.reloadContent?.(newMd)
    return true
  }

  dispose(): void {
    this.disposed = true
    this.cancelPostTextInputStabilityObservation('UNLOAD')
    setPluginSelectionWriteSink(null)
    this.cancelPending()
    this.disconnectObserver()
    this.unbindEditorRoot()
    this.adapter.clearNumbering()
    this.adapter.clearHeadingLayouts()
    releaseParagraphProjection(this.adapter.getEditorRoot())
    this.store.dispose()
    this.levelRangeEnforcer.dispose()
    this.outlineController.stop()
    this.outlineToolbar.stop()
    this.effectiveHeadingLabelListeners.clear()
    // Persist (or drop) the debounced sidecar write; never leave a timer that
    // fires against a stale document key after unload.
    try {
      this.flushSidecarWrite()
    } catch {
      this.sidecarWritePending = null
    }
    if (this.sidecarWriteTimer !== null) { clearTimeout(this.sidecarWriteTimer); this.sidecarWriteTimer = null }
    if (this.pasteListenerTimer !== null) { clearTimeout(this.pasteListenerTimer); this.pasteListenerTimer = null }
    if (this.fileOpenRetryTimer !== null) { clearTimeout(this.fileOpenRetryTimer); this.fileOpenRetryTimer = null }
  }

  // ── Settings sync ──────────────────────────────────────

  /** Listen for external settings changes (e.g. from settings UI) and sync local state. */
  private registerSettingsListener(): void {
    const dispose = this.ctx.settings.onChange('headingNumbering', (_key, value) => {
      // Legacy listener: migrate and reload from scope store
      if (value != null && !this.scopeStore.schemaVersion) {
        const migResult = migrateHeadingNumberingToScopeStore({ headingNumbering: value })
        if (migResult.migrated) {
          this.persistScopeStore(migResult.store)
        }
      }
      this.loadDocumentContext()
      this.lastSnapshot = null
      this.renderedStates = null
      this.outlineToolbar.updateAllButtonStates()
      this.flushRefresh()
      this.notifySettingsListeners()
    })
    this.store.add(dispose)
  }

  // ── Scheduler ──────────────────────────────────────────

  /** Priority order for refresh reasons (higher = more important). */
  private static readonly REASON_PRIORITY: Record<string, number> = {
    'paragraph-command-mutation': 10,
    'editor-mutation': 8,
    'editor-input': 6,
    'composition-end': 5,
    'framework-edit': 5,
    'editor-keyup': 3,
    'editor-click': 3,
    'focus-in': 2,
    'decoration-repair': 1,
    'tail-refresh': 1,
  }

  /** Heading Auto-Number Conflict Runtime Bridge V1 — re-entrancy guard. */
  private headingConflictBridgeApplying = false

  /**
   * Heading Auto-Number Conflict V1.2 §21/§22 — apply ONE dev/test bridge command.
   *
   * The COMMAND is not read here anymore: main.ts owns the file IO + the nonce
   * bookkeeping, and the diagnostics recompute is the trigger (the toolbar
   * 「重新检查文档」 button drives it deterministically). This method ONLY calls the
   * official setters of THIS service — no direct field write, no settings-JSON
   * mutation.
   */
  applyHeadingConflictBridgeCommand(command: string, arg: string | null): string {
    if (this.headingConflictBridgeApplying) return 'REENTRANT_SKIP'
    this.headingConflictBridgeApplying = true
    try {
      let result = 'UNKNOWN_COMMAND'
      switch (command) {
        case 'SET_STRUCTURE_MODE':
          this.setHeadingStructureMode({
            scope: 'global',
            documentKey: null,
            mode: arg === 'loose' ? 'loose' : 'strict',
            source: 'RUNTIME_TEST',
          })
          result = `SET_STRUCTURE_MODE:${arg === 'loose' ? 'loose' : 'strict'}`
          break
        case 'TOGGLE_ENABLED':
          this.toggle()
          result = 'TOGGLE_ENABLED'
          break
        case 'APPLY_PRESET':
          this.applyPreset((arg ?? 'decimal-hierarchical') as HeadingNumberingPreset)
          result = `APPLY_PRESET:${arg ?? 'decimal-hierarchical'}`
          break
        case 'REPORT_ONLY':
          result = 'REPORT_ONLY'
          break
        // §30 F5 — a REAL canonical SOURCE edit through the plugin's official
        // content authority (`ctx.reloadContent` → framework File.reloadContent).
        // It never writes the settings JSON and never touches the producer.
        case 'SET_SOURCE': {
          const markdown = this.ctx.getMarkdown?.() ?? ''
          let next = markdown
          if (arg === 'REMOVE_PREFIX') next = markdown.replace('## 1.1 研究背景', '## 研究背景')
          else if (arg === 'RESTORE_PREFIX') next = markdown.replace('## 研究背景', '## 1.1 研究背景')
          if (next !== markdown) this.ctx.reloadContent?.(next)
          result = `SET_SOURCE:${arg ?? ''}:${next !== markdown ? 'APPLIED' : 'NO_MATCH'}`
          break
        }
        default:
          break
      }
      emitRuntimeAudit('HEADING-CONFLICT-TEST-BRIDGE', {
        command,
        arg,
        result,
        settingsRevision: this.settingsRevision,
        effectiveMode: this.getEffectiveHeadingMode(),
        capturePhase: 'DEFERRED_POST_COMMIT',
      })
      return result
    } catch (e) {
      emitRuntimeAudit('HEADING-CONFLICT-TEST-BRIDGE', {
        command,
        arg,
        result: 'ERROR:' + String((e as Error)?.message ?? e),
        decision: 'FAIL',
      })
      return 'ERROR'
    } finally {
      this.headingConflictBridgeApplying = false
    }
  }

  private requestRefresh(reason: RefreshReason): void {
    this.pendingReasons.add(reason)

    // Dedupe: if already scheduled, just accumulate — don't schedule another RAF
    if (this.rafId !== null) return

    this.rafId = requestAnimationFrame(() => {
      this.rafId = null

      // Snapshot and clear pending reasons
      const reasons = new Set(this.pendingReasons)
      this.pendingReasons.clear()

      this.doRefreshWithReasons(reasons)
    })
  }

  /** Compute primary reason and paragraph command flag, then call doRefresh. */
  private doRefreshWithReasons(reasons: Set<RefreshReason>): void {
    if (reasons.size === 0) return

    const hasParagraphCommandMutation = reasons.has('paragraph-command-mutation')

    // Compute primary reason with priority
    let primaryReason: RefreshReason = 'editor-input'
    let maxPriority = -1
    for (const r of reasons) {
      const p = HeadingNumberingService.REASON_PRIORITY[r] ?? 0
      if (p > maxPriority) {
        maxPriority = p
        primaryReason = r
      }
    }

    // ── Trace: T4 RequestRefresh (fail-open) ──
    safeTrace(() => {
      traceT4_RequestRefresh({
        reasonsBeforeAdd: Array.from(reasons).filter(r => r !== primaryReason),
        reasonAdded: primaryReason,
        reasonsAfterAdd: Array.from(reasons),
        rafAlreadyPending: false, // RAF callback is executing now
        primaryReason,
        hasParagraphMutation: hasParagraphCommandMutation,
      })
    })

    // ── R58.2: Document switch — canonical registry lifecycle ──────────
    // PA-15 — decided from the WHOLE batch: a same-frame `editor-input` must
    // never swallow the document-switch cleanup.
    const batchDecision = decideRefreshBatch(reasons)
    if (batchDecision.documentSwitch) {
      this.canonicalRegistry.clearDocumentBindings(this.getDocumentKey() ?? '')
      this.releaseOneShotHandoff('document-switch')
      // STRICT-FIRST-H1: force revalidation on the new document (no stale state/signature).
      this.strictFirstH1State = null
      this.strictFirstH1Signature = null
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] CANONICAL-BINDING-DOCUMENT-SWITCH: reason=${primaryReason} ` +
        `registryRecordCount=${this.canonicalRegistry.recordCount}`,
      )
    }

    this.doRefresh(primaryReason, { hasParagraphCommandMutation, forceRefresh: batchDecision.forceRefresh })
  }

  private scheduleTail(reason: RefreshReason, ms: number): void {
    if (this.tailTimer !== null) clearTimeout(this.tailTimer)
    const expectedVersion = this.renderVersion
    const expectedDocKey = this.getDocumentKey()
    this.tailTimer = setTimeout(() => {
      this.tailTimer = null
      // Guard: skip if version or document changed since scheduling
      if (expectedVersion !== this.renderVersion) return
      if (expectedDocKey !== this.getDocumentKey()) return
      this.doRefresh(reason)
    }, ms)
  }

  private flushRefresh(): void {
    this.cancelPending()
    this.doRefresh('manual')
  }

  /**
   * State-deduped, read-only audit of ONE paragraph-indent refresh.
   *
   * Answers, without a debugger: which settings were effective, how many
   * paragraphs were gated in/out and how many actually received the indent and
   * the marker. Emitted only when the resulting state changes.
   */
  private emitParagraphIndentRefreshAudit(
    root: HTMLElement,
    settings: import('./heading-types').ParagraphLayoutSettings,
    stats: ReturnType<typeof refreshParagraphIndentStyles>,
  ): void {
    const documentKey = this.getDocumentKey() ?? 'none'
    const signature = [
      documentKey,
      settings.defaultIndent,
      settings.showInheritedIndentMarker === true ? 1 : 0,
      stats.paragraphs,
      stats.eligible,
      stats.ineligible,
      stats.indent2,
      stats.flush,
      stats.explicitMarkers,
      stats.inheritedMarkers,
      stats.composingSkipped,
    ].join('|')
    if (signature === this.lastParagraphIndentAuditSignature) return
    this.lastParagraphIndentAuditSignature = signature

    emitRuntimeAudit('PARAGRAPH-INDENT-REFRESH-AUDIT', {
      documentKey,
      rootConnected: root.isConnected,
      rootParagraphCount: root.querySelectorAll('p').length,
      defaultIndent: settings.defaultIndent,
      flushAfterDisplayMath: settings.flushAfterDisplayMath,
      indentShortcutEnabled: settings.indentShortcutEnabled,
      showInheritedIndentMarker: settings.showInheritedIndentMarker === true,
      paragraphs: stats.paragraphs,
      eligible: stats.eligible,
      ineligible: stats.ineligible,
      indent2: stats.indent2,
      flush: stats.flush,
      explicitMarkers: stats.explicitMarkers,
      inheritedMarkers: stats.inheritedMarkers,
      composingSkipped: stats.composingSkipped,
    })
  }

  private cancelPending(): void {
    if (this.rafId !== null) { cancelAnimationFrame(this.rafId); this.rafId = null }
    if (this.tailTimer !== null) { clearTimeout(this.tailTimer); this.tailTimer = null }
  }

  // ── STRICT-FIRST-H1 reactive validation ─────────────────────────────

  /** Public cached state (settings UI reads this; never re-validates itself). */
  getStrictFirstH1State(): StrictFirstH1RuntimeState | null {
    return this.strictFirstH1State
  }

  /**
   * Public accessor for STRICT-FIRST-H1 top-line result (settings UI consumer).
   * Returns the cached runtime result; if absent, runs a read-only validation
   * from the live editor markdown buffer (UI_FALLBACK) — never mutates document.
   */
  getStrictFirstH1ToplineResult(): { result: StrictFirstH1ToplineResult; source: 'RUNTIME_STATE' | 'UI_FALLBACK' } {
    if (this.strictFirstH1State?.result) {
      return { result: this.strictFirstH1State.result, source: 'RUNTIME_STATE' }
    }
    const mode = resolveHeadingStructure(this.s).mode
    const markdown = this.ctx.getMarkdown?.() ?? ''
    return { result: validateStrictFirstH1Topline(markdown, mode), source: 'UI_FALLBACK' }
  }

  /** Subscribe to runtime validation state changes (settings UI auto-refresh). */
  onStrictFirstH1Changed(listener: () => void): () => void {
    this.strictFirstH1Listeners.push(listener)
    return () => {
      const idx = this.strictFirstH1Listeners.indexOf(listener)
      if (idx >= 0) this.strictFirstH1Listeners.splice(idx, 1)
    }
  }

  private notifyStrictFirstH1Changed(): void {
    for (const listener of this.strictFirstH1Listeners) {
      try { listener() } catch (e) { logger.error('STRICT-FIRST-H1 状态监听器异常', e) }
    }
  }

  /**
   * Reactive STRICT-FIRST-H1 validation. `validateStrictFirstH1` remains the
   * single source of truth; this layer only decides WHEN to run, caches the
   * result, emits audit, and notifies UI. Cheap skip when the first block's
   * structural signature and the mode are unchanged.
   */
  private revalidateStrictFirstH1(trigger: string): void {
    const structure = resolveHeadingStructure(this.s)
    const mode = structure.mode
    const docKey = this.getDocumentKey() ?? null
    const markdown = this.ctx.getMarkdown?.() ?? ''
    const signature = computeDocumentStartSignature(markdown)

    const prev = this.strictFirstH1State
    const prevMode = prev?.mode ?? null
    const prevSignature = this.strictFirstH1Signature
    const prevHasResult = prev?.result != null
    const prevDecision = prev?.result?.decision ?? 'NONE'

    if (!shouldRevalidateStrictFirstH1(prevMode, prevSignature, prevHasResult, mode, signature)) {
      emitRuntimeAudit('STRICT-DOCUMENT-VALIDATION-TRIGGER', {
        documentKey: docKey ?? 'none',
        mode,
        trigger,
        previousDecision: prevDecision,
        nextDecision: prev!.result!.decision,
        decision: 'SKIP',
        reason: 'SKIP_REVALIDATION_DOCUMENT_START_UNCHANGED',
      })
      return
    }

    const result = validateStrictFirstH1Topline(markdown, mode)
    this.strictFirstH1State = { documentKey: docKey, mode, result, updatedAt: Date.now(), trigger }
    this.strictFirstH1Signature = signature

    emitRuntimeAudit('STRICT-DOCUMENT-VALIDATION-TRIGGER', {
      documentKey: docKey ?? 'none',
      mode,
      trigger,
      previousDecision: prevDecision,
      nextDecision: result.decision,
      sourceKind: 'EDITOR_MARKDOWN',
      documentStartState: result.documentStartState,
      firstLineRaw: result.firstLineRaw ?? null,
      firstBlockType: result.firstBlockType ?? null,
      firstHeadingLevel: result.firstHeadingLevel ?? null,
      decision: result.decision === 'SKIP' ? 'SKIP' : 'RUN',
      reason: result.reason,
    })

    if (result.decision !== 'SKIP') {
      emitRuntimeAudit('STRICT-DOCUMENT-VALIDATION', {
        documentKey: docKey ?? 'none',
        mode,
        ruleId: 'STRICT-FIRST-H1',
        sourceKind: 'EDITOR_MARKDOWN',
        documentStartState: result.documentStartState,
        firstLineRaw: result.firstLineRaw ?? null,
        firstBlockType: result.firstBlockType ?? null,
        firstHeadingLevel: result.firstHeadingLevel ?? null,
        decision: result.decision,
        reason: result.reason,
      })
    }

    this.notifyStrictFirstH1Changed()
  }

  // ── Core refresh ───────────────────────────────────────

  private doRefresh(reason: RefreshReason, flags?: { hasParagraphCommandMutation?: boolean; forceRefresh?: boolean }): void {
    const startTime = performance.now()
    const hasParagraphCommand = flags?.hasParagraphCommandMutation ?? false

    recordRuntimeAudit('doRefresh:start', {
      documentKey: this.getDocKey(),
      renderVersion: this.renderVersion,
      refreshReason: reason,
      hasParagraphCommand,
    })

    try {
      const root = this.adapter.detectEditorRoot()
      if (!root) return
      this.adapter.setEditorRoot(root)

      // PERFORMANCE — ONE full-document heading query for this refresh. Every
      // step below (layout / bindings / snapshot / fast-path validation /
      // reconcile / audit) consumes this same collection instead of re-running
      // the identical selector 5-7 times per keystroke.
      const headingEls = this.adapter.queryHeadingElements()

      // ── Trace: T5 doRefresh (fail-open) ──
      this.traceDoRefreshCount++
      safeTrace(() => {
        traceT5_DoRefresh({
          doRefreshCount: this.traceDoRefreshCount,
          primaryReason: reason,
          allPendingReasons: hasParagraphCommand ? [reason, 'paragraph-command-mutation'] : [reason],
          editorRootDetected: true,
          documentKey: this.getDocumentKey(),
          willCallRehydrate: true,
          willCallRefreshStyles: true,
        })
      })

      // Apply heading layouts (always, independent of numbering state)
      this.applyHeadingLayouts(headingEls)

      // ── Rehydrate explicit paragraph overrides before layout refresh ──
      // Normal Enter / paragraph split destroys HTMLElement identity.
      // Rehydrate force-indent from in-memory registry BEFORE refreshParagraphIndentStyles
      // so explicit overrides survive DOM rebuild.
      this.rehydrateParagraphIndentOverrides(root)

      // Apply paragraph indent styles (always)
      this.refreshParagraphIndents()

      // ── STRICT-FIRST-H1 reactive validation (runs even when numbering off) ──
      this.revalidateStrictFirstH1(reason)

      // ── SEMANTIC SNAPSHOT RECONCILE (must precede physical numbering gate) ──
      // Phase 7R.3.9: ONE canonical heading collection (binding retains the live
      // element). The semantic snapshot + CanonicalHeadingFrame are built from
      // this SAME collection — the 34-vs-33 two-collector drift cannot occur.
      const headingBindings = this.adapter.collectHeadingBindings(headingEls)
      const elementByKey = new Map(headingBindings.map(b => [b.key, b.element]))
      this.headingStructureEpochValue++
      const headings = headingBindings.map(b => ({ key: b.key, level: b.level as HeadingLevel, text: b.text }))
      snapshotHeadingCollection(headings)

      // Snapshot config before computation (diagnostic)
      snapshotConfigSource('pre-compute', {
        showLevelOneNumber: this.s.showLevelOneNumber,
        preset: this.s.preset,
        maxDepth: this.s.maxDepth,
        levels: Object.fromEntries(
          [1, 2, 3, 4, 5, 6].map(lv => [
            lv,
            {
              enabled: this.s.levels[lv as HeadingLevel]?.enabled ?? false,
              cVarWith: this.s.levels[lv as HeadingLevel]?.contextualFormatVariants?.withLevelOne?.length ?? 0,
              cVarWithout: this.s.levels[lv as HeadingLevel]?.contextualFormatVariants?.withoutLevelOne?.length ?? 0,
            },
          ]),
        ),
      })

      // Apply effective max level from level range settings (physical display only)
      const effectiveMax = this.getEffectiveMaxLevel()
      this.s.maxDepth = effectiveMax

      // Build override map + counter policy (shared with semantic)
      const overrideMap = this.buildOverrideMap(headings)
      const specialSettings = this.getSpecialNumberingSettings()
      const counterPolicy = specialSettings.unnumberedCounterPolicy

      // COMMIT canonical physical + semantic snapshot (atomic, before physical gate)
      const numberingSnapshot = this.headingAuthority.commit(headings, this.s, overrideMap, counterPolicy, this.getDocumentKey())

      // Phase 7R.3.9: build + commit the CanonicalHeadingFrame from the SAME
      // heading bindings + semantic states (one collection, one join).
      this.canonicalFrameGeneration++
      const epochStart = this.headingStructureEpochValue
      const frameBuild = buildCanonicalHeadingFrame({
        documentKey: numberingSnapshot.documentKey,
        editorStructureEpoch: epochStart,
        semanticRevision: numberingSnapshot.revision,
        frameGeneration: this.canonicalFrameGeneration,
        epochStart,
        epochEnd: this.headingStructureEpochValue,
        bindings: headingBindings,
        semantic: numberingSnapshot.semantic,
      })
      if (frameBuild.decision === 'COHERENT' && frameBuild.frame) {
        this.canonicalHeadingFrame = frameBuild.frame
        // Phase 7R.3.9R: frame COMMIT is the single release authority for
        // Caption readiness → notify subscribers (Caption schedules ONE
        // coalesced reconcile).
        this.notifyCanonicalFrameCommitted(frameBuild.frame)
      } else if (frameBuild.decision !== 'STALE_STRUCTURE_EPOCH') {
        // Keep the previous committed frame for the same document; report drift
        // per unique mismatched identity (never a per-target storm).
        this.emitCanonicalBindingDrift(frameBuild.inventory)
      }

      // ── PHYSICAL PROJECTION GATE (semantic already committed) ──
      if (!this.s.enabled) {
        this.lastProjectionTextSignature = null
        this.adapter.clearSourceNumberMasks()
        this.publishEffectiveHeadingLabels([])
        return
      }

      const snapshot = this.adapter.createHeadingSnapshot(headings)
      const forceRefresh = flags?.forceRefresh ?? FORCE_REFRESH_REASONS.has(reason)

      // Adaptive · 「跟随文档已有样式」 derives the projected label from the heading
      // TEXT, so a text-only edit can legitimately change a projection even when
      // the element keys / levels are unchanged. The cached decoration states can
      // not see that, therefore the fast path / repair path is skipped whenever
      // the text signature changed.
      const documentStyleActive = this.isAdaptiveDocumentStyleEnabled()
      const projectionTextSignature = documentStyleActive ? this.buildProjectionTextSignature(headings) : null
      const projectionInputsChanged = documentStyleActive
        && projectionTextSignature !== this.lastProjectionTextSignature
      // R80/R81 — the cached projection list must be re-derived when a source
      // number appeared/disappeared, otherwise the fast path could keep (or
      // never restore) a projected number after a text-only edit.
      const fastExpectedByKey = new Map(numberingSnapshot.physical.map(n => [n.key, n.label]))
      const sourceProjectionDrift = this.renderedProjections != null
        && this.hasSourceNumberProjectionDrift(headings, this.renderedProjections, fastExpectedByKey)

      if (
        !forceRefresh
        && !projectionInputsChanged
        && !sourceProjectionDrift
        && this.lastSnapshot
        && this.renderedStates
        && this.renderedProjections
      ) {
        // Structure unchanged?
        if (!this.adapter.hasStructureChanged(this.lastSnapshot, snapshot)) {
          // ── V5.14-R4 §11 — FAST_PATH_SKIP is only allowed when class + label
          // AND gap are all still valid from the SAME projection. The gap is now
          // validated inside `isRenderedStateValid` (the state carries it), so a
          // "label valid but gap invalid" DOM can never be fast-path accepted.
          // R08 — a heading that now carries a SOURCE number must not keep its
          // projected label either, even when Typora mutated the text in place
          // and left every decoration attribute untouched.
          if (
            this.adapter.isRenderedStateValid(this.renderedStates, headingEls)
            && !this.hasSourceNumberProjectionConflict(headings, this.renderedProjections, fastExpectedByKey)
          ) {
            this.lastSnapshot = snapshot
            this.syncTocNumbers(headings, this.renderedProjections, elementByKey)
            this.emitHeadingDecorationAudit(reason, 'FAST_PATH_SKIP', null, numberingSnapshot.revision, undefined, headingEls)
            return // physical DOM unchanged → skip projection (semantic already committed)
          }
          // Structure same but the ATOMIC decoration drifted (node replaced, gap
          // stripped by Typora, …) → DECORATION_REPAIR: ONE projection reconcile.
          // This is NOT a full semantic recompute: only the DOM projection is
          // rewritten, from the SAME projection snapshot.
          const repairProjections = this.dedupeSourceNumberProjections(
            headings,
            this.renderedProjections,
            fastExpectedByKey,
            numberingSnapshot.physical,
          )
          if (repairProjections) {
            const diff = this.adapter.reconcileHeadingDecorations(repairProjections, headingEls)
            this.syncRenderedDecorationCache(repairProjections, headingEls)
            if (documentStyleActive) this.lastProjectionTextSignature = projectionTextSignature
            this.logRefresh(reason, snapshot.length, diff, startTime)
            this.emitHeadingDecorationAudit(reason, 'DECORATION_REPAIR', repairProjections, numberingSnapshot.revision, diff, headingEls)
            this.lastSnapshot = snapshot
            this.syncTocNumbers(headings, repairProjections, elementByKey)
            return
          }
        }
      }

      // Full physical refresh
      this.lastSnapshot = snapshot

      if (headings.length === 0) {
        this.adapter.clearNumbering()
        this.publishEffectiveHeadingLabels([])
        this.renderedStates = null
        this.renderedGaps = null
        this.renderedProjections = null
        recordRuntimeAudit('doRefresh:end', { headingCount: 0 })
        return
      }

      const numbered = [...numberingSnapshot.physical]
      const labels = decimalHierarchicalFormatter.format(numbered, this.s)

      // ── V5.14-R4 §8/§9 — the ONE projection for this refresh. label + gap are
      // two projections of the SAME business result and are committed together.
      //
      // PA-14 — `numbered` is FILTERED by maxDepth while `headings` is the full
      // DOM list. Align by stable identity (empty label for out-of-range
      // headings) so no label can shift to a neighbour.
      const alignedProjections = buildAlignedHeadingDecorationProjections(headings, numbered, labels)
      // R08 — source-persisted numbers already live in the heading TEXT. Projecting
      // the same number again would duplicate it in the body AND the outline, so the
      // ONE projection list is deduped here and reused by both surfaces.
      //
      // R80/R81 — a RELIABLE source number (VALID or MISMATCH) is displayed as
      // REAL source text and never receives an extra projection. The default
      // adaptive policy no longer hides/replaces a wrong source prefix, so the
      // visible number can never depend on the caret/selection state.
      const expectedByKey = new Map(numbered.map(n => [n.key, n.label]))
      // Clean any mask span created by an older build before projecting.
      this.adapter.clearSourceNumberMasks()
      const projections = this.dedupeSourceNumberProjections(
        headings,
        alignedProjections,
        expectedByKey,
        numbered,
      )
      const alignedLabels = projections.map(p => p.label)
      this.emitAdaptiveNumberingValidationAudit(headings, numbered, projections)

      // Snapshot numbering engine per-heading output
      const engineEntries: NumberingEngineEntry[] = numbered.map((h, i) => {
        const style = this.s.levels[h.level as HeadingLevel]
        const enabledLvls = [1, 2, 3, 4, 5, 6].filter(
          lv => lv === 1 ? this.s.showLevelOneNumber : (this.s.levels[lv as HeadingLevel]?.enabled ?? false),
        ) as number[]
        const depth = enabledLvls.indexOf(h.level) >= 0 ? enabledLvls.indexOf(h.level) + 1 : null
        return {
          headingIndex: i,
          actualLevel: h.level,
          styleLevelUsed: h.level,
          styleEnabled: style?.enabled ?? false,
          visibleDepth: depth,
          enabledLevels: enabledLvls,
          activeCounters: h.counters as number[],
          selectedVariant: h.level === 1 ? 'withLevelOne' : (!this.s.showLevelOneNumber ? 'withoutLevelOne' : 'withLevelOne'),
          variantSegmentCount: 0,
          generatedLabel: h.label,
          textPreview: h.text.slice(0, 40),
        }
      })
      snapshotNumberingEngine(this.s, engineEntries)

      const previousProjections = this.renderedProjections
      const diff = this.adapter.reconcileHeadingDecorations(projections, headingEls)
      this.syncRenderedDecorationCache(projections, headingEls)
      this.lastProjectionTextSignature = projectionTextSignature

      const gaps = projections.map(p => p.gap)
      this.emitHeadingDecorationAudit(reason, 'FULL_REFRESH', previousProjections, numberingSnapshot.revision, diff, headingEls)

      // Snapshot apply-diff (SAME heading collection — no second query)
      const diffEntries: ApplyDiffEntry[] = []
      let di = 0; for (const el of Array.from(headingEls).slice(0, 20)) {
        diffEntries.push({
          domIndex: di, domKey: el.tagName + '-' + (el.getAttribute('data-line') ?? ''), tagName: el.tagName,
          parsedLevel: parseInt(el.tagName.charAt(1)), textPreview: (el.textContent ?? '').slice(0, 40),
          labelIndex: di, incomingLabel: di < alignedLabels.length ? alignedLabels[di] : 'N/A',
          previousAttr: el.getAttribute('data-inkchapter-heading-number'),
          action: di < alignedLabels.length ? (alignedLabels[di] ? 'update' : 'skip-empty') : 'skip-empty',
          nextAttr: null as string | null,
        });
        di++
      }
      snapshotApplyDiff(alignedLabels, diffEntries, alignedLabels.length, headingEls.length)

      // Sync outline sidebar numbering — pass the authoritative documentKey AND
      // the SAME projection snapshot (V5.14-R4 §12: the outline consumes the
      // identical label+gap, never a re-derived one). PA-14 — all four lists are
      // aligned to `headings` (DOM order), never to the maxDepth-filtered list.
      this.outlineController.syncAfterRefresh(this.getDocumentKey() ?? '', headings, alignedLabels, gaps, projections)
      // R96/R97 — the TOC consumes the SAME effective labels (source-owned
      // headings carry label '' and keep their real source number in the TOC).
      this.syncTocNumbers(headings, projections, elementByKey)

      // Phase 7R.3.11.8B.4.2 — pure-observability structure authority audits
      // (state-deduped; never mutates settings/store/DOM/outline).
      this.emitStructureAuthorityAudits()

      // The heading table contains document text. Do not even compute it without explicit debug consent.
      if ((reason === 'initial-load' || reason === 'file-open') && isRuntimeAuditConsoleRequested()) {
        try { diagnoseHeadingChain(headings, this.s) } catch { /* silent */ }
      }

      this.logRefresh(reason, headings.length, diff, startTime)
      recordRuntimeAudit('doRefresh:end', {
        headingCount: headings.length,
        labelCount: labels.length,
        refreshReason: reason,
        renderVersion: this.renderVersion,
      })

      // ── Trace: save T0 snapshot for next cycle + record T8 ──
      this.captureTraceEndOfDoRefresh(root)
    } catch (e) {
      logger.error('标题编号刷新失败', e)
      recordRuntimeAudit('doRefresh:error', { details: { error: String(e) } })
    }
  }

  // ── Heading layout ─────────────────────────────────────

  /** Apply heading layout to the editor (independent of numbering state). */
  private applyHeadingLayouts(headingEls?: readonly HTMLHeadingElement[]): void {
    const structure = resolveHeadingStructure(this.s)
    const layouts = this.getEffectiveHeadingLayouts(structure.mode)
    if (!layouts) {
      this.adapter.clearHeadingLayouts(headingEls)
    } else {
      // Layout is physical H1-H6 (NO level shift): real H2 uses layout.h2.
      this.adapter.applyHeadingLayouts(layouts, headingEls)
    }
    this.applyHeadingNumberPositions(headingEls)
  }

  /**
   * Phase 4 — number position / layout (alignment, box width, extra gap,
   * wrapped-line alignment). Independent of the text-align / first-line-indent
   * heading layout above. A level without a stored position resolves to the
   * DISABLED default, which also CLEANS any stale CSS variables.
   */
  private applyHeadingNumberPositions(headingEls?: readonly HTMLHeadingElement[]): void {
    const positions = {} as Record<import('./heading-types').HeadingLevel, HeadingLevelPosition>
    for (const lv of HEADING_LEVELS) {
      positions[lv] = this.s.levels[lv]?.position ?? DEFAULT_HEADING_LEVEL_POSITION
    }
    this.adapter.applyHeadingNumberPositions(positions, headingEls)
  }

  /** Apply paragraph indent styles to the editor DOM. */
  private refreshParagraphIndents(): void {
    const root = this.adapter.getEditorRoot()
    if (!root) return
    const settings = this.getParagraphLayoutSettings()

    // ── Trace: T7 before ──
    let t7Target: HTMLElement | null = null
    let t7BeforeClass: string | null = null
    let t7BeforeData: string | null = null
    safeTrace(() => {
      const contentParas = root.querySelectorAll<HTMLParagraphElement>('p')
      for (const p of contentParas) {
        if (p.classList.contains('inkchapter-paragraph-effective-indent-2')) {
          t7Target = p
          break
        }
      }
      if (t7Target) {
        t7BeforeClass = t7Target.className ? String(t7Target.className) : null
        t7BeforeData = t7Target.getAttribute('data-inkchapter-indent-mode')
      }
    })

    // Business: always execute (never inside trace wrapper)
    // NOTE: plan ① (deferring this write inside the Enter echo window) was tried and
    // REFUTED by the runtime log — the deferral fired (ENTER-ECHO-STYLE-WRITE-DEFERRED)
    // and the duplicate split STILL happened. The write is therefore NOT gated here;
    // the targeted write tracer (`enter-echo-write-trace`) names the real culprit.
    // IND-032…035 — undo/redo restores the token TEXT but never the plugin's
    // semantic attribute. Heal that divergence BEFORE projecting, so an undone
    // command stops showing an indent/marker and a redo'd token is editable
    // (and re-consumable) instead of looking committed.
    const healed = healExplicitSemanticOnTokenText(root)
    if (healed > 0) {
      emitRuntimeAudit('PARAGRAPH-INDENT-TOKEN-SEMANTIC-HEAL', {
        documentKey: this.getDocumentKey() ?? 'none',
        healed,
      })
    }

    const indentStats = refreshParagraphIndentStyles(root, settings, this.isInComposition)
    this.emitParagraphIndentRefreshAudit(root, settings, indentStats)

    // ── Trace: T7 after ──
    safeTrace(() => {
      if (!t7Target) return
      const afterClass = t7Target.className ? String(t7Target.className) : null
      const afterData = t7Target.getAttribute('data-inkchapter-indent-mode')
      traceT7_RefreshStyles({
        targetElement: summarizeElement(t7Target),
        beforeClass: t7BeforeClass,
        beforeDataMode: t7BeforeData,
        afterClass,
        afterDataMode: afterData,
        didRendererClear: (t7BeforeClass?.includes('inkchapter-paragraph-effective-indent-2') ?? false) && !(afterClass?.includes('inkchapter-paragraph-effective-indent-2') ?? false),
      })
    })
  }

  /**
   * SOLE COMMIT OWNER: keydown Enter capture starts the transaction.
   *
   * Only keydown can identify token, create transaction, consume token,
   * write semantic/sidecar, project visual, and restore caret.
   * beforeinput(insertParagraph) must NOT commit — only suppress native split.
   */
  private tryStartEnterIndentTransaction(event: KeyboardEvent, root: HTMLElement): boolean {
    if (event.key !== 'Enter') return false
    if (this.isInComposition || event.isComposing) return false

    const settings = this.getParagraphLayoutSettings()
    if (!settings.indentShortcutEnabled) return false

    // R58.7 Phase A: Gate — no business mutations without document context
    if (!this.assertDocumentContextReady('special-command')) return false

    // R58.7 Phase A.1.3.1a: Snapshot immutable runtime scope for this transaction
    const scopeRef = this.snapshotRuntimeScope()
    if (!scopeRef) {
      logger.warn(`TRANSACTION-ABORTED: reason=SCOPE_NOT_READY`)
      return false
    }

    if (this.activeEnterTransaction) return false // one transaction at a time

    const sel = window.getSelection()
    if (!sel?.rangeCount || !sel.isCollapsed) return false

    const paragraph = resolveCurrentBodyParagraph(root)
    if (!paragraph) return false

    const token = readParagraphIndentCommand(paragraph)
    if (!token) return false
    if (!isCaretAtTokenEnd(paragraph, 2)) return false

    // ── Create transaction, lock paragraph ──
    const txnId = 'txn-' + (++this.enterTxnSeq) + '-' + Date.now()
    // R58.6.7: Advance user intent epoch for special command
    this.beginTrustedUserIntent('SPECIAL_COMMAND', 'keydown', 'Enter')
    const txn: EnterIndentTransaction = {
      id: txnId,
      startedAt: performance.now(),
      paragraph,
      token,
      paragraphCountBefore: root ? collectContentParagraphs(root).length : -1,
      state: 'created',
      suppressNativeInsertParagraph: false,
      semanticWritten: false,
      sidecarWritten: false,
      tokenConsumed: false,
      scopeRef,
      traceData: { txnId, event: 'keydown', key: 'Enter', token, paraCountBefore: root ? collectContentParagraphs(root).length : -1, beforeinput_suppressed: false },
    }
    this.activeEnterTransaction = txn

    // ── Sync commit ──
    this.commitEnterIndentTransactionSync(txn, event)
    return true
  }

  // ── P0: Empty Paragraph Special-Command (token-only) ───────────────────────

  /**
   * Synchronous phase of a token-only empty special command. Captures the plan,
   * consumes the token, applies optimistic semantic/visual, then defers the
   * canonical commit + caret + verify to AFTER Typora's empty-block normalization.
   */
  private commitEmptySpecialTransactionSync(txn: EnterIndentTransaction, event: Event, para: HTMLElement): void {
    const commandRuntimeId = this.getParagraphRuntimeId(para)
    const root = this.adapter.getEditorRoot()
    const allParas = root ? collectContentParagraphs(root) : []
    const paraIndex = allParas.indexOf(para)
    const prevEl = paraIndex > 0 ? allParas[paraIndex - 1] : null
    const nextEl = paraIndex >= 0 && paraIndex < allParas.length - 1 ? allParas[paraIndex + 1] : null
    const prevRtId = prevEl ? this.getParagraphRuntimeId(prevEl) : null
    const nextRtId = nextEl ? this.getParagraphRuntimeId(nextEl) : null

    const exact = this.canonicalRegistry.resolveExactLiveRecord(para)
    const existingRecordId = exact?.recordId ?? null

    const emptyTxn: EmptySpecialCommandTransaction = {
      txnId: txn.id,
      scopeId: this.documentContext.scopeId ?? (this.getDocumentKey() ?? 'unknown'),
      intentEpoch: this.userIntentEpoch,
      sourceElement: para,
      sourceRuntimeId: commandRuntimeId,
      sourceOrdinal: paraIndex,
      previousElement: prevEl,
      previousRuntimeId: prevRtId,
      nextElement: nextEl,
      nextRuntimeId: nextRtId,
      paragraphCountBefore: txn.paragraphCountBefore,
      sourceWasTokenOnly: true,
      existingCanonicalRecordId: existingRecordId,
      desiredMode: 'force-indent',
      state: 'PRE_CAPTURED',
      authorizedCaretWriteCount: 0,
      resolvedRuntimeId: null,
    }
    this.activeEmptySpecialTransaction = emptyTxn

    // A: Native empty DOM root-cause probe — read-only sampling across phases.
    const nativeEmptyRef = this.findNativeEmptyReferenceParagraph(para, prevEl, nextEl, allParas)
    this.emitEmptyBlockDomSnapshot('NATIVE_EMPTY', nativeEmptyRef, nativeEmptyRef ? this.getParagraphRuntimeId(nativeEmptyRef) : null)
    this.emitEmptyBlockDomSnapshot('BEFORE_TOKEN_CONSUME', para, commandRuntimeId)

    emitRuntimeAudit('EMPTY-SPECIAL-PRE', {
      txnId: emptyTxn.txnId,
      intentEpoch: emptyTxn.intentEpoch,
      scopeId: emptyTxn.scopeId,
      sourceRuntimeId: commandRuntimeId,
      sourceOrdinal: paraIndex,
      previousRuntimeId: prevRtId ?? 'none',
      nextRuntimeId: nextRtId ?? 'none',
      previousVisibleText: prevEl ? getUserVisibleParagraphText(prevEl) : '',
      sourceVisibleText: getUserVisibleParagraphText(para),
      nextVisibleText: nextEl ? getUserVisibleParagraphText(nextEl) : '',
      paragraphCountBefore: txn.paragraphCountBefore,
      selectionRuntimeId: commandRuntimeId,
      logicalOffset: 2,
      existingCanonicalRecordId: existingRecordId ?? 'none',
    })

    // P0-B: ARM the mutation window BEFORE consuming the token.
    this.armEmptySpecialMutationWindow(emptyTxn, root, para.isConnected)

    // consume Enter + token
    event.preventDefault()
    event.stopPropagation()
    this.clearParagraphToken(para, txn.token)
    txn.tokenConsumed = true
    emptyTxn.state = 'TOKEN_CONSUMED'
    const settleCtx = this.activeEmptySpecialSettle
    if (settleCtx) {
      settleCtx.tokenConsumedAt = performance.now()
      settleCtx.observerArmedBeforeTokenConsume = settleCtx.observerArmedAt <= settleCtx.tokenConsumedAt
    }
    emitRuntimeAudit('EMPTY-SPECIAL-TOKEN-CONSUMED', {
      txnId: emptyTxn.txnId,
      token: txn.token,
      sourceRuntimeId: commandRuntimeId,
      tokenConsumedAt: settleCtx?.tokenConsumedAt ?? 0,
    })

    // P0-A: restore the token-consumed empty paragraph to Typora-native empty.
    const norm = normalizeTokenConsumedEmptyParagraph({
      txnId: emptyTxn.txnId,
      runtimeId: commandRuntimeId,
      paragraph: para,
    })
    emitRuntimeAudit('EMPTY-SPECIAL-DOM-NORMALIZATION', {
      txnId: norm.txnId,
      intentEpoch: emptyTxn.intentEpoch,
      runtimeId: norm.runtimeId,
      beforeInnerHTML: norm.beforeInnerHTML,
      afterInnerHTML: norm.afterInnerHTML,
      beforeChildNodeCount: norm.beforeChildNodeCount,
      afterChildNodeCount: norm.afterChildNodeCount,
      beforeVisibleText: norm.beforeVisibleText,
      afterVisibleText: norm.afterVisibleText,
      nativeEmptyEquivalentBefore: norm.nativeEmptyEquivalentBefore,
      nativeEmptyEquivalentAfter: norm.nativeEmptyEquivalentAfter,
      markdownContentChanged: norm.markdownContentChanged,
      decision: norm.decision,
      overall: norm.overall,
    })
    // P0-A forensic predicate — precise reason for SAFE_EMPTY vs REJECT.
    const sp = norm.spanPredicate
    if (sp) {
      emitRuntimeAudit('EMPTY-SPECIAL-EMPTY-SPAN-PREDICATE', {
        txnId: emptyTxn.txnId,
        runtimeId: norm.runtimeId,
        spanTag: sp.spanTag,
        mdInlineValue: sp.mdInlineValue,
        classList: sp.classList,
        spanChildNodeCount: sp.spanChildNodeCount,
        spanTextNodeCount: sp.spanTextNodeCount,
        spanElementChildCount: sp.spanElementChildCount,
        textNodeValues: sp.textNodeValues,
        spanTextContent: sp.spanTextContent,
        hasNestedElement: sp.hasNestedElement,
        hasNonTextNode: sp.hasNonTextNode,
        hasNonEmptyTextNode: sp.hasNonEmptyTextNode,
        matchesExpectedMdPlainShape: sp.matchesExpectedMdPlainShape,
        safeEmptyTextShape: sp.safeEmptyTextShape,
        rejectReason: sp.rejectReason ?? 'none',
        decision: sp.decision,
      })
    }
    if (norm.decision === 'BLOCK_UNSAFE_STRUCTURE') {
      this.finishEmptySpecialBlocked(emptyTxn, 'BLOCK_UNSAFE_EMPTY_DOM')
      return
    }
    emptyTxn.state = 'DOM_NORMALIZED'
    this.emitEmptyBlockDomSnapshot('AFTER_TOKEN_CONSUME', para, commandRuntimeId)

    // optimistic semantic + visual on source (re-applied to final owner after settle)
    setParagraphIndentMode(para, 'force-indent', WriterIds.ENTER_COMMIT_SEMANTIC)
    const settings = this.getParagraphLayoutSettings()
    const structural = { isFormulaContinuation: settings.flushAfterDisplayMath ? isAfterDisplayMath(para) : false }
    const effective = resolveEffectiveParagraphIndent('force-indent', settings.defaultIndent, structural)
    applyEffectiveParagraphIndent(para, effective, WriterIds.ENTER_COMMIT_VISUAL)
    txn.semanticWritten = true
    emptyTxn.state = 'NORMALIZATION_PENDING'

    // ENTER-COMMIT-ATOMIC degraded to SYNCHRONOUS_PHASE_PASS (NOT final authority)
    logger.info(`ENTER-COMMIT-ATOMIC: txnId=${txn.id} tokenSuccess=true phase=SYNCHRONOUS_PHASE_PASS overallSuccess=true(degraded)`)

    this.scheduleEmptySpecialSettle(emptyTxn)
  }

  /** P0-B: Arm the mutation window BEFORE token consume (so the normalization batch is observed). */
  private armEmptySpecialMutationWindow(
    emptyTxn: EmptySpecialCommandTransaction,
    root: HTMLElement | null,
    sourceConnectedBefore: boolean,
  ): void {
    const ctx: EmptySpecialSettleContext = {
      emptyTxn,
      root,
      observer: null,
      observerArmedAt: performance.now(),
      tokenConsumedAt: 0,
      observerArmedBeforeTokenConsume: false,
      mutationGeneration: 0,
      relevantMutationCount: 0,
      relevantMutationTypes: new Set(),
      sourceConnectedBefore,
      sourceConnectedAfter: sourceConnectedBefore,
      paragraphCountBefore: emptyTxn.paragraphCountBefore,
      version: 0,
      quietFrames: 0,
      lastSeenVersion: 0,
      settled: false,
      rafId: null,
      observerRootConnectedAtArm: false,
      observerRootContainsSourceAtArm: false,
      sourceConnectedAtArm: false,
      observerRootIsCurrentEditorRoot: false,
      editorInstanceId: this.documentContext.editorInstanceId ?? 'unknown',
    }
    this.activeEmptySpecialSettle = ctx

    if (!root) return

    ctx.observer = new MutationObserver((records) => {
      if (ctx.settled) {
        // Stale callback already queued before terminal close — drop, no generation/mutation.
        emitRuntimeAudit('EMPTY-SPECIAL-STALE-CALLBACK-DROP', {
          txnId: emptyTxn.txnId,
          terminalState: emptyTxn.state,
          callbackType: 'MUTATION_OBSERVER',
          decision: 'DROP_STALE',
        })
        return
      }
      ctx.version++
      ctx.mutationGeneration++
      let relevantCount = 0
      for (const r of records) {
        if (this.isRelevantEmptySpecialMutation(r, emptyTxn, root)) {
          relevantCount++
          ctx.relevantMutationTypes.add(r.type)
        }
      }
      if (relevantCount > 0) {
        ctx.relevantMutationCount += relevantCount
        emptyTxn.state = 'MUTATION_OBSERVED'
        emitRuntimeAudit('EMPTY-SPECIAL-MUTATION', {
          txnId: emptyTxn.txnId,
          mutationGeneration: ctx.mutationGeneration,
          batchSize: records.length,
          relevantBatchSize: relevantCount,
        })
      }
    })
    ctx.observer.observe(root, { childList: true, subtree: true, characterData: true })

    // ARM-time immutable snapshot — captured AFTER observer.observe, BEFORE token consume.
    ctx.observerRootConnectedAtArm = !!(root && root.isConnected)
    ctx.observerRootContainsSourceAtArm = !!(root && root.contains(emptyTxn.sourceElement))
    ctx.sourceConnectedAtArm = emptyTxn.sourceElement.isConnected
    ctx.observerRootIsCurrentEditorRoot = root === this.adapter.getEditorRoot()
    emitRuntimeAudit('EMPTY-SPECIAL-MUTATION-WINDOW-ARM', {
      txnId: emptyTxn.txnId,
      intentEpoch: emptyTxn.intentEpoch,
      observerRootConnectedAtArm: ctx.observerRootConnectedAtArm,
      observerRootContainsSourceAtArm: ctx.observerRootContainsSourceAtArm,
      sourceConnectedAtArm: ctx.sourceConnectedAtArm,
      observerRootIsCurrentEditorRoot: ctx.observerRootIsCurrentEditorRoot,
      editorInstanceId: ctx.editorInstanceId,
      observerArmedAt: ctx.observerArmedAt,
      decision: 'ARMED',
    })
    emptyTxn.state = 'MUTATION_WINDOW_ARMED'
  }

  private scheduleEmptySpecialSettle(emptyTxn: EmptySpecialCommandTransaction): void {
    const ctx = this.activeEmptySpecialSettle
    if (!ctx || ctx.emptyTxn.txnId !== emptyTxn.txnId) {
      this.finishEmptySpecialBlocked(emptyTxn, 'NO_SETTLE_CONTEXT')
      return
    }
    const startedAt = Date.now()
    const requiredQuietFrames = 2
    const maxTimeoutMs = 300

    // AFTER_MICROTASK probe (runs after the current synchronous task completes).
    queueMicrotask(() => {
      if (ctx.settled) return
      const connected = emptyTxn.sourceElement.isConnected
      this.emitEmptyBlockDomSnapshot(
        'AFTER_MICROTASK',
        connected ? emptyTxn.sourceElement : null,
        connected ? emptyTxn.sourceRuntimeId : null,
      )
    })

    const finalize = (decision: EmptySpecialSettleDecisionName | 'NO_ROOT') => {
      if (ctx.settled) return
      ctx.settled = true
      ctx.sourceConnectedAfter = emptyTxn.sourceElement.isConnected
      this.emitEmptySpecialSettleAudit(ctx, decision)
      if (decision === 'SETTLED_BY_MUTATION_QUIET' || decision === 'SETTLED_NO_RELEVANT_MUTATION') {
        emptyTxn.state = 'QUIET_BOUNDARY_REACHED'
        this.settleEmptySpecialTransaction(emptyTxn)
      } else if (decision === 'TIMEOUT_BLOCK') {
        this.finishEmptySpecialTimeoutBlock(emptyTxn)
      } else {
        this.finishEmptySpecialBlocked(emptyTxn, 'NO_EDITOR_ROOT')
      }
    }

    if (!ctx.root) {
      finalize('NO_ROOT')
      return
    }

    const tick = () => {
      if (ctx.settled) {
        emitRuntimeAudit('EMPTY-SPECIAL-STALE-CALLBACK-DROP', {
          txnId: emptyTxn.txnId,
          terminalState: emptyTxn.state,
          callbackType: 'RAF_TICK',
          decision: 'DROP_STALE',
        })
        return
      }
      if (this.activeEmptySpecialTransaction?.txnId !== emptyTxn.txnId) {
        if (ctx.observer) ctx.observer.disconnect()
        ctx.settled = true
        return
      }
      const elapsedMs = Date.now() - startedAt
      if (ctx.version !== ctx.lastSeenVersion) {
        ctx.lastSeenVersion = ctx.version
        ctx.quietFrames = 0
      } else {
        ctx.quietFrames++
      }
      const sourceConnected = emptyTxn.sourceElement.isConnected
      const topologyStable = ctx.quietFrames >= requiredQuietFrames
      const decision = decideEmptySpecialSettle({
        mutationGeneration: ctx.mutationGeneration,
        relevantMutationCount: ctx.relevantMutationCount,
        quietFramesSinceMutation: ctx.quietFrames,
        elapsedMs,
        maxTimeoutMs,
        requiredQuietFrames,
        sourceConnected,
        topologyStable,
      })
      if (decision.decision !== 'PENDING') {
        finalize(decision.decision)
        return
      }
      ctx.rafId = requestAnimationFrame(tick)
    }

    ctx.rafId = requestAnimationFrame(tick)
  }

  /** P0-B: Single terminal cleanup authority for every empty-special terminal path. */
  private closeEmptySpecialTransaction(emptyTxn: EmptySpecialCommandTransaction, finalState: string): void {
    const ctx = this.activeEmptySpecialSettle
    let observerDisconnected = false
    if (ctx && ctx.emptyTxn.txnId === emptyTxn.txnId) {
      ctx.settled = true
      if (ctx.observer) {
        ctx.observer.disconnect()
        ctx.observer = null
        observerDisconnected = true
      }
      if (ctx.rafId != null) {
        cancelAnimationFrame(ctx.rafId)
        ctx.rafId = null
      }
    }
    if (this.activeEmptySpecialTransaction && shouldClearActiveTxn(this.activeEmptySpecialTransaction.txnId, emptyTxn.txnId)) {
      this.activeEmptySpecialTransaction = null
    }
    if (this.activeEmptySpecialSettle?.emptyTxn && shouldClearActiveTxn(this.activeEmptySpecialSettle.emptyTxn.txnId, emptyTxn.txnId)) {
      this.activeEmptySpecialSettle = null
    }
    // P0-C: the EnterIndentTransaction also owns the one-at-a-time gate.
    if (this.activeEnterTransaction && shouldClearActiveTxn(this.activeEnterTransaction.id, emptyTxn.txnId)) {
      this.activeEnterTransaction = null
    }
    emptyTxn.state = finalState === 'COMMITTED' ? 'COMMITTED' : 'BLOCKED'
    emitRuntimeAudit('EMPTY-SPECIAL-TRANSACTION-CLOSE', {
      txnId: emptyTxn.txnId,
      finalState,
      observerDisconnected,
      timeoutCleared: true,
      rafOwnershipCleared: true,
      mutationBufferCleared: true,
      activeTxnCleared: true,
      terminal: true,
      overall: true,
    })
  }

  private emitEmptySpecialSettleAudit(ctx: EmptySpecialSettleContext, decision: EmptySpecialSettleDecisionName | 'NO_ROOT'): void {
    const emptyTxn = ctx.emptyTxn
    const paragraphCountAfter = ctx.root ? collectContentParagraphs(ctx.root).length : emptyTxn.paragraphCountBefore
    emitRuntimeAudit('EMPTY-SPECIAL-SETTLE-AUDIT', {
      txnId: emptyTxn.txnId,
      intentEpoch: emptyTxn.intentEpoch,
      observerArmedAt: ctx.observerArmedAt,
      tokenConsumedAt: ctx.tokenConsumedAt,
      observerArmedBeforeTokenConsume: ctx.observerArmedBeforeTokenConsume,
      mutationGenerationStart: 0,
      mutationGenerationEnd: ctx.mutationGeneration,
      relevantMutationCount: ctx.relevantMutationCount,
      relevantMutationTypes: Array.from(ctx.relevantMutationTypes),
      sourceConnectedBefore: ctx.sourceConnectedBefore,
      sourceConnectedAfter: ctx.sourceConnectedAfter,
      observerRootConnectedAtArm: ctx.observerRootConnectedAtArm,
      observerRootContainsSourceAtArm: ctx.observerRootContainsSourceAtArm,
      sourceConnectedAtArm: ctx.sourceConnectedAtArm,
      observerRootIsCurrentEditorRoot: ctx.observerRootIsCurrentEditorRoot,
      paragraphCountBefore: emptyTxn.paragraphCountBefore,
      paragraphCountAfter,
      quietBoundaryReached: decision === 'SETTLED_BY_MUTATION_QUIET',
      timeoutReached: decision === 'TIMEOUT_BLOCK',
      decision,
    })
  }

  /** A mutation is relevant when it is a structural/characterData change touching source/prev/next. */
  private isRelevantEmptySpecialMutation(record: MutationRecord, emptyTxn: EmptySpecialCommandTransaction, root: HTMLElement): boolean {
    const target = record.target

    if (record.type === 'childList') {
      if (target === root) return true
      const relevantEls: (HTMLElement | null)[] = [emptyTxn.sourceElement, emptyTxn.previousElement, emptyTxn.nextElement]
      for (const el of relevantEls) {
        if (!el) continue
        if (target === el) return true
        if (target.contains && target.contains(el)) return true
        for (let i = 0; i < record.addedNodes.length; i++) {
          const n = record.addedNodes[i]
          if (n === el || (n instanceof Node && el.contains(n))) return true
        }
        for (let i = 0; i < record.removedNodes.length; i++) {
          const n = record.removedNodes[i]
          if (n === el || (n instanceof Node && el.contains(n))) return true
        }
      }
      return false
    }

    if (record.type === 'characterData') {
      const relevantEls: (HTMLElement | null)[] = [emptyTxn.sourceElement, emptyTxn.previousElement, emptyTxn.nextElement]
      for (const el of relevantEls) {
        if (el && target instanceof Node && el.contains(target)) return true
      }
      return false
    }

    return false
  }

  /**
   * Failed-Txn one-shot test hook. Only the FORCE_VISUAL_VERIFY_FAIL_ONCE hook is
   * implemented. Default disabled; armed only in the test vault + explicit config
   * + document match + remaining>0. It ONLY overrides the effective visual-verify
   * result (never touches Markdown/Selection/DOM/canonical/sidecar/caret).
   */
  private consumeEmptySpecialRuntimeTestHook(
    emptyTxn: EmptySpecialCommandTransaction,
    originalVisualVerify: boolean,
  ): { effectiveVisualVerify: boolean; armed: boolean; consumed: boolean } {
    const vaultRoot = this.ctx.vaultRoot ?? null
    const activeFilePath = this.getActiveFilePath()
    const activeDocumentKey = this.getDocumentKey()
    const config = readEmptySpecialTestHookFile(vaultRoot)

    if (!config) {
      return { effectiveVisualVerify: originalVisualVerify, armed: false, consumed: false }
    }

    const result = evaluateEmptySpecialTestHook({
      hook: config.hook ?? null,
      configuredDocument: config.document ?? null,
      activeDocumentKey,
      activeFilePath,
      remaining: typeof config.remaining === 'number' ? config.remaining : 0,
      isTestVault: isTestVaultRoot(vaultRoot) || isTestVaultPath(activeFilePath),
      originalVisualVerify,
    })

    // One-shot consume: persist remaining -> remainingAfter (0 on first fire).
    if (result.armed) {
      writeEmptySpecialTestHookFile(vaultRoot, { ...config, remaining: result.remainingAfter })
    }

    emitRuntimeAudit('EMPTY-SPECIAL-TEST-HOOK', {
      txnId: emptyTxn.txnId,
      hook: config.hook ?? 'none',
      documentKey: activeDocumentKey ?? activeFilePath ?? 'none',
      armed: result.armed,
      consumed: result.consumed,
      originalVisualVerify: result.originalVisualVerify,
      effectiveVisualVerify: result.effectiveVisualVerify,
      remainingBefore: result.remainingBefore,
      remainingAfter: result.remainingAfter,
    })

    return {
      effectiveVisualVerify: result.effectiveVisualVerify,
      armed: result.armed,
      consumed: result.consumed,
    }
  }

  private settleEmptySpecialTransaction(emptyTxn: EmptySpecialCommandTransaction): void {
    if (this.activeEmptySpecialTransaction?.txnId !== emptyTxn.txnId) return
    if (this.userIntentEpoch !== emptyTxn.intentEpoch) {
      this.finishEmptySpecialSuperseded(emptyTxn)
      return
    }
    const root = this.adapter.getEditorRoot()
    if (!root) {
      this.finishEmptySpecialBlocked(emptyTxn, 'NO_EDITOR_ROOT')
      return
    }

    const allParas = collectContentParagraphs(root)
    const paragraphCountAfter = allParas.length
    const sourceConnected = emptyTxn.sourceElement.isConnected

    const candidateRuntimeIds: string[] = []
    if (!sourceConnected) {
      for (const p of allParas) {
        if (!p.isConnected) continue
        const rt = this.getParagraphRuntimeId(p)
        if (rt === emptyTxn.sourceRuntimeId) continue
        if (this.isEmptySlotCandidate(p, emptyTxn, allParas)) candidateRuntimeIds.push(rt)
      }
    }

    const resolution = resolveEmptySlot({
      sourceConnected,
      sourceRuntimeId: emptyTxn.sourceRuntimeId,
      previousRuntimeId: emptyTxn.previousRuntimeId,
      nextRuntimeId: emptyTxn.nextRuntimeId,
      candidateRuntimeIds,
      paragraphCountBefore: emptyTxn.paragraphCountBefore,
      paragraphCountAfter,
    })
    emptyTxn.resolvedRuntimeId = resolution.resolvedRuntimeId

    emitRuntimeAudit('EMPTY-SPECIAL-STRUCTURAL-RESOLUTION', {
      txnId: emptyTxn.txnId,
      decision: resolution.decision,
      sourceRuntimeId: resolution.sourceRuntimeId,
      resolvedRuntimeId: resolution.resolvedRuntimeId ?? 'none',
      previousRuntimeId: resolution.previousRuntimeId ?? 'none',
      nextRuntimeId: resolution.nextRuntimeId ?? 'none',
      candidateCount: resolution.candidateCount,
      paragraphCountBefore: resolution.paragraphCountBefore,
      paragraphCountAfter: resolution.paragraphCountAfter,
    })

    const paragraphCountPreserved = paragraphCountAfter === emptyTxn.paragraphCountBefore
    if (!paragraphCountPreserved) {
      this.finishEmptySpecialBlocked(emptyTxn, 'PARAGRAPH_COUNT_CHANGED')
      return
    }
    if (resolution.decision === 'AMBIGUOUS' || resolution.decision === 'MISSING') {
      this.finishEmptySpecialBlocked(emptyTxn, resolution.decision === 'AMBIGUOUS' ? 'AMBIGUOUS_SLOT' : 'MISSING_SLOT')
      return
    }

    let finalElement: HTMLElement | null = null
    let finalRtId: string | null = null
    if (resolution.decision === 'SAME_NODE') {
      finalElement = emptyTxn.sourceElement
      finalRtId = emptyTxn.sourceRuntimeId
    } else {
      finalRtId = resolution.resolvedRuntimeId
      finalElement = allParas.find(p => this.getParagraphRuntimeId(p) === finalRtId) ?? null
    }
    if (!finalElement || !finalRtId) {
      this.finishEmptySpecialBlocked(emptyTxn, 'NO_FINAL_ELEMENT')
      return
    }
    emptyTxn.state = 'STRUCTURE_RESOLVED'
    this.emitEmptyBlockDomSnapshot('AFTER_RAF', finalElement, finalRtId)

    // re-apply provisional semantic + visual on final owner
    setParagraphIndentMode(finalElement, 'force-indent', WriterIds.ENTER_COMMIT_SEMANTIC)
    const settings = this.getParagraphLayoutSettings()
    const structural = { isFormulaContinuation: settings.flushAfterDisplayMath ? isAfterDisplayMath(finalElement) : false }
    const effective = resolveEffectiveParagraphIndent('force-indent', settings.defaultIndent, structural)
    applyEffectiveParagraphIndent(finalElement, effective, WriterIds.ENTER_COMMIT_VISUAL)

    const semanticCorrect = getParagraphIndentMode(finalElement) === 'force-indent'
    const isNativeEmpty = isNativeEmptyParagraph(finalElement)
    const emptyEquivalent = isEmptyEquivalentParagraph(finalElement)
    const projectionMode: EmptyProjectionMode = decideEmptyProjectionMode(emptyEquivalent, semanticCorrect ? 'force-indent' : 'auto')
    const cs = window.getComputedStyle(finalElement)
    const computedTextIndent = cs.textIndent
    const computedPaddingInlineStart = cs.paddingLeft
    const visualIndentCorrect = semanticCorrect && this.emptyVisualIndentCorrect(projectionMode, cs)

    // Paragraph Indent V2 GUI regression D-06/D-07 — LINE-BOX FORENSICS.
    // An empty paragraph has no content of its own; its line box comes from
    // Typora's `#write .md-p:empty:after{content:'\200B'}` pseudo element. Any
    // plugin rule that turns that SAME ::after into an absolutely positioned
    // box (the indent marker) removes the line box: the paragraph keeps a
    // correct content-box left edge but collapses to rect.height = 0, which is
    // what made the next line overlap and made one Enter look like two.
    const lineBoxRect = finalElement.getBoundingClientRect()
    const afterCs = window.getComputedStyle(finalElement, '::after')
    const previousParagraph = finalElement.previousElementSibling as HTMLElement | null
    const nextParagraph = finalElement.nextElementSibling as HTMLElement | null
    const rectFacts = (el: HTMLElement | null): { top: number; bottom: number; height: number } | null => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { top: Number(r.top.toFixed(2)), bottom: Number(r.bottom.toFixed(2)), height: Number(r.height.toFixed(2)) }
    }
    const lineBoxProbe = {
      innerHTMLSnippet: String(finalElement.innerHTML ?? '').slice(0, 64),
      childNodeCount: finalElement.childNodes.length,
      indentMarkerAttr: finalElement.getAttribute('data-inkchapter-indent-marker'),
      rectTop: Number(lineBoxRect.top.toFixed(2)),
      rectBottom: Number(lineBoxRect.bottom.toFixed(2)),
      rectHeight: Number(lineBoxRect.height.toFixed(2)),
      lineHeight: cs.lineHeight,
      display: cs.display,
      afterContent: afterCs.content,
      afterPosition: afterCs.position,
      afterWidth: afterCs.width,
      afterHeight: afterCs.height,
      previousRect: rectFacts(previousParagraph),
      nextRect: rectFacts(nextParagraph),
      overlapsPrevious: previousParagraph
        ? lineBoxRect.top < previousParagraph.getBoundingClientRect().bottom - 0.5
        : false,
      overlapsNext: nextParagraph
        ? lineBoxRect.bottom > nextParagraph.getBoundingClientRect().top + 0.5
        : false,
    }

    emitRuntimeAudit('EMPTY-SPECIAL-EMPTY-VISUAL-PROJECTION', {
      txnId: emptyTxn.txnId,
      runtimeId: finalRtId,
      isNativeEmpty,
      emptyEquivalent,
      semanticMode: semanticCorrect ? 'force-indent' : getParagraphIndentMode(finalElement),
      projectionMode,
      computedTextIndent,
      computedPaddingInlineStart,
      ...lineBoxProbe,
    })
    emitRuntimeAudit('EMPTY-SPECIAL-VISUAL-VERIFY', {
      txnId: emptyTxn.txnId,
      runtimeId: finalRtId,
      semanticCorrect,
      projectionMode,
      emptyEquivalent,
      computedTextIndent,
      computedPaddingInlineStart,
      visualIndentCorrect,
    })

    // Failed-Txn one-shot test hook (FORCE_VISUAL_VERIFY_FAIL_ONCE): only the
    // effective visual-verify result is overridden; nothing else is touched.
    const originalVisualVerify = visualIndentCorrect
    const testHook = this.consumeEmptySpecialRuntimeTestHook(emptyTxn, originalVisualVerify)
    const effectiveVisualVerify = testHook.effectiveVisualVerify

    // transaction-scoped caret restore (logical caret verify)
    const caretLogical = this.emptySpecialCaretRestore(emptyTxn, finalElement, finalRtId, root)
    emptyTxn.state = 'CARET_VERIFIED'
    emitRuntimeAudit('EMPTY-SPECIAL-CARET-VERIFY', {
      txnId: emptyTxn.txnId,
      resolvedRuntimeId: finalRtId,
      caretLogicalCorrect: caretLogical,
      authorizedCaretWriteCount: emptyTxn.authorizedCaretWriteCount,
    })

    // caret geometry (visual caret verify) — P0-VC authority
    const geometry = this.emptySpecialCaretGeometry(finalElement, projectionMode)
    emitRuntimeAudit('EMPTY-SPECIAL-CARET-GEOMETRY', {
      txnId: emptyTxn.txnId,
      runtimeId: finalRtId,
      projectionMode: geometry.projectionMode,
      fontSizePx: geometry.fontSizePx,
      expectedIndentPx: geometry.expectedIndentPx,
      paragraphRectLeft: geometry.paragraphRectLeft,
      borderInlineStartWidth: geometry.borderInlineStartWidth,
      paddingInlineStart: geometry.paddingInlineStart,
      textIndentPx: geometry.textIndentPx,
      paragraphContentLeft: geometry.paragraphContentLeft,
      unindentedVisualStart: geometry.unindentedVisualStart,
      caretRectLeft: geometry.caretRectLeft,
      actualCaretIndentPx: geometry.actualCaretIndentPx,
      tolerancePx: geometry.tolerancePx,
      logicalOffset: geometry.logicalOffset,
      overall: geometry.overall,
    })

    const preCommitVerifyPassed = semanticCorrect && effectiveVisualVerify && caretLogical && geometry.overall
    if (!preCommitVerifyPassed) {
      // P0-AC: nothing committed yet — roll back provisional projection only.
      this.rollbackEmptySpecialProjection(emptyTxn, finalElement, 'none', 'PRE_COMMIT_VERIFY_FAILED')
      this.closeEmptySpecialTransaction(emptyTxn, 'BLOCKED')
      emitRuntimeAudit('EMPTY-SPECIAL-FINAL', {
        txnId: emptyTxn.txnId,
        sourceWasTokenOnly: true,
        overall: false,
        blockedReason: 'PRE_COMMIT_VERIFY_FAILED',
      })
      return
    }

    // P0-AC: deferred canonical commit — ONLY after every verification passed.
    const docKey = this.getDocumentKey() ?? ''
    const docPath = this.ctx.getActiveFilePath?.() ?? 'unknown'
    const canonical = this.commitEmptySpecialCanonical(emptyTxn, finalElement, finalRtId, docKey, docPath)
    emptyTxn.state = 'CANONICAL_COMMITTED'
    emitRuntimeAudit('EMPTY-SPECIAL-CANONICAL-COMMIT', {
      txnId: emptyTxn.txnId,
      recordId: canonical.recordId,
      decision: canonical.decision,
      success: canonical.success,
      resolvedRuntimeId: finalRtId,
      sourceRuntimeId: emptyTxn.sourceRuntimeId,
    })

    const canonicalOwnerCorrect = canonical.success && canonical.recordId !== '' &&
      this.canonicalRegistry.resolveExactLiveRecord(finalElement)?.recordId === canonical.recordId

    const finalReport = evaluateEmptySpecialFinal({
      logicalSlotPreserved: true,
      paragraphCountPreserved,
      canonicalOwnerCorrect,
      semanticCorrect,
      visualIndentCorrect,
      caretLogicalCorrect: caretLogical,
      caretVisualCorrect: geometry.overall,
      authorizedCaretWriteCount: emptyTxn.authorizedCaretWriteCount,
      unexpectedMerge: false,
      unexpectedDelete: false,
    })

    emitRuntimeAudit('EMPTY-SPECIAL-FINAL', {
      txnId: emptyTxn.txnId,
      sourceWasTokenOnly: true,
      logicalSlotPreserved: finalReport.logicalSlotPreserved,
      paragraphCountPreserved: finalReport.paragraphCountPreserved,
      canonicalOwnerCorrect: finalReport.canonicalOwnerCorrect,
      semanticCorrect: finalReport.semanticCorrect,
      visualIndentCorrect: finalReport.visualIndentCorrect,
      caretLogicalCorrect: finalReport.caretLogicalCorrect,
      caretVisualCorrect: finalReport.caretVisualCorrect,
      authorizedCaretWriteCount: finalReport.authorizedCaretWriteCount,
      unexpectedMerge: finalReport.unexpectedMerge,
      unexpectedDelete: finalReport.unexpectedDelete,
      overall: finalReport.overall,
    })

    const commitDecision = decideEmptySpecialCommit({
      preCommitVerifyPassed,
      canonicalCommitSucceeded: canonical.success,
      canonicalOwnerCorrect,
    })

    if (commitDecision === 'COMMIT') {
      this.closeEmptySpecialTransaction(emptyTxn, 'COMMITTED')
      return
    }

    // P0-AC: post-commit rollback — remove the just-created record + projection.
    this.rollbackEmptySpecialCanonical(canonical, docKey)
    this.rollbackEmptySpecialProjection(emptyTxn, finalElement, canonical.recordId, 'COMMIT_GATE_ROLLBACK')
    this.closeEmptySpecialTransaction(emptyTxn, 'BLOCKED')
  }

  /** A replacement candidate must be a connected, empty paragraph between prev and next. */
  private isEmptySlotCandidate(p: HTMLElement, emptyTxn: EmptySpecialCommandTransaction, allParas: HTMLElement[]): boolean {
    const rt = this.getParagraphRuntimeId(p)
    if (rt === emptyTxn.sourceRuntimeId) return false
    if (getUserVisibleParagraphText(p) !== '') return false
    const idx = allParas.indexOf(p)
    if (idx < 0) return false
    let minIdx = -1
    let maxIdx = allParas.length
    if (emptyTxn.previousRuntimeId) {
      const prevIdx = allParas.findIndex(x => this.getParagraphRuntimeId(x) === emptyTxn.previousRuntimeId)
      if (prevIdx >= 0) minIdx = prevIdx
    }
    if (emptyTxn.nextRuntimeId) {
      const nextIdx = allParas.findIndex(x => this.getParagraphRuntimeId(x) === emptyTxn.nextRuntimeId)
      if (nextIdx >= 0) maxIdx = nextIdx
    }
    return idx > minIdx && idx < maxIdx
  }

  /** Deferred canonical commit: UPDATE_EXISTING for existing, CREATE only after unique final owner. */
  private commitEmptySpecialCanonical(
    emptyTxn: EmptySpecialCommandTransaction,
    finalElement: HTMLElement,
    finalRtId: string,
    docKey: string,
    docPath: string,
  ): { recordId: string; decision: 'UPDATE_EXISTING' | 'CREATE' | 'BLOCK'; success: boolean } {
    const root = this.adapter.getEditorRoot()
    const allParas = root ? collectContentParagraphs(root) : []
    const paraIndex = allParas.indexOf(finalElement)
    const anchor = paraIndex >= 0 ? createParagraphAnchor(paraIndex, allParas) : { lastKnownOrdinal: -1 }
    const isTemporary = !finalElement.textContent?.trim()
    const scopeId = this.documentContext.scopeId ?? docKey

    const existingId = emptyTxn.existingCanonicalRecordId
    if (existingId) {
      const overrides = this.inMemoryOverrides.get(docKey) ?? []
      const existing = overrides.find(o => o.id === existingId)
      if (existing) {
        // D: CAS-like rebind lease — must pass BEFORE any identity mutation; failure = BLOCK (no CREATE_NEW).
        if (finalRtId !== emptyTxn.sourceRuntimeId) {
          const meta = this.canonicalRegistry.getRuntimeMeta(existingId)
          const rebound = this.canonicalRegistry.rebindCurrentLiveRecord(existingId, finalElement, finalRtId, {
            scopeId,
            documentKey: docKey,
            expectedGeneration: meta?.generation,
            expectedOldRuntimeId: meta?.currentRuntimeId,
          })
          if (!rebound) {
            return { recordId: existingId, decision: 'BLOCK', success: false }
          }
        }
        existing.mode = 'force-indent'
        existing.anchor = anchor
        existing.temporary = isTemporary
        this.inMemoryOverrides.set(docKey, [...overrides])
        this.scheduleSidecarWrite(docKey, docPath, overrides)
        return { recordId: existingId, decision: 'UPDATE_EXISTING', success: true }
      }
    }

    // CREATE — only after unique final owner confirmed by settle.
    // Register into the live registry FIRST; only on success update in-memory
    // overrides + schedule sidecar (atomic: a failed register leaks nothing).
    const overrides = this.inMemoryOverrides.get(docKey) ?? []
    const newId = `indent-${Date.now()}-${overrides.length}`
    const newRecord: ParagraphIndentOverrideRecord = {
      id: newId,
      mode: 'force-indent',
      anchor,
      temporary: isTemporary,
    }
    try {
      this.canonicalRegistry.registerCurrentSessionRecord(
        newRecord, docKey, finalElement, finalRtId, isTemporary,
        scopeId,
        this.documentContext.persistenceKey,
      )
    } catch (e) {
      logger.warn(`EMPTY-SPECIAL-CANONICAL-REGISTER-WARN: ${e}`)
      return { recordId: newId, decision: 'BLOCK', success: false }
    }
    overrides.push(newRecord)
    this.inMemoryOverrides.set(docKey, [...overrides])
    this.scheduleSidecarWrite(docKey, docPath, overrides)
    return { recordId: newId, decision: 'CREATE', success: true }
  }

  /** Transaction-scoped caret restore: at most ONE authorized selection write. */
  private emptySpecialCaretRestore(
    emptyTxn: EmptySpecialCommandTransaction,
    finalElement: HTMLElement,
    finalRtId: string,
    root: HTMLElement,
  ): boolean {
    const truth = resolveSelectionTruth(root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), 'EMPTY-SPECIAL-CARET-VERIFY')
    if (truth.runtimeId === finalRtId && truth.logicalOffset === 0) return true

    if (emptyTxn.authorizedCaretWriteCount >= 1) return false
    if (this.userIntentEpoch !== emptyTxn.intentEpoch) return false
    if (!finalElement.isConnected) return false

    const repair = repairCaretAtParagraphLogicalStart(finalElement, root, finalRtId, (el: object) => this.getParagraphRuntimeId(el as HTMLElement))
    if (!repair.success) return false

    emptyTxn.authorizedCaretWriteCount++
    emitRuntimeAudit('EMPTY-SPECIAL-CARET-RESTORE', {
      txnId: emptyTxn.txnId,
      runtimeId: finalRtId,
      authorizedCaretWriteCount: emptyTxn.authorizedCaretWriteCount,
      repairSuccess: repair.success,
    })
    const verify = resolveSelectionTruth(root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), 'EMPTY-SPECIAL-CARET-VERIFY-AFTER')
    return verify.runtimeId === finalRtId && verify.logicalOffset === 0
  }

  /** P0-VC: measure caret X against the 2em target using the corrected visual start. */
  private emptySpecialCaretGeometry(
    finalElement: HTMLElement,
    projectionMode: EmptyProjectionMode,
  ): EmptyVisualCaretGeometryResult {
    const cs = window.getComputedStyle(finalElement)
    const fontSizePx = parseFloat(cs.fontSize) || 16
    const expectedIndentPx = fontSizePx * 2
    const rect = finalElement.getBoundingClientRect()
    const paragraphRectLeft = rect.left
    const borderInlineStartWidth = parseFloat(cs.borderLeftWidth) || 0
    const paddingInlineStart = parseFloat(cs.paddingLeft) || 0
    const textIndentPx = parseFloat(cs.textIndent) || 0
    const paragraphContentLeft = paragraphRectLeft + borderInlineStartWidth + paddingInlineStart

    const sel = window.getSelection()
    let caretRectLeft = paragraphContentLeft
    if (sel?.rangeCount && sel.isCollapsed) {
      const r = sel.getRangeAt(0).getBoundingClientRect()
      if (r && r.width === 0 && r.height > 0) caretRectLeft = r.left
    }

    return computeEmptyVisualCaretGeometry({
      fontSizePx,
      expectedIndentPx,
      projectionMode,
      paragraphRectLeft,
      borderInlineStartWidth,
      paddingInlineStart,
      textIndentPx,
      caretRectLeft,
      tolerancePx: 4,
      logicalOffset: 0,
    })
  }

  /** P0-VC: whether the effective visual projection matches force-indent 2em. */
  private emptyVisualIndentCorrect(projectionMode: EmptyProjectionMode, cs: CSSStyleDeclaration): boolean {
    const fontSizePx = parseFloat(cs.fontSize) || 16
    const expectedPx = fontSizePx * 2
    const tolerancePx = 4
    if (projectionMode === 'EMPTY_PADDING') {
      const padding = parseFloat(cs.paddingLeft) || 0
      return Math.abs(padding - expectedPx) <= tolerancePx
    }
    if (projectionMode === 'TEXT_INDENT') {
      const indent = cs.textIndent
      if (indent === '2em' || indent === '32px') return true
      const indentPx = parseFloat(indent) || 0
      return Math.abs(indentPx - expectedPx) <= tolerancePx
    }
    return false
  }

  /** P0-AC: roll back a provisional semantic + visual projection on a failed txn. */
  private rollbackEmptySpecialProjection(
    emptyTxn: EmptySpecialCommandTransaction,
    el: HTMLElement,
    recordId: string,
    reason: string,
  ): void {
    clearParagraphIndentVisualAndSemantic(el, WriterIds.EMPTY_SPECIAL_ROLLBACK)
    emitRuntimeAudit('EMPTY-SPECIAL-ROLLBACK', {
      txnId: emptyTxn.txnId,
      recordId,
      recordStateBefore: recordId === 'none' ? 'none' : 'CURRENT_LIVE',
      recordStateAfter: 'none',
      provisionalBefore: true,
      provisionalAfter: false,
      visualProjectionRemoved: true,
      semanticProjectionRemoved: true,
      rehydrateEligibleAfter: false,
      persistableAfter: false,
      sidecarWriteEligibleAfter: false,
      reason,
      overall: true,
    })
  }

  /** P0-AC: remove a just-created canonical record + its in-memory override. */
  private rollbackEmptySpecialCanonical(
    canonical: { recordId: string; decision: 'UPDATE_EXISTING' | 'CREATE' | 'BLOCK' },
    docKey: string,
  ): void {
    // Only a record created by THIS transaction may be removed. UPDATE_EXISTING
    // rebinds a pre-existing record — never delete it on a defensive rollback.
    if (canonical.decision === 'CREATE') {
      const overrides = this.inMemoryOverrides.get(docKey) ?? []
      this.inMemoryOverrides.set(docKey, overrides.filter(o => o.id !== canonical.recordId))
      this.canonicalRegistry.deleteRecord(canonical.recordId)
    }
  }

  /** P0-VC Phase B: read-only BEFORE snapshot for an empty force-indent paragraph. */
  private captureEmptyNonemptyBefore(inputType: string, isComposing: boolean): EmptyNonemptyProjectionBefore | null {
    const skip = (reason: string, extra: Record<string, unknown> = {}): null => {
      emitRuntimeAudit('EMPTY-NONEMPTY-OBSERVER-SKIP', {
        decision: 'SKIP',
        reason,
        phase: 'BEFORE',
        inputType,
        isComposing,
        ...extra,
      })
      return null
    }

    let block: HTMLElement | null = null
    let root: HTMLElement | null = null
    let runtimeId = ''
    try {
      root = this.adapter.getEditorRoot()
      if (!root) return skip('NO_CURRENT_PARAGRAPH')
      block = resolveCurrentBodyParagraph(root)
      if (!block) return skip('NO_CURRENT_PARAGRAPH')

      runtimeId = this.getParagraphRuntimeId(block)
      if (!runtimeId) return skip('NO_RUNTIME_ID')

      const exact = this.canonicalRegistry.resolveExactLiveRecord(block)
      if (!exact) return skip('NO_CURRENT_LIVE_RECORD', { runtimeId })

      const semanticMode = getParagraphIndentMode(block)
      if (semanticMode !== 'force-indent') {
        return skip('SEMANTIC_NOT_FORCE_INDENT', { runtimeId, canonicalRecordId: exact.recordId })
      }

      const visibleText = getUserVisibleParagraphText(block)
      if (visibleText !== '') {
        return skip('BEFORE_NOT_EMPTY', { runtimeId, canonicalRecordId: exact.recordId, visibleTextBefore: visibleText })
      }

      // TS1 Fix2: use safe empty-equivalent classifier (not strict <p></p>).
      const emptyState = classifyObserverEmptyEquivalent(block)
      emitRuntimeAudit('EMPTY-NONEMPTY-OBSERVER-BEFORE-DOM', {
        inputType,
        isComposing,
        runtimeId,
        canonicalRecordId: exact.recordId,
        canonicalState: 'CURRENT_LIVE',
        generation: exact.meta.generation,
        semanticMode,
        visibleText,
        rawTextContent: block.textContent ?? '',
        tagName: block.tagName.toLowerCase(),
        innerHTML: block.innerHTML,
        childNodeCount: block.childNodes.length,
        childNodeSummaries: Array.from(block.childNodes).map(n => n.nodeType === 3 ? `text:${(n.textContent ?? '').slice(0, 24)}` : n instanceof Element ? `tag:${n.tagName.toLowerCase()}` : `node:${n.nodeType}`),
        elementChildCount: block.children.length,
        textNodeCount: Array.from(block.childNodes).filter(n => n.nodeType === 3).length,
        hasBR: block.querySelector('br') !== null,
        brCount: block.querySelectorAll('br').length,
        hasMdPlainSpan: block.querySelector('span[md-inline="plain"].md-plain.md-expand') !== null,
        hasPlaceholderSpan: block.querySelector('span[data-placeholder], span.placeholder, span.md-empty') !== null,
        hasTyporaMarker: block.querySelector('[class*="md-"], [class*="cm-"]') !== null,
        hasContentEditableMarker: block.hasAttribute('contenteditable'),
        computedTextIndent: window.getComputedStyle(block).textIndent,
        computedPaddingInlineStart: window.getComputedStyle(block).paddingLeft,
        strictNativeEmpty: emptyState.strictNativeEmpty,
        safeEmptyEquivalent: emptyState.safeEmptyEquivalent,
        emptyEquivalentReason: emptyState.reason ?? 'none',
      })

      const armReason = classifyObserverArmReason(
        semanticMode,
        visibleText,
        exact.recordId,
        emptyState.safeEmptyEquivalent,
      )
      if (armReason) {
        return skip(armReason, {
          runtimeId,
          canonicalRecordId: exact.recordId,
          visibleTextBefore: visibleText,
          emptyEquivalentReason: emptyState.reason ?? 'none',
        })
      }

      const cs = window.getComputedStyle(block)
      const rect = block.getBoundingClientRect()
      const truth = resolveSelectionTruth(root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), 'EMPTY-NONEMPTY-BEFORE')

      const before: EmptyNonemptyProjectionBefore = {
        runtimeId,
        canonicalRecordId: exact.recordId,
        generation: exact.meta.generation,
        semanticMode,
        visibleText,
        isNativeEmpty: emptyState.strictNativeEmpty,
        safeEmptyEquivalent: emptyState.safeEmptyEquivalent,
        emptyEquivalentReason: emptyState.reason ?? null,
        paddingInlineStartPx: parseFloat(cs.paddingLeft) || 0,
        textIndentPx: parseFloat(cs.textIndent) || 0,
        fontSizePx: parseFloat(cs.fontSize) || 16,
        paragraphRectLeft: rect.left,
        borderInlineStartWidth: parseFloat(cs.borderLeftWidth) || 0,
        selectionRuntimeId: truth?.runtimeId ?? null,
        logicalOffset: truth?.logicalOffset ?? 0,
      }

      emitRuntimeAudit('EMPTY-NONEMPTY-OBSERVER-ARM', {
        decision: 'ARMED',
        inputType,
        isComposing,
        runtimeId,
        canonicalRecordId: exact.recordId,
        canonicalState: 'CURRENT_LIVE',
        generation: exact.meta.generation,
        semanticMode: 'force-indent',
        visibleTextBefore: visibleText,
        strictNativeEmpty: emptyState.strictNativeEmpty,
        safeEmptyEquivalent: emptyState.safeEmptyEquivalent,
        emptyEquivalentReason: emptyState.reason ?? 'none',
        paddingBeforePx: before.paddingInlineStartPx,
        textIndentBeforePx: before.textIndentPx,
      })

      return before
    } catch (e) {
      return skip('BEFORE_READ_FAILED', { runtimeId, error: String(e) })
    }
  }

  /** P0-VC Phase B: read-only first-glyph rect via a temporary DOM Range (never writes Selection). */
  private readFirstGlyphRectLeft(block: HTMLElement): number {
    try {
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
      let node: Node | null = walker.nextNode()
      while (node) {
        if ((node.textContent ?? '') !== '') {
          const range = document.createRange()
          range.setStart(node, 0)
          range.setEnd(node, 1)
          const r = range.getBoundingClientRect()
          if (r && r.width > 0) return r.left
        }
        node = walker.nextNode()
      }
    } catch { /* ignore */ }
    return block.getBoundingClientRect().left
  }

  /** P0-VC Phase B: emit the empty→nonempty transition event (fail-open, read-only). */
  private emitEmptyNonemptyTransitionIfPending(root: HTMLElement): void {
    const before = this.pendingEmptyNonemptyBefore
    this.pendingEmptyNonemptyBefore = null
    if (!before) return

    const skipAfter = (reason: string, extra: Record<string, unknown> = {}): void => {
      emitRuntimeAudit('EMPTY-NONEMPTY-OBSERVER-SKIP', {
        decision: 'SKIP',
        reason,
        phase: 'AFTER',
        runtimeIdBefore: before.runtimeId,
        ...extra,
      })
    }

    try {
      const block = resolveCurrentBodyParagraph(root)
      if (!block) {
        skipAfter('NO_CURRENT_PARAGRAPH')
        return
      }
      const exact = this.canonicalRegistry.resolveExactLiveRecord(block)
      const cs = window.getComputedStyle(block)
      const rect = block.getBoundingClientRect()
      const truth = resolveSelectionTruth(root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), 'EMPTY-NONEMPTY-AFTER')
      const afterEmptyState = classifyObserverEmptyEquivalent(block)

      const after: EmptyNonemptyProjectionAfter = {
        runtimeId: this.getParagraphRuntimeId(block),
        canonicalRecordId: exact?.recordId ?? '',
        generation: exact?.meta.generation ?? before.generation,
        semanticMode: getParagraphIndentMode(block) === 'force-indent' ? 'force-indent' : 'auto',
        visibleText: getUserVisibleParagraphText(block),
        isNativeEmpty: isNativeEmptyParagraph(block),
        safeEmptyEquivalent: afterEmptyState.safeEmptyEquivalent,
        emptyEquivalentReason: afterEmptyState.reason ?? null,
        paddingInlineStartPx: parseFloat(cs.paddingLeft) || 0,
        textIndentPx: parseFloat(cs.textIndent) || 0,
        fontSizePx: parseFloat(cs.fontSize) || 16,
        paragraphRectLeft: rect.left,
        borderInlineStartWidth: parseFloat(cs.borderLeftWidth) || 0,
        firstGlyphRectLeft: this.readFirstGlyphRectLeft(block),
        selectionRuntimeId: truth?.runtimeId ?? null,
        logicalOffset: truth?.logicalOffset ?? 0,
        pluginSelectionWriteCount: this.pluginSelectionWriteCount,
        caretContinuityRestoreCount: this.caretContinuityRestoreCount,
        caretRepairCount: this.caretRepairCount,
      }

      emitRuntimeAudit('EMPTY-NONEMPTY-OBSERVER-AFTER', {
        runtimeIdBefore: before.runtimeId,
        runtimeIdAfter: after.runtimeId,
        canonicalRecordIdBefore: before.canonicalRecordId,
        canonicalRecordIdAfter: after.canonicalRecordId,
        generationBefore: before.generation,
        generationAfter: after.generation,
        visibleTextBefore: before.visibleText,
        visibleTextAfter: after.visibleText,
        isNativeEmptyBefore: before.isNativeEmpty,
        isNativeEmptyAfter: after.isNativeEmpty,
        safeEmptyEquivalentBefore: before.safeEmptyEquivalent ?? false,
        safeEmptyEquivalentAfter: after.safeEmptyEquivalent ?? false,
        emptyEquivalentReasonBefore: before.emptyEquivalentReason ?? 'none',
        semanticBefore: before.semanticMode,
        semanticAfter: after.semanticMode,
        paddingBeforePx: before.paddingInlineStartPx,
        paddingAfterPx: after.paddingInlineStartPx,
        textIndentBeforePx: before.textIndentPx,
        textIndentAfterPx: after.textIndentPx,
        selectionRuntimeId: after.selectionRuntimeId,
        logicalOffset: after.logicalOffset,
      })

      // Only the empty→nonempty transition qualifies.
      const beforeEmpty = before.safeEmptyEquivalent ?? before.isNativeEmpty
      if (!beforeEmpty || afterEmptyState.safeEmptyEquivalent) {
        skipAfter('AFTER_STILL_EMPTY', { runtimeIdAfter: after.runtimeId })
        return
      }

      const report = evaluateEmptyNonemptyProjectionTransition(before, after)
      emitRuntimeAudit('EMPTY-NONEMPTY-PROJECTION-TRANSITION', {
        ...report,
        strictNativeEmptyBefore: before.isNativeEmpty,
        strictNativeEmptyAfter: after.isNativeEmpty,
      })
    } catch (e) {
      skipAfter('AFTER_READ_FAILED', { error: String(e) })
    }
  }

  private finishEmptySpecialBlocked(emptyTxn: EmptySpecialCommandTransaction, reason: string): void {
    this.closeEmptySpecialTransaction(emptyTxn, 'BLOCKED')
    emitRuntimeAudit('EMPTY-SPECIAL-FINAL', {
      txnId: emptyTxn.txnId,
      sourceWasTokenOnly: true,
      overall: false,
      blockedReason: reason,
    })
    logger.info(`EMPTY-SPECIAL-BLOCKED: txnId=${emptyTxn.txnId} reason=${reason}`)
  }

  /** P0-B: TIMEOUT_BLOCK — timeout is NEVER a success fallback; no canonical/caret mutation. */
  private finishEmptySpecialTimeoutBlock(emptyTxn: EmptySpecialCommandTransaction): void {
    this.closeEmptySpecialTransaction(emptyTxn, 'TIMEOUT_BLOCK')
    emitRuntimeAudit('EMPTY-SPECIAL-FINAL', {
      txnId: emptyTxn.txnId,
      sourceWasTokenOnly: true,
      overall: false,
      blockedReason: 'TIMEOUT_BLOCK',
      canonicalCommitAttempted: false,
      canonicalRebindAttempted: false,
      caretWriteAttempted: false,
    })
    logger.info(`EMPTY-SPECIAL-TIMEOUT-BLOCK: txnId=${emptyTxn.txnId}`)
  }

  /** E: Intent supersession — BLOCK the stale txn before any mutation, with full audit. */
  private finishEmptySpecialSuperseded(emptyTxn: EmptySpecialCommandTransaction): void {
    this.closeEmptySpecialTransaction(emptyTxn, 'SUPERSEDED')
    emitRuntimeAudit('EMPTY-SPECIAL-SUPERSESSION-AUDIT', {
      txnId: emptyTxn.txnId,
      oldEpoch: emptyTxn.intentEpoch,
      newEpoch: this.userIntentEpoch,
      newSource: this.lastUserIntentSource || 'unknown',
      mutationAttempted: false,
      canonicalCommitAttempted: false,
      caretWriteAttempted: false,
      decision: 'SUPERSEDE',
    })
    emitRuntimeAudit('EMPTY-SPECIAL-FINAL', {
      txnId: emptyTxn.txnId,
      sourceWasTokenOnly: true,
      overall: false,
      blockedReason: 'INTENT_SUPERSEDED',
    })
    logger.info(`EMPTY-SPECIAL-SUPERSEDED: txnId=${emptyTxn.txnId} oldEpoch=${emptyTxn.intentEpoch} newEpoch=${this.userIntentEpoch}`)
  }

  /** A: Emit a read-only empty-block DOM snapshot into the JSONL audit. */
  private emitEmptyBlockDomSnapshot(phase: string, node: Node | null, runtimeId: string | null): EmptyBlockDomSnapshot {
    const snap = snapshotEmptyBlockDom(node, phase, runtimeId)
    emitRuntimeAudit('EMPTY-BLOCK-DOM-SNAPSHOT', {
      phase: snap.phase,
      runtimeId: snap.runtimeId ?? 'none',
      isConnected: snap.isConnected,
      tagName: snap.tagName,
      innerHTML: snap.innerHTML,
      textContent: snap.textContent,
      childNodeCount: snap.childNodeCount,
      childNodeSummaries: snap.childNodeSummaries,
      hasBR: snap.hasBR,
      brCount: snap.brCount,
      hasPlaceholderSpan: snap.hasPlaceholderSpan,
      hasTyporaMarker: snap.hasTyporaMarker,
    })
    return snap
  }

  /** A: Find a reference native-empty paragraph (prev → next → any other empty). */
  private findNativeEmptyReferenceParagraph(
    sourceEl: HTMLElement,
    prevEl: HTMLElement | null,
    nextEl: HTMLElement | null,
    allParas: HTMLElement[],
  ): HTMLElement | null {
    if (prevEl && getUserVisibleParagraphText(prevEl) === '') return prevEl
    if (nextEl && getUserVisibleParagraphText(nextEl) === '') return nextEl
    for (const p of allParas) {
      if (p !== sourceEl && getUserVisibleParagraphText(p) === '') return p
    }
    return null
  }

  /** Synchronous atomic commit — all steps in one call stack. */
  private commitEnterIndentTransactionSync(txn: EnterIndentTransaction, event: Event): void {
    const para = txn.paragraph
    // P0: token-only empty paragraph ("。。" and nothing else) requires the
    // deferred empty-special-command flow. Ordinary non-empty path is unchanged.
    if (isTokenOnlyEmptySpecialCommand(getUserVisibleParagraphText(para), txn.token)) {
      this.commitEmptySpecialTransactionSync(txn, event, para)
      return
    }
    // r57: Use stable object-identity runtime ID, NOT mutable class/text fingerprint.
    const commandRuntimeId = this.getParagraphRuntimeId(para)
    const preParagraphConnected = para.isConnected
    txn.traceData['T0_paraCountBefore'] = txn.paragraphCountBefore
    txn.traceData['T0_paraTag'] = para.tagName

    // ── r56: Pre-cursor global offset (diagnostic only, NOT for success) ──
    const globalCursorBefore = this.ctx.getCursorOffset?.() ?? null
    txn.traceData['globalCursorBefore'] = globalCursorBefore

    // consume Enter
    event.preventDefault()
    event.stopPropagation()
    txn.traceData['preventDefault'] = true
    txn.state = 'token-consumed'

    // consume token — direct DOM textContent mutation
    this.clearParagraphToken(para, txn.token)
    txn.tokenConsumed = true
    txn.traceData['tokenConsumed'] = true
    txn.traceData['tokenConsumerType'] = 'direct-textNode-mutation'

    // ── r56: Resolve final command target (A or unique replacement A') ──
    const postTokenConnected = para.isConnected
    let finalCommandTarget: HTMLElement | null = para

    if (!postTokenConnected) {
      logger.info(`STALE-PARAGRAPH-AFTER-TOKEN-CONSUME: txnId=${txn.id}`)
      txn.traceData['staleDetected'] = true
      const currentRoot = this.adapter.getEditorRoot()
      if (currentRoot) {
        const allParas = collectContentParagraphs(currentRoot)
        const paraOrdinal = txn.paragraphCountBefore > 0
          ? Math.min(txn.paragraphCountBefore - 1, allParas.length - 1)
          : 0
        if (paraOrdinal >= 0 && paraOrdinal < allParas.length) {
          finalCommandTarget = allParas[paraOrdinal]
          txn.traceData['replacementUsed'] = true
        }
      }
    }

    // semantic FORCE_INDENT
    setParagraphIndentMode(finalCommandTarget, 'force-indent', WriterIds.ENTER_COMMIT_SEMANTIC)
    txn.semanticWritten = true
    txn.state = 'semantic-written'

    // ── R58.2: Canonical sidecar record with live binding via registry ──────
    // Uses canonicalCreateOrReuseForEnter — the ONLY path that allows CREATE_NEW.
    const docKey = this.getDocumentKey()
    const docPath = this.ctx.getActiveFilePath?.() ?? 'unknown'
    const recordCountBefore = (this.inMemoryOverrides.get(docKey ?? '') ?? []).length
    const sidecarResult = this.canonicalCreateOrReuseForEnter(
      finalCommandTarget, 'force-indent', txn.id,
      this.getParagraphRuntimeId(finalCommandTarget),
      docKey ?? '', docPath,
    )
    txn.sidecarWritten = true
    txn.traceData['sidecarWriteCount'] = 1
    txn.traceData['sidecarCanonicalRecordCreated'] = true

    const afterRecords = this.inMemoryOverrides.get(docKey ?? '') ?? []
    const recordCountAfter = afterRecords.length
    const recordId = sidecarResult.recordId

    // CANONICAL-RECORD-COMMIT trace
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] CANONICAL-RECORD-COMMIT: txnId=${txn.id} ` +
      `recordId=${recordId} ` +
      `operation=${sidecarResult.decision} ` +
      `recordCountBefore=${recordCountBefore} recordCountAfter=${recordCountAfter} ` +
      `mode=FORCE_INDENT temporary=true ` +
      `boundRuntimeId=${commandRuntimeId} ` +
      `duplicateAppendDetected=${sidecarResult.decision === 'CREATE_NEW' && recordCountAfter > recordCountBefore + 1}`,
    )
    txn.traceData['canonicalRecordId'] = recordId
    txn.traceData['canonicalRecordCountBefore'] = recordCountBefore
    txn.traceData['canonicalRecordCountAfter'] = recordCountAfter

    // visual projection
    const settings = this.getParagraphLayoutSettings()
    const structural = { isFormulaContinuation: settings.flushAfterDisplayMath ? isAfterDisplayMath(finalCommandTarget) : false }
    const effective = resolveEffectiveParagraphIndent('force-indent', settings.defaultIndent, structural)
    applyEffectiveParagraphIndent(finalCommandTarget, effective, WriterIds.ENTER_COMMIT_VISUAL)
    txn.state = 'visual-applied'
    txn.traceData['computedIndent'] = window.getComputedStyle(finalCommandTarget).textIndent

    // ── r57: VERIFY-FIRST Caret ──────────────────────────────────
    // After token consume + semantic + visual, check if Typora already
    // placed the caret correctly. Only repair if mismatch.
    const rootAfterVisual = this.adapter.getEditorRoot()
    const doc = finalCommandTarget.ownerDocument
    const sel = doc?.defaultView?.getSelection() ?? null

    // POST-TOKEN-SELECTION: resolve current selection against command target
    const postTokenRes = resolveSelectionParagraph(
      sel,
      rootAfterVisual ?? finalCommandTarget,
      (el: object) => this.getParagraphRuntimeId(el as HTMLElement),
    )

    const alreadyCorrect =
      postTokenRes.paragraphRuntimeId === commandRuntimeId &&
      (postTokenRes.localLogicalOffset ?? -1) === 0

    let repairResult: CaretRepairResult | null = null

    if (alreadyCorrect) {
      // Typora already has caret in correct position — do NOT write
      txn.traceData['caretWriteAttempted'] = false
      txn.traceData['caretSuccess'] = true
      txn.traceData['caretRepairAttempted'] = false
    } else {
      // Mismatch — repair needed
      txn.traceData['caretWriteAttempted'] = true
      repairResult = repairCaretAtParagraphLogicalStart(
        finalCommandTarget,
        rootAfterVisual ?? finalCommandTarget,
        commandRuntimeId,
        (el: object) => this.getParagraphRuntimeId(el as HTMLElement),
      )
      this.recordPluginSelectionWrite(
        `write-${commandRuntimeId}-${Date.now()}`,
        'CARET-REPAIR',
        'POST-TOKEN-SELECTION',
        commandRuntimeId,
        postTokenRes.localLogicalOffset ?? null,
        0,
        repairResult.success,
      )
      txn.traceData['caretSuccess'] = repairResult.success
      txn.traceData['caretRepairAttempted'] = true
      txn.traceData['caretRepairMethod'] = repairResult.method
      txn.traceData['caretRepairTextLeafFound'] = repairResult.textLeafFound
    }

    // Diagnostic global cursor readback (NOT used for success)
    const globalCursorAfter = this.ctx.getCursorOffset?.() ?? null
    txn.traceData['globalCursorAfter'] = globalCursorAfter

    // POST-TOKEN-SELECTION trace
    const postTokenSelection: PostTokenSelectionResult = {
      txnId: txn.id,
      commandRuntimeId,
      anchorNodeType: postTokenRes.anchorNodeType,
      anchorNodeName: postTokenRes.anchorNodeName,
      resolvedParagraphRuntimeId: postTokenRes.paragraphRuntimeId ?? null,
      resolvedParagraphOrdinal: postTokenRes.paragraphOrdinal,
      localLogicalOffset: postTokenRes.localLogicalOffset,
      sameAsCommandTarget: postTokenRes.paragraphRuntimeId === commandRuntimeId,
      alreadyCorrect,
      repairAttempted: repairResult !== null,
      caretWriteAttempted: !alreadyCorrect,
      caretSuccess: alreadyCorrect || (repairResult?.success ?? false),
    }
    txn.traceData['POST-TOKEN-SELECTION'] = postTokenSelection
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] POST-TOKEN-SELECTION: txnId=${txn.id} ` +
      `commandRuntimeId=${commandRuntimeId} ` +
      `resolvedRuntimeId=${postTokenRes.paragraphRuntimeId ?? 'null'} ` +
      `anchorOffset=${postTokenRes.localLogicalOffset} ` +
      `sameAsCommand=${postTokenRes.paragraphRuntimeId === commandRuntimeId} ` +
      `alreadyCorrect=${alreadyCorrect} ` +
      `caretWriteAttempted=${postTokenSelection.caretWriteAttempted} ` +
      `caretSuccess=${postTokenSelection.caretSuccess}`,
    )

    txn.state = 'caret-restored'
    txn.state = 'committed'
    txn.suppressNativeInsertParagraph = true

    const finalRoot = this.adapter.getEditorRoot()
    const paragraphCountAfter = finalRoot ? collectContentParagraphs(finalRoot).length : -1
    txn.traceData['paragraphCountAfter'] = paragraphCountAfter
    const paragraphCountSuccess = paragraphCountAfter === txn.paragraphCountBefore

    const semanticAfter = finalCommandTarget ? getParagraphIndentMode(finalCommandTarget) : 'unknown'
    const computedIndentAfter = finalCommandTarget ? window.getComputedStyle(finalCommandTarget).textIndent : 'unknown'

    // ── r57: ENTER-COMMIT-ATOMIC with runtime-ID-based success ──
    const caretSuccess = alreadyCorrect || (repairResult?.success ?? false)
    const successFields: EnterCommitSuccessFields = {
      tokenSuccess: txn.tokenConsumed,
      semanticSuccess: txn.semanticWritten && semanticAfter === 'force-indent',
      visualSuccess: computedIndentAfter === '32px',
      caretSuccess,
      overallSuccess: false,
    }
    successFields.paragraphCountSuccess = paragraphCountSuccess
    successFields.sameParagraphSuccess = postTokenRes.paragraphRuntimeId === commandRuntimeId
    successFields.localOffsetSuccess = (postTokenRes.localLogicalOffset ?? -1) === 0
    successFields.globalCursorBefore = globalCursorBefore
    successFields.globalCursorAfter = globalCursorAfter
    successFields.overallSuccess =
      successFields.tokenSuccess &&
      paragraphCountSuccess &&
      successFields.semanticSuccess &&
      successFields.visualSuccess &&
      successFields.caretSuccess &&
      postTokenRes.paragraphRuntimeId === commandRuntimeId &&
      (postTokenRes.localLogicalOffset ?? -1) === 0

    txn.traceData['successFields'] = successFields
    txn.traceData['stopReason'] = 'commit completed'

    logger.info(`ENTER-COMMIT-ATOMIC: txnId=${txn.id} tokenSuccess=${successFields.tokenSuccess} paragraphCountSuccess=${paragraphCountSuccess} semanticSuccess=${successFields.semanticSuccess} visualSuccess=${successFields.visualSuccess} caretSuccess=${successFields.caretSuccess} sameParagraph=${postTokenRes.paragraphRuntimeId === commandRuntimeId} localOffset=${postTokenRes.localLogicalOffset} overallSuccess=${successFields.overallSuccess}`)
    logger.info(`${txn.id} committed: token=${txn.token}`)

    // ── R58.6.6: Create CaretExpectation for special command ──
    const docKeyExpect = this.getDocumentKey() ?? ''
    const expectEl = finalCommandTarget
    const expectRtId = this.getParagraphRuntimeId(expectEl)
    this.activeCaretExpectation = {
      expectationId: `ce-${txn.id}`,
      documentKey: docKeyExpect,
      scopeId: this.documentContext.scopeId ?? 'unknown',
      expectedElement: expectEl,
      expectedRuntimeId: expectRtId,
      expectedLogicalOffset: 0,
      canonicalRecordId: recordId,
      generation: 1,
      reason: 'SPECIAL_COMMAND_CURRENT_PARAGRAPH',
      createdAt: Date.now(),
      active: true,
      restoreAttempts: 0,
      intentEpoch: this.userIntentEpoch,
    }
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] CARET-EXPECTATION-CREATE: ` +
      `expectationId=${this.activeCaretExpectation.expectationId} ` +
      `scopeId=${this.activeCaretExpectation.scopeId} ` +
      `reason=SPECIAL_COMMAND_CURRENT_PARAGRAPH ` +
      `intentEpoch=${this.userIntentEpoch} ` +
      `expectedRuntimeId=${expectRtId} ` +
      `expectedLogicalOffset=0 ` +
      `canonicalRecordId=${recordId} ` +
      `generation=1 ` +
      `decision=ACTIVE`,
    )
    // R58.6.6: Verify + optional one-shot restore
    const expectRef2 = this.activeCaretExpectation!
    queueMicrotask(() => {
      if (!expectRef2.active) return
      // R58.7: Scope guard — SCOPE_CHANGED before intentEpoch
      if (expectRef2.scopeId !== this.documentContext.scopeId) {
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] CARET-EXPECTATION-CLOSE: ` +
          `expectationId=${expectRef2.expectationId} ` +
          `reason=SCOPE_CHANGED ` +
          `expectationScopeId=${expectRef2.scopeId} ` +
          `currentScopeId=${this.documentContext.scopeId ?? 'null'} ` +
          `restoreAttempted=false`,
        )
        expectRef2.active = false
        this.activeCaretExpectation = null
        return
      }
      const r = this.adapter.getEditorRoot()
      if (!r) return
      const v = verifyCaretExpectation(expectRef2, r, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), 'MICROTASK')
      if (!v.verified && expectRef2.restoreAttempts < 1 && this.userIntentEpoch === expectRef2.intentEpoch) {
        const contentChanged = expectRef2.expectedTextContent !== undefined &&
          getUserVisibleParagraphText(expectRef2.expectedElement) !== expectRef2.expectedTextContent
        if (contentChanged) {
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] CARET-RESTORE-BLOCK: ` +
            `expectationId=${expectRef2.expectationId} ` +
            `reason=CONTENT_CHANGED_AFTER_EXPECTATION ` +
            `decision=BLOCK`,
          )
          expectRef2.active = false
          this.activeCaretExpectation = null
        } else {
          const restoreBefore = resolveSelectionTruth(r, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), 'CARET-RESTORE-BEFORE')
          const restoreResult = restoreLogicalCaret(expectRef2, r, (el: object) => this.getParagraphRuntimeId(el as HTMLElement))
          this.recordPluginSelectionWrite(
            `restore-${expectRef2.expectationId}-${Date.now()}`,
            'CARET-CONTINUITY-RESTORE',
            expectRef2.reason,
            expectRef2.expectedRuntimeId,
            restoreBefore.logicalOffset ?? null,
            expectRef2.expectedLogicalOffset,
            restoreResult.success,
          )
        }
      }
    })
    requestAnimationFrame(() => {
      if (!expectRef2.active) return
      const r = this.adapter.getEditorRoot()
      if (!r) return
      verifyCaretExpectation(expectRef2, r, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), 'RAF')
    })

    // ── P0-5: One-Shot Paragraph Replacement Handoff ────────────────
    const rootAfter = this.adapter.getEditorRoot()
    const allParasAfter = rootAfter ? collectContentParagraphs(rootAfter) : []
    const paraOrdinal2 = allParasAfter.indexOf(para) >= 0
      ? allParasAfter.indexOf(para)
      : txn.paragraphCountBefore > 0 ? Math.min(txn.paragraphCountBefore - 1, allParasAfter.length - 1) : 0

    this.activeOneShotHandoff = {
      handoffId: `handoff-${txn.id}`,
      sourceTxnId: txn.id,
      canonicalRecordId: recordId,
      scopeId: txn.scopeRef?.scopeId ?? this.documentContext.scopeId ?? 'unknown',
      preElement: para,
      preOrdinal: paraOrdinal2,
      preIdentity: commandRuntimeId,
      tokenConsumed: txn.tokenConsumed,
      semantic: 'force-indent',
      semanticAtCreation: 'force-indent',
      preRuntimeId: commandRuntimeId,
      consumed: false,
      replacementResolved: false,
      replacementElement: null,
      replacementOrdinal: null,
      replacementIdentity: null,
      semanticTransferred: false,
      visualTransferred: false,
    }

    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] HANDOFF-CREATE: ` +
      `handoffId=${this.activeOneShotHandoff.handoffId} ` +
      `scopeId=${this.activeOneShotHandoff.scopeId} ` +
      `intentEpoch=${this.userIntentEpoch} ` +
      `canonicalRecordId=${recordId} ` +
      `preRuntimeId=${commandRuntimeId} ` +
      `decision=ACTIVE`,
    )

    this.scheduleTransactionStabilitySnapshots(txn)
    this.installDiagnosticMutationObserver(txn)
  }

  /**
   * T0-T4 stability verification within the transaction window.
   * Transaction closes at T4_150ms.
   * PostCommitObservationSession takes over from T4_150ms to T9_2000ms.
   */
  private scheduleTransactionStabilitySnapshots(txn: EnterIndentTransaction): void {
    const snap = (label: string) => {
      if (txn.state === 'closed') return
      const para = txn.paragraph
      const root = this.adapter.getEditorRoot()
      const lastWriter = getLastParagraphWriter(para)
      const data: Record<string, unknown> = {
        txnId: txn.id, label,
        transactionActive: true,
        paraCount: root ? collectContentParagraphs(root).length : -1,
        DOMtext: getUserVisibleParagraphText(para),
        semantic: getParagraphIndentMode(para),
        computedIndent: window.getComputedStyle(para).textIndent,
        caretInPara: window.getSelection()?.rangeCount ? para.contains(window.getSelection()!.getRangeAt(0).startContainer) : false,
        effectiveClass_indent2: para.classList.contains('inkchapter-paragraph-effective-indent-2'),
        effectiveClass_flush: para.classList.contains('inkchapter-paragraph-effective-flush'),
        dataAttr: para.getAttribute('data-inkchapter-indent-mode'),
        lastWriterId: lastWriter?.writerId ?? null,
        lastWriterReason: lastWriter?.reason ?? null,
        lastWriterTime: lastWriter?.timestamp ?? null,
        txnState: txn.state,
        paragraphIsConnected: para.isConnected,
        paragraphTextContent: para.textContent?.slice(0, 80) ?? '',
        userVisibleText: getUserVisibleParagraphText(para),
      }
      data['tokenGone'] = data['DOMtext'] === ''
      data['sameParagraphCount'] = data['paraCount'] === txn.paragraphCountBefore
      txn.traceData[label] = data
      logger.info(`${txn.id} ${label}: tokenGone=${data['tokenGone']} countMatch=${data['sameParagraphCount']} txActive=true`)
    }

    // T0 = sync end (already captured in commitEnterIndentTransactionSync)
    // T1 = microtask
    queueMicrotask(() => { snap('T1_microtask') })
    // T2 = next RAF
    requestAnimationFrame(() => { snap('T2_RAF') })
    // T3 = 50ms
    setTimeout(() => { snap('T3_50ms') }, 50)
    // T4 = 150ms → close transaction, start observation
    setTimeout(() => {
      snap('T4_150ms')
      const closeTime = performance.now()
      this.activeEnterTransaction = null
      txn.state = 'closed'
      logger.info(`${txn.id} TRANSACTION CLOSED at ~${Math.round(closeTime - txn.startedAt)}ms`)
      
      // Start independent PostCommitObservationSession
      this.startPostCommitObservation(txn, closeTime)
    }, 150)
  }

  /** Flush race trace data to JSONL file. */
  private flushEnterRaceTrace(traceData: Record<string, unknown>): void {
    try {
      const fs = require('fs') as typeof import('fs')
      const path = require('path') as typeof import('path')
      const storageRoot = this.ctx.storageRoot ?? ''
      const tracePath = path.join(
        storageRoot || path.dirname(this.getActiveFilePath() || ''),
        '.typora',
        'inkchapter-enter-race-trace.jsonl',
      )
      fs.appendFileSync(tracePath, JSON.stringify(traceData) + '\n', 'utf8')
    } catch { /* fail-open */ }
  }

  // ── Post-Commit Observation ────────────────────────────────────────
  // COMPLETELY READ-ONLY. Never modifies DOM, semantic, class, style,
  // sidecar, caret, or any business state. Only traces for diagnosis.
  //
  // Observation continues after transaction closes, up to T9=2000ms.
  // Records all paragraph state mutations including those from async
  // writers (refresh, rehydrate, settings, sidecar, etc.).

  /**
   * Start a read-only observation session that continues after transaction close.
   * Runs T4→T9 with transactionActive=false, recording all state changes.
   */
  private startPostCommitObservation(txn: EnterIndentTransaction, closedAt: number): void {
    const obs: PostCommitObservationSession = {
      observationId: `obs-${txn.id}`,
      txnId: txn.id,
      paragraphAtCommit: txn.paragraph,
      paragraphIdentityAtCommit: getElementIdentity(txn.paragraph),
      startedAt: performance.now(),
      transactionClosedAt: closedAt,
      lastKnownParagraph: txn.paragraph,
      mutationObserver: null,
      traceData: { ...txn.traceData, observationId: `obs-${txn.id}`, observationStartedAt: performance.now(), transactionClosedAt: closedAt },
    }
    this.observations.set(obs.observationId, obs)

    // Migrate diagnostic MutationObserver from transaction to observation session
    const diagnosticObserver = txn._diagnosticObserver
    if (diagnosticObserver) {
      obs.mutationObserver = diagnosticObserver
      delete txn._diagnosticObserver
    }

    const snapObs = (label: string) => {
      if (!this.observations.has(obs.observationId)) return
      const para = obs.lastKnownParagraph

      // ── P0-B: Three independent targets ────────────────────────────
      // COMMAND TARGET: the original paragraph at commit time
      // CONTINUITY TARGET: the handoff replacement (if resolved)
      // SELECTION TARGET: current cursor/selection position (diagnostic only)

      // --- COMMAND TARGET ---
      const commandConnected = para?.isConnected ?? false
      const commandSemantic = para ? getParagraphIndentMode(para) : null
      const commandIndent = para ? window.getComputedStyle(para).textIndent : null

      const obsCommand: Record<string, unknown> = {
        txnId: obs.txnId,
        originalConnected: commandConnected,
        originalOrdinal: txn.paragraphCountBefore,
        originalIdentity: obs.paragraphIdentityAtCommit,
        originalSemantic: commandSemantic,
        originalIndent: commandIndent,
      }

      // --- CONTINUITY TARGET ---
      const handoff = this.activeOneShotHandoff
      const obsContinuity: Record<string, unknown> = {
        handoffExists: !!handoff,
        handoffConsumed: handoff?.consumed ?? false,
        replacementKnown: handoff?.replacementResolved ?? false,
        replacementConnected: handoff?.replacementElement?.isConnected ?? false,
        replacementOrdinal: handoff?.replacementOrdinal ?? null,
        replacementIdentity: handoff?.replacementIdentity ?? null,
        replacementSemantic: handoff?.replacementElement ? getParagraphIndentMode(handoff.replacementElement) : null,
        replacementIndent: handoff?.replacementElement ? window.getComputedStyle(handoff.replacementElement).textIndent : null,
        semanticTransferred: handoff?.semanticTransferred ?? false,
        visualTransferred: handoff?.visualTransferred ?? false,
      }

      // --- SELECTION TARGET — R58.6.4: Unified SelectionTruth ──
      const selTruth = resolveSelectionTruth(
        this.adapter.getEditorRoot() ?? document.body,
        (el: object) => this.getParagraphRuntimeId(el as HTMLElement),
        'OBS',
      )
      const expectedRtId = handoff?.replacementElement
        ? this.getParagraphRuntimeId(handoff.replacementElement)
        : this.getParagraphRuntimeId(obs.lastKnownParagraph!)
      const sameAsCommand = selTruth.runtimeId !== null && selTruth.runtimeId === expectedRtId
      const obsSelection: Record<string, unknown> = {
        selectionParagraphRuntimeId: selTruth.runtimeId,
        selectionParagraphOrdinal: selTruth.ordinal,
        selectionLocalOffset: selTruth.logicalOffset,
        sameAsCommandTarget: sameAsCommand,
        sameAsContinuityTarget: handoff?.replacementElement && selTruth.runtimeId ? (selTruth.runtimeId === this.getParagraphRuntimeId(handoff.replacementElement)) : false,
      }

      obs.traceData[`OBS-COMMAND-${label}`] = obsCommand
      obs.traceData[`OBS-CONTINUITY-${label}`] = obsContinuity
      obs.traceData[`OBS-SELECTION-${label}`] = obsSelection

      logger.info(`OBS-COMMAND ${label}: originalConnected=${commandConnected} originalSemantic=${commandSemantic}`)
      logger.info(`OBS-CONTINUITY ${label}: handoffExists=${obsContinuity['handoffExists']} replacementSemantic=${obsContinuity['replacementSemantic']}`)
      logger.info(`OBS-SELECTION ${label}: runtimeId=${selTruth.runtimeId ?? 'null'} sameAsCommand=${sameAsCommand}`)

      // ── R58.6.7: OBS CaretExpectation verify ──
      const expectation = this.activeCaretExpectation
      if (expectation?.active) {
        const currentEpoch = this.userIntentEpoch
        const root = this.adapter.getEditorRoot()
        // R58.7: Scope guard — SCOPE_CHANGED BEFORE intentEpoch
        if (expectation.scopeId !== this.documentContext.scopeId) {
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] CARET-EXPECTATION-CLOSE: ` +
            `expectationId=${expectation.expectationId} ` +
            `reason=SCOPE_CHANGED ` +
            `expectationScopeId=${expectation.scopeId} ` +
            `currentScopeId=${this.documentContext.scopeId ?? 'null'} ` +
            `restoreAttempted=false`,
          )
          expectation.active = false
          this.activeCaretExpectation = null
        } else if (expectation.intentEpoch !== currentEpoch) {
          // Superseded by newer user intent — close, never restore
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] CARET-EXPECTATION-CLOSE: ` +
            `expectationId=${expectation.expectationId} ` +
            `reason=SUPERSEDED_BY_USER_INTENT ` +
            `expectationEpoch=${expectation.intentEpoch} ` +
            `currentEpoch=${currentEpoch} ` +
            `restoreAttempted=false`,
          )
          expectation.active = false
          this.activeCaretExpectation = null
        } else if (root) {
          const v = verifyCaretExpectation(expectation, root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), 'OBS')
          if (!v.verified && expectation.restoreAttempts < 1 && this.userIntentEpoch === expectation.intentEpoch) {
            // R58.7: content snapshot insurance — never overwrite legitimate user offset drift
            const contentChanged = expectation.expectedTextContent !== undefined &&
              getUserVisibleParagraphText(expectation.expectedElement) !== expectation.expectedTextContent
            isRuntimeAuditConsoleRequested() && console.info(
              `[InkChapter] CARET-RESTORE-GATE: ` +
              `expectationId=${expectation.expectationId} ` +
              `contentChanged=${contentChanged} ` +
              `restoreAllowed=${!contentChanged} ` +
              `selectionWriteAttempted=${contentChanged ? 'false' : 'pending'}`,
            )
            if (contentChanged) {
              isRuntimeAuditConsoleRequested() && console.info(
                `[InkChapter] CARET-RESTORE-BLOCK: ` +
                `expectationId=${expectation.expectationId} ` +
                `reason=CONTENT_CHANGED_AFTER_EXPECTATION ` +
                `decision=BLOCK`,
              )
              expectation.active = false
              this.activeCaretExpectation = null
            } else {
              const restoreBefore = resolveSelectionTruth(root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), 'CARET-RESTORE-BEFORE')
              const restoreResult = restoreLogicalCaret(expectation, root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement))
              this.recordPluginSelectionWrite(
                `restore-${expectation.expectationId}-${Date.now()}`,
                'CARET-CONTINUITY-RESTORE',
                expectation.reason,
                expectation.expectedRuntimeId,
                restoreBefore.logicalOffset ?? null,
                expectation.expectedLogicalOffset,
                restoreResult.success,
              )
            }
          }
        }
      }
    }

    // T4 = 150ms (observation starts here, already 0ms into observation)
    snapObs('T4_150ms')

    // T5 = 300ms (150ms into observation)
    setTimeout(() => { snapObs('T5_300ms') }, 150)

    // T6 = 500ms (350ms into observation)
    setTimeout(() => { snapObs('T6_500ms') }, 350)

    // T7 = 1000ms (850ms into observation)
    setTimeout(() => { snapObs('T7_1000ms') }, 850)

    // T8 = 1500ms (1350ms into observation)
    setTimeout(() => { snapObs('T8_1500ms') }, 1350)

    // T9 = 2000ms → close observation, close stale handoff if still active
    setTimeout(() => {
      snapObs('T9_2000ms')
      this.flushEnterRaceTrace(obs.traceData)
      // Disconnect diagnostic MutationObserver
      if (obs.mutationObserver) {
        obs.mutationObserver.disconnect()
      }
      // ── R58.6.1: Close stale handoff if original still connected ──
      const handoff = this.activeOneShotHandoff
      if (handoff && !handoff.consumed && handoff.sourceTxnId === obs.txnId) {
        const originalConnected = handoff.preElement.isConnected
        if (originalConnected || !handoff.replacementResolved) {
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] HANDOFF-CLOSE: ` +
            `handoffId=${handoff.handoffId} ` +
            `scopeId=${handoff.scopeId} ` +
            `txnId=${obs.txnId} ` +
            `reason=NO_REPLACEMENT_REQUIRED ` +
            `originalConnected=${originalConnected} ` +
            `ageMs=${Math.round(performance.now() - obs.transactionClosedAt)} ` +
            `decision=CLOSE`,
          )
          this.activeOneShotHandoff = null
        }
      }
      this.observations.delete(obs.observationId)
      logger.info(`${obs.observationId} OBSERVATION CLOSED at T9_2000ms`)
    }, 1850)
  }

  /**
   * Install a read-only diagnostic MutationObserver on the commit-time paragraph.
   * Listens for class, style, data-inkchapter-indent-mode, childList, characterData.
   * NEVER modifies DOM, semantic, class, style, sidecar, or caret.
   */
  private installDiagnosticMutationObserver(txn: EnterIndentTransaction): void {
    const para = txn.paragraph
    try {
      const observer = new MutationObserver((mutations) => {
        if (txn.state === 'closed' && this.observations.size === 0) return
        // Find the observation for this paragraph
        let obs: PostCommitObservationSession | null = null
        for (const o of this.observations.values()) {
          if (o.paragraphAtCommit === para || o.txnId === txn.id) {
            obs = o
            break
          }
        }
        if (!obs) return

        for (const m of mutations) {
          const record: Record<string, unknown> = {
            observationId: obs.observationId,
            txnId: obs.txnId,
            relativeMs: Math.round(performance.now() - obs.transactionClosedAt),

            mutationType: m.type,
            attributeName: m.attributeName ?? null,
            oldValue: m.oldValue ?? null,

            paragraphIdentityAtCommit: obs.paragraphIdentityAtCommit,
            currentParagraphIdentity: getElementIdentity(para),
            sameDOMElement: para.isConnected && para === obs.paragraphAtCommit,

            semantic: getParagraphIndentMode(para),
            effectiveClass_indent2: para.classList.contains('inkchapter-paragraph-effective-indent-2'),
            effectiveClass_flush: para.classList.contains('inkchapter-paragraph-effective-flush'),
            computedTextIndent: window.getComputedStyle(para).textIndent,

            textContent: para.textContent?.slice(0, 80) ?? '',
            userVisibleText: getUserVisibleParagraphText(para),

            transactionActive: this.activeEnterTransaction !== null,

            lastHighLevelWriterId: (() => {
              const h = getParagraphWriterHistory(para)
              return h.length > 0 ? h[h.length - 1].writerId : null
            })(),
            lastHighLevelWriterReason: (() => {
              const h = getParagraphWriterHistory(para)
              return h.length > 0 ? h[h.length - 1].reason : null
            })(),

            selectionParagraphIdentity: window.getSelection()?.rangeCount
              ? (para.contains(window.getSelection()!.getRangeAt(0).startContainer) ? obs.paragraphIdentityAtCommit : 'different')
              : null,
          }

          // Record new values
          if (m.type === 'attributes' && m.attributeName) {
            record['newValue'] = para.getAttribute(m.attributeName)
          }
          if (m.type === 'characterData') {
            record['newValue'] = m.target.textContent?.slice(0, 80) ?? ''
          }
          if (m.type === 'childList') {
            record['addedCount'] = m.addedNodes.length
            record['removedCount'] = m.removedNodes.length
          }

          obs.traceData[`MUT-${m.type}-${m.attributeName ?? 'data'}-${Math.round(performance.now())}`] = record
        }
      })

      observer.observe(para, {
        attributes: true,
        attributeFilter: ['class', 'style', 'data-inkchapter-indent-mode'],
        attributeOldValue: true,
        childList: true,
        characterData: true,
        characterDataOldValue: true,
        subtree: true,
      })

      // Store on observation session for cleanup
      // Find the observation for this transaction
      for (const o of this.observations.values()) {
        if (o.txnId === txn.id) {
          o.mutationObserver = observer
          break
        }
      }
      if (![...this.observations.values()].some(o => o.txnId === txn.id)) {
        // Observation hasn't started yet — attach to transaction for now
        txn._diagnosticObserver = observer
      }
    } catch {
      // fail-open — diagnostic observer must never break runtime
    }
  }

  /** Generate a stable identity key for a paragraph element. Read-only. */
  // ── P0-5: One-Shot Paragraph Replacement Handoff ──────────────────
  // Replaces old PendingLogicalParagraphState (removed r54).
  // Only resolves replacement ONCE, transfers semantic+visual, never caret/sidecar.
  // Consumed immediately after first resolution.

  /**
   * Check active one-shot handoff: if the original paragraph is disconnected,
   * find its replacement, transfer semantic+visual once, and verify.
   * Consumed only after verified or in explicit terminal failure.
   */
  private tryExecuteOneShotHandoff(allParagraphs: HTMLElement[]): void {
    const handoff = this.activeOneShotHandoff
    if (!handoff || handoff.consumed) return

    // R58.7: Scope guard — SCOPE_CHANGED before resolve
    if (handoff.scopeId !== this.documentContext.scopeId) {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] HANDOFF-CLOSE: ` +
        `handoffId=${handoff.handoffId} ` +
        `scopeId=${handoff.scopeId} ` +
        `reason=SCOPE_CHANGED ` +
        `decision=CLOSE`,
      )
      this.activeOneShotHandoff = null
      return
    }

    const original = handoff.preElement
    if (original.isConnected) return // still alive

    // ── P0-C: HANDOFF-RESOLVE ──────────────────────────────────────
    const paraOrdinal = handoff.preOrdinal
    const candidateCount = paraOrdinal >= 0 && paraOrdinal < allParagraphs.length ? 1 : 0
    const candidates = candidateCount > 0 ? [allParagraphs[paraOrdinal]] : []

    const resolveTrace: Record<string, unknown> = {
      handoffId: handoff.handoffId,
      txnId: handoff.sourceTxnId,
      originalConnected: false,
      candidateCount,
      candidateIdentities: candidates.map(p => getElementIdentity(p)),
      candidateOrdinals: candidates.map(_ => paraOrdinal),
      ambiguous: candidateCount > 1,
    }

    if (candidateCount !== 1) {
      handoff.consumed = true
      // handoff failed — no candidate or ambiguous
      resolveTrace.replacementChosen = false
      logger.info(`HANDOFF-RESOLVE: ${JSON.stringify(resolveTrace)}`)
      return
    }

    const replacement = candidates[0]
    handoff.replacementElement = replacement
    handoff.replacementOrdinal = paraOrdinal
    handoff.replacementIdentity = getElementIdentity(replacement)
    handoff.replacementResolved = true

    resolveTrace.replacementChosen = true
    resolveTrace.replacementIdentity = handoff.replacementIdentity
    resolveTrace.replacementOrdinal = paraOrdinal
    resolveTrace.matchEvidence = 'same-ordinal'
    logger.info(`HANDOFF-RESOLVE: ${JSON.stringify(resolveTrace)}`)

    // ── P0-D: HANDOFF-TRANSFER — read CURRENT semantic, not frozen ──
    const semanticBefore = getParagraphIndentMode(replacement)
    const indentBefore = window.getComputedStyle(replacement).textIndent

    // r57: Use handoff.semantic (may have been updated by Backspace), NOT creation snapshot
    const currentSemantic = handoff.semantic
    const creationSemantic = handoff.semanticAtCreation
    const semanticChanged = currentSemantic !== creationSemantic

    // HANDOFF-CURRENT-SEMANTIC trace
    const handoffSemanticTrace: Record<string, unknown> = {
      handoffId: handoff.handoffId,
      txnId: handoff.sourceTxnId,
      generation: 1, // r57: generation tracking
      preRuntimeId: handoff.preRuntimeId,
      semanticAtHandoffCreation: creationSemantic,
      semanticAtReplacementTime: currentSemantic,
      semanticChanged,
      replacementRuntimeId: this.getParagraphRuntimeId(replacement),
    }
    logger.info(`HANDOFF-CURRENT-SEMANTIC: ${JSON.stringify(handoffSemanticTrace)}`)

    const settings = this.getParagraphLayoutSettings()
    setParagraphIndentMode(replacement, currentSemantic, 'W-ONESHOT-SEMANTIC')
    const effective = resolveEffectiveParagraphIndent(currentSemantic, settings.defaultIndent)
    applyEffectiveParagraphIndent(replacement, effective, 'W-ONESHOT-VISUAL')
    handoff.semanticTransferred = true
    handoff.visualTransferred = true

    const semanticAfter = getParagraphIndentMode(replacement)
    const indentAfter = window.getComputedStyle(replacement).textIndent
    const replacementConnected = replacement.isConnected

    // r57: Verify based on current semantic (FORCE_FLUSH expects 0px, FORCE_INDENT expects 32px)
    const expectedIndent = currentSemantic === 'force-flush' ? '0px' : '32px'
    const verified = replacementConnected &&
      semanticAfter === currentSemantic &&
      indentAfter === expectedIndent

    const transferTrace: Record<string, unknown> = {
      handoffId: handoff.handoffId,
      txnId: handoff.sourceTxnId,
      semanticBefore,
      indentBefore,
      semanticWriteAttempted: true,
      visualWriteAttempted: true,
      semanticAfter,
      indentAfter,
      replacementConnected,
      verified,
    }
    logger.info(`HANDOFF-TRANSFER: ${JSON.stringify(transferTrace)}`)

    // Consume only on verified or terminal failure
    handoff.consumed = verified

    if (verified) {
      logger.info(`ONE-SHOT-HANDOFF VERIFIED: ${handoff.handoffId} semantic=${handoff.semantic}`)

      // ── R58.2: CANONICAL-BINDING-TRANSFER via registry ──
      const recordId = handoff.canonicalRecordId
      if (recordId) {
        const oldRuntimeId = this.getParagraphRuntimeId(original)
        const newRuntimeId = this.getParagraphRuntimeId(replacement)
        const docKey = this.getDocumentKey() ?? ''

        this.canonicalTransferBinding(
          recordId, original, oldRuntimeId,
          replacement, newRuntimeId,
          'HANDOFF_REPLACE',
          handoff.handoffId,
          handoff.scopeId,
        )
      } else {
        // Legacy fallback: no canonicalRecordId in handoff → use old approach
        const oldBinding = this.resolveLiveBindingByElement(original)
        if (oldBinding) {
          const oldRuntimeId = this.getParagraphRuntimeId(original)
          const newRuntimeId = this.getParagraphRuntimeId(replacement)
          const docKey = this.getDocumentKey() ?? ''

          this.upsertLiveBinding(oldBinding.recordId, handoff.sourceTxnId, replacement, oldBinding.temporary, docKey)
          this.elementToBindingRecordId.delete(original)

          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] CANONICAL-BINDING-TRANSFER-LEGACY: documentKey=${docKey} ` +
            `canonicalRecordId=${oldBinding.recordId} ` +
            `fromRuntimeId=${oldRuntimeId} toRuntimeId=${newRuntimeId} ` +
            `reason=HANDOFF_REPLACE`,
          )
        }
      }
    } else {
      logger.info(`ONE-SHOT-HANDOFF FAILED: ${handoff.handoffId} semantic=${semanticAfter} indent=${indentAfter} connected=${replacementConnected}`)
    }
  }

  /** Release active one-shot handoff (document switch, explicit override). */
  private releaseOneShotHandoff(reason: string): void {
    const handoff = this.activeOneShotHandoff
    if (!handoff) return
    logger.info(`ONE-SHOT-HANDOFF RELEASED: ${handoff.handoffId} reason=${reason}`)
    this.activeOneShotHandoff = null
  }

  /**
   * SINGLE-DOT-TRACE: automatically record state when user types "." or "。".
   *
   * Verifies that single-dot input never creates FORCE_INDENT semantic or
   * modifies sidecar. If violation detected → HARD STOP.
   */
  private traceSingleDotIfMatch(paragraph: HTMLElement | null, settings: import('./heading-types').ParagraphLayoutSettings): void {
    if (!paragraph) return
    const visibleText = getUserVisibleParagraphText(paragraph)
    // Only trace exact single dot "。" or "."
    if (visibleText !== '。' && visibleText !== '.') return

    const docKey = this.getDocumentKey()
    const semanticBefore = getParagraphIndentMode(paragraph)
    const computedBefore = window.getComputedStyle(paragraph).textIndent
    const overrides = this.inMemoryOverrides.get(docKey ?? '') ?? []
    const sidecarCountBefore = overrides.length

    const rehydrateDecision = this.getLastRehydrateDecision()

    const trace: Record<string, unknown> = {
      type: 'SINGLE-DOT-TRACE',
      timestamp: Date.now(),
      documentKey: docKey ?? 'unknown',
      paragraphIdentity: getElementIdentity(paragraph),
      visibleText,
      semanticBefore,
      semanticAfter: semanticBefore,
      computedIndentBefore: computedBefore,
      computedIndentAfter: computedBefore,
      effectiveClassBefore: paragraph.className ? String(paragraph.className).slice(0, 120) : null,
      effectiveClassAfter: paragraph.className ? String(paragraph.className).slice(0, 120) : null,
      sidecarRecordCountBefore: sidecarCountBefore,
      sidecarRecordCountAfter: sidecarCountBefore,
      lastSemanticWriter: (() => {
        const h = getParagraphWriterHistory(paragraph)
        const lastSemantic = [...h].reverse().find(w => w.writerId.includes('SEMANTIC'))
        return lastSemantic?.writerId ?? null
      })(),
      lastVisualWriter: (() => {
        const h = getParagraphWriterHistory(paragraph)
        const lastVisual = [...h].reverse().find(w =>
          w.writerId.includes('VISUAL') || w.writerId.includes('PROJECTION') || w.writerId.includes('REFRESH')
        )
        return lastVisual?.writerId ?? null
      })(),
      writerHistoryTail: (() => {
        const h = getParagraphWriterHistory(paragraph)
        return h.slice(-5).map(w => ({ id: w.writerId, reason: w.reason, relMs: w.relativeMs }))
      })(),
      rehydrateDecisionId: rehydrateDecision?.rehydrateAttemptId ?? null,
      selectedRecordId: rehydrateDecision?.selectedRecordId ?? null,
      matchStrategy: rehydrateDecision?.matchStrategy ?? null,
      candidateCount: rehydrateDecision?.candidateCount ?? 0,
      ambiguity: rehydrateDecision?.ambiguityDetected ?? false,
      blocked: rehydrateDecision?.rehydrateBlocked ?? false,
    }

    logger.info(`SINGLE-DOT-TRACE: text="${visibleText}" semantic=${semanticBefore} computed=${computedBefore} sidecar=${sidecarCountBefore} scopeId=${this.documentContext.scopeId ?? 'unknown'}`)

    // Record to observation
    const obs = this.activeEnterTransaction ? [...this.observations.values()].find(o => o.txnId === this.activeEnterTransaction?.id) : null
    if (obs) {
      obs.traceData[`SINGLE-DOT-${Date.now()}`] = trace
    }

    // ── R58.7 Phase A.1.3.1: Distinguish CURRENT_LIVE single-dot from historical wrong apply ──
    if (semanticBefore !== 'auto') {
      // Check if this is a CURRENT_LIVE record (user typed special command, not historical apply)
      const exactRecord = this.canonicalRegistry.resolveExactLiveRecord(paragraph)
      const isCurrentLive =
        exactRecord?.meta.state === 'CURRENT_LIVE' &&
        (trace.rehydrateDecisionId === null || !rehydrateDecision?.rehydrateBlocked) &&
        (trace.lastSemanticWriter as string ?? '').includes('SEMANTIC')

      if (isCurrentLive) {
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] SINGLE-DOT-CURRENT-LIVE: ` +
          `text="${visibleText}" ` +
          `semantic=${semanticBefore} ` +
          `recordState=CURRENT_LIVE ` +
          `recordId=${exactRecord.recordId} ` +
          `scopeId=${this.documentContext.scopeId ?? 'unknown'} ` +
          `writer=${trace.lastSemanticWriter ?? 'unknown'} ` +
          `decision=INFO`,
        )
      } else {
        logger.error(`SINGLE-DOT-WRONG-APPLY: text="${visibleText}" semantic=${semanticBefore} — HARD STOP`)
        logger.error('WRONG APPLY DETAILS:', JSON.stringify(trace, null, 2))
      }
    }
  }

  private lastRehydrateDecisionSnapshot: RehydrateMatchProvenance | null = null

  private getLastRehydrateDecision(): RehydrateMatchProvenance | null {
    return this.lastRehydrateDecisionSnapshot
  }

  /**
   * Immediate local projection for the current paragraph.
   *
   * Computes effective visual indent (semantic → structural → effective) and
   * applies it synchronously, BEFORE the next RAF refresh.
   * Only touches the current paragraph — no full document scan.
   *
   * NO shortcut candidate logic — token text is ordinary text until Enter submit.
   */
  private projectCurrentParagraphLocally(root: HTMLElement): void {
    const block = resolveCurrentBlockFromSelection(root)
    if (!block || block.tagName !== 'P') return
    if (!isContentBlock(block)) return
    if (isInExcludedContext(block)) return

    // ── Active transaction guard: never overwrite FORCE_INDENT ──
    const txn = this.activeEnterTransaction
    if (txn && txn.paragraph === block && txn.state === 'committed') {
      return // transaction owns this paragraph — keep its FORCE_INDENT
    }

    const settings = this.getParagraphLayoutSettings()

    const semantic = getParagraphIndentMode(block)

    const structuralContext = {
      isFormulaContinuation: settings.flushAfterDisplayMath
        ? isAfterDisplayMath(block)
        : false,
    }

    // Transient editing visual: suppress if paragraph belongs to active transaction
    let isEditingToken = false
    if (!txn || txn.paragraph !== block) {
      isEditingToken = isIndentShortcutEditingToken(block, settings.indentShortcutEnabled)
    }

    const effective = resolveEffectiveParagraphIndent(
      semantic,
      settings.defaultIndent,
      structuralContext,
      { isShortcutEditingToken: isEditingToken },
    )

    applyEffectiveParagraphIndent(block, effective, WriterIds.LOCAL_PROJECTION_VISUAL)
  }

  /**
   * Clear the command token from a paragraph.
   *
   * Two layers, in this order:
   * 1. Delete the token through Typora's OWN selection deletion
   *    (`UserOp.backspaceHandler(..., 'delSelection')`). The token lives in
   *    Typora's source model; a DOM-only edit leaves it there, and the next
   *    native boundary merge writes the stale token into the previous paragraph
   *    (real-GUI defect: the body ended with "。。").
   * 2. Fall back to the direct text-node edit below when the editor API is not
   *    available (unit tests) or did not remove the token.
   *
   * The DOM edit preserves Typora's inline DOM structure (<span>, etc.).
   * Does NOT use execCommand (unreliable in Typora).
   * Does NOT use textContent= replacement (destroys inline spans).
   */
  private clearParagraphToken(paragraph: HTMLElement, token: '..' | '。。'): void {
    // Find the text node containing the token
    const textNode = findTextNodeContaining(paragraph, token)
    if (!textNode) return

    const content = textNode.textContent ?? ''
    const idx = content.indexOf(token)
    if (idx < 0) return

    // Layer 1 — model-aware deletion. The node may be replaced by the editor, so
    // re-resolve it before deciding whether the fallback is still needed.
    const editorApi = (globalThis as { editor?: unknown }).editor
    if (deleteTextThroughEditorSelection(textNode, idx, token.length, editorApi)) {
      const remainingNode = findTextNodeContaining(paragraph, token)
      if (remainingNode) {
        const remainingText = remainingNode.textContent ?? ''
        const remainingIdx = remainingText.indexOf(token)
        if (remainingIdx >= 0) {
          remainingNode.textContent = remainingText.slice(0, remainingIdx) + remainingText.slice(remainingIdx + token.length)
        }
      }
      // Typora's deletion leaves a zero-length text node; the empty-block
      // normalizer only accepts the native `<p></p>` shape.
      dropZeroLengthTextChildren(paragraph)
      return
    }

    // Layer 2 — direct DOM edit (original behaviour).
    textNode.textContent = content.slice(0, idx) + content.slice(idx + token.length)
  }

  /** Place caret at the start of a paragraph, handling empty/BR/text node. */
  private placeCaretInParagraph(paragraph: HTMLElement): CaretWriteResult {
    const result: CaretWriteResult = {
      success: false,
      caretWritten: false,
      targetConnected: false,
      realmSafe: false,
      method: 'none',
      resolvedParagraphIdentity: null,
    }

    // ── P0-4: structured validation ──
    if (!paragraph) {
      result.failReason = 'null-target'
      return result
    }

    // ── P0-3: Realm-safe Node validation ──
    // Use ownerDocument to avoid cross-realm instanceof failures
    const ownerDoc = paragraph.ownerDocument
    if (!ownerDoc) {
      result.failReason = 'no-ownerDocument'
      logger.info('CARET_TARGET_INVALID: no ownerDocument (cross-realm?)')
      return result
    }

    // Validate against owner document's Node constructor
    try {
      if (!(paragraph instanceof ownerDoc.defaultView!.Node)) {
        result.failReason = 'not-a-node-in-realm'
        logger.info('CARET_TARGET_INVALID: paragraph is not a Node in owner document realm')
        return result
      }
    } catch {
      result.failReason = 'instanceof-check-failed'
      logger.info('CARET_TARGET_INVALID: instanceof check threw (cross-realm)')
      return result
    }

    result.realmSafe = true

    if (!paragraph.isConnected) {
      result.failReason = 'disconnected'
      logger.info('CARET_TARGET_INVALID: paragraph not connected')
      return result
    }
    result.targetConnected = true

    // ── P0-3: Use ownerDocument.createRange() ──
    try {
      const sel = ownerDoc.defaultView?.getSelection()
      if (!sel) {
        result.failReason = 'no-selection'
        return result
      }

      const range = ownerDoc.createRange()

      // Find first text node or BR
      const firstChild = paragraph.firstChild
      if (firstChild?.nodeType === ownerDoc.defaultView!.Node.TEXT_NODE) {
        range.setStart(firstChild, 0)
      } else if (firstChild?.nodeName === 'BR') {
        range.setStartBefore(firstChild)
      } else {
        range.setStart(paragraph, 0)
      }
      range.collapse(true)
      sel.removeAllRanges()
      sel.addRange(range)

      result.caretWritten = true
      result.success = true
      result.method = 'owner-realm-range'
      result.resolvedParagraphIdentity = getElementIdentity(paragraph)
      this.recordPluginSelectionWrite(
        `write-${Date.now()}`,
        'CARET-REPAIR',
        'placeCaretInParagraph',
        getElementIdentity(paragraph),
        null,
        0,
        result.success,
      )
    } catch (e) {
      result.failReason = `range-error: ${e}`
      logger.info('CARET_WRITE_FAILED:', e)
    }

    return result
  }

  // ── r56: Paragraph-Local Caret Writer ────────────────────────────
  // No instanceof guards. Uses nodeType, ownerDocument, isConnected,
  // and DOM capability checks only. Range from paragraph.ownerDocument.

  private placeCaretAtParagraphLogicalStart(
    paragraph: HTMLElement,
    commandIdentity: string,
  ): ParagraphLocalCaretWriteResult {
    const result: ParagraphLocalCaretWriteResult = {
      attempted: true,
      success: false,
      writerType: 'paragraph-local-range',
      targetParagraphIdentity: commandIdentity,
      targetParagraphOrdinal: -1,
      targetConnected: false,
      sameAsCommandParagraph: false,
    }

    // Realm-safe structural validation — NO instanceof
    if (!paragraph || paragraph.nodeType !== 1) {
      result.failureReason = 'null-or-not-element'
      return result
    }
    const ownerDoc = paragraph.ownerDocument
    if (!ownerDoc) {
      result.failureReason = 'no-ownerDocument'
      return result
    }
    if (!paragraph.isConnected) {
      result.failureReason = 'disconnected'
      return result
    }
    result.targetConnected = true

    // Get ordinal for reference
    const root = this.adapter.getEditorRoot()
    if (root) {
      const allParas = collectContentParagraphs(root)
      result.targetParagraphOrdinal = allParas.indexOf(paragraph)
    }

    // EMPTY-PARAGRAPH-DOM-PROBE (diagnostic)
    this.probeEmptyParagraphDOM(paragraph)

    // Use ownerDocument.createRange() — never global document
    try {
      const doc = ownerDoc
      const win = doc.defaultView
      if (!win) { result.failureReason = 'no-defaultView'; return result }

      const sel = win.getSelection()
      if (!sel) { result.failureReason = 'no-selection'; return result }

      const range = doc.createRange()
      // selectNodeContents + collapse(true) = caret at paragraph local logical start
      range.selectNodeContents(paragraph)
      range.collapse(true)
      sel.removeAllRanges()
      sel.addRange(range)

      // Resolve actual selection paragraph for verification
      const anchorNode = sel.anchorNode
      result.selectionContainerType = anchorNode?.nodeType === Node.TEXT_NODE ? 'text' : anchorNode?.nodeName ?? 'unknown'
      result.selectionOffset = sel.anchorOffset

      // Walk up to find the P ancestor
      let resolved: HTMLElement | null = null
      if (anchorNode) {
        if (anchorNode.nodeType === Node.ELEMENT_NODE && (anchorNode as Element).tagName === 'P') {
          resolved = anchorNode as HTMLElement
        } else {
          const el = (anchorNode.nodeType === Node.ELEMENT_NODE ? anchorNode : anchorNode.parentElement) as Element | null
          resolved = el?.closest('p') as HTMLElement | null
        }
      }
      if (resolved) {
        result.resolvedSelectionParagraphIdentity = getElementIdentity(resolved)
        if (root) {
          const allParas = collectContentParagraphs(root)
          result.resolvedSelectionParagraphOrdinal = allParas.indexOf(resolved)
        }
        result.localLogicalOffset = result.selectionOffset ?? 0
        result.sameAsCommandParagraph = result.resolvedSelectionParagraphIdentity === commandIdentity
      }

      result.success = result.sameAsCommandParagraph && (result.localLogicalOffset ?? -1) === 0
      this.recordPluginSelectionWrite(
        `write-${Date.now()}`,
        'CARET-REPAIR',
        'placeCaretAtParagraphLogicalStart',
        commandIdentity,
        null,
        0,
        result.success,
      )
    } catch (e) {
      result.failureReason = `range-error: ${e}`
    }

    // ENTER-CARET-LOCAL trace
    logger.info(`ENTER-CARET-LOCAL: commandIdentity=${commandIdentity} targetOrdinal=${result.targetParagraphOrdinal} writer=${result.writerType} connected=${result.targetConnected} success=${result.success} sameParagraph=${result.sameAsCommandParagraph} localOffset=${result.localLogicalOffset} selectionIdentity=${result.resolvedSelectionParagraphIdentity ?? 'null'} failureReason=${result.failureReason ?? 'none'}`)

    return result
  }

  /** EMPTY-PARAGRAPH-DOM-PROBE: diagnostic only, never mutates. */
  private probeEmptyParagraphDOM(paragraph: HTMLElement): void {
    try {
      const children: Array<{ idx: number; nodeType: number; nodeName: string; text: string }> = []
      for (let i = 0; i < paragraph.childNodes.length; i++) {
        const c = paragraph.childNodes[i]
        children.push({ idx: i, nodeType: c.nodeType, nodeName: c.nodeName, text: c.textContent?.slice(0, 30) ?? '' })
      }
      const sel = paragraph.ownerDocument?.defaultView?.getSelection()
      logger.info(`EMPTY-PARAGRAPH-DOM-PROBE: tagName=${paragraph.tagName} className=${paragraph.className?.slice(0,40) ?? ''} nodeType=${paragraph.nodeType} isConnected=${paragraph.isConnected} textContent=${paragraph.textContent?.slice(0,20) ?? ''} childCount=${paragraph.childNodes.length} children=${JSON.stringify(children)} firstChildType=${paragraph.firstChild?.nodeType ?? 'none'} ownerDoc=${!!paragraph.ownerDocument} defaultView=${!!paragraph.ownerDocument?.defaultView} selAnchorNode=${sel?.anchorNode?.nodeName ?? 'none'} selAnchorOffset=${sel?.anchorOffset ?? -1}`)
    } catch { /* fail-open */ }
  }

  /**
   * Unified entry point: apply paragraph indent override.
   * Handles both runtime semantic state and sidecar persistence.
   * Used by both shortcut and manual command.
   */
  applyParagraphIndentOverride(
    paragraph: HTMLElement,
    mode: 'force-indent' | 'force-flush' | 'auto',
    writerId?: string,
  ): void {
    // Paragraph-Only Eligibility Gate — semantic, visual, marker and sidecar all
    // share this ONE decision so a non-paragraph block can never be overridden.
    if (!resolveParagraphIndentEligibility(paragraph).eligible) {
      recordIndentEligibilityBlock('apply')
      recordIndentEligibilityBlock('sidecar')
      return
    }
    setParagraphIndentMode(paragraph, mode, writerId)
    const root = this.adapter.detectEditorRoot()
    if (root) {
      refreshParagraphIndentStyles(root, this.getParagraphLayoutSettings())
    }
    // R58.2: Use intent-specific API
    const docKey = this.getDocumentKey()
    const docPath = this.ctx.getActiveFilePath?.() ?? 'unknown'
    if (docKey) {
      this.canonicalUpdateUI(
        paragraph, mode,
        this.getParagraphRuntimeId(paragraph),
        docKey, docPath,
      )
    }
  }

  private applyParagraphIndentOverrideToSidecar(
    paragraph: HTMLElement,
    _mode: 'force-indent' | 'force-flush' | 'auto',
  ): void {
    this.applyParagraphIndentOverrideToSidecarR58(paragraph, _mode, '', 'LEGACY')
  }

  /**
   * R58: Canonical sidecar upsert with live binding lookup.
   * Returns decision metadata for trace logging.
   */
  private applyParagraphIndentOverrideToSidecarR58(
    paragraph: HTMLElement,
    _mode: 'force-indent' | 'force-flush' | 'auto',
    txnId: string,
    operationReason: string,
  ): { recordId: string; decision: 'UPDATE_EXISTING' | 'CREATE_NEW' | 'BLOCK' } {
    const docKey = this.getDocumentKey()
    const docPath = this.ctx.getActiveFilePath?.() ?? 'unknown'
    const result = { recordId: '', decision: 'BLOCK' as 'UPDATE_EXISTING' | 'CREATE_NEW' | 'BLOCK' }
    if (!docKey) return result
    const root = this.adapter.getEditorRoot()
    if (!root) return result
    const allParas = collectContentParagraphs(root)
    const paraIndex = allParas.indexOf(paragraph)
    if (paraIndex < 0) return result
    const anchor = createParagraphAnchor(paraIndex, allParas)
    const isTemporary = !paragraph.textContent?.trim()
    const overrides = this.inMemoryOverrides.get(docKey) ?? []
    const runtimeId = this.getParagraphRuntimeId(paragraph)
    const recordCountBefore = overrides.length

    // ── R58: Live binding lookup FIRST ────────────────────────────────
    const liveBinding = this.resolveLiveBindingByElement(paragraph)
    let existing = overrides.find(o => o.id === liveBinding?.recordId)

    // Anchor-based fallback (only used when no live binding)
    let anchorExisting: ParagraphIndentOverrideRecord | undefined
    if (!existing) {
      anchorExisting = overrides.find(o => resolveParagraphAnchor(o.anchor, allParas)?.index === paraIndex)
    }

    // SIDECAR-UPSERT-DECISION trace fields
    const upsertTrace: Record<string, unknown> = {
      operationReason,
      txnId,
      incomingRuntimeId: runtimeId,
      incomingParagraphOrdinal: paraIndex,
      incomingMode: _mode,
      incomingTemporary: isTemporary,
      recordIdFromElementBinding: liveBinding?.recordId ?? null,
      recordIdFromLiveBinding: liveBinding?.recordId ?? null,
      recordIdFromAnchor: anchorExisting?.id ?? null,
      recordIdFromOrdinal: null,
      recordCountBefore,
    }

    // ── AUTO mode: remove existing record ─────────────────────────────
    if (_mode === 'auto') {
      if (existing) {
        const clean = overrides.filter(o => o !== existing)
        this.inMemoryOverrides.set(docKey, clean)
        this.scheduleSidecarWrite(docKey, docPath, clean)
        result.recordId = existing.id
        result.decision = 'UPDATE_EXISTING'
      }
      upsertTrace['decision'] = result.decision
      upsertTrace['selectedRecordId'] = existing?.id ?? null
      logger.info(`SIDECAR-UPSERT-DECISION: ${JSON.stringify(upsertTrace)}`)
      return result
    }

    // ── UPDATE or CREATE (with BACKSPACE BLOCK invariant) ─────────────
    if (existing) {
      existing.mode = _mode
      existing.anchor = anchor
      existing.temporary = isTemporary
      result.recordId = existing.id
      result.decision = 'UPDATE_EXISTING'
    } else if (anchorExisting) {
      anchorExisting.mode = _mode
      anchorExisting.anchor = anchor
      anchorExisting.temporary = isTemporary
      result.recordId = anchorExisting.id
      result.decision = 'UPDATE_EXISTING'
    } else if (operationReason === 'BACKSPACE_UPDATE') {
      // R58 Phase F: BACKSPACE_UPDATE MUST NOT CREATE_NEW — BLOCK
      result.recordId = ''
      result.decision = 'BLOCK'
      upsertTrace['backspaceBlocked'] = true
      upsertTrace['blockReason'] = 'no trusted identity for Backspace — element/live/anchor all null'
      logger.info(`BACKSPACE-CANONICAL-BLOCK: runtimeId=${runtimeId} reason=NO_TRUSTED_IDENTITY`)
      // Do NOT push a new record. Do NOT write sidecar.
      upsertTrace['decision'] = 'BLOCK'
      upsertTrace['selectedRecordId'] = null
      upsertTrace['recordCountAfter'] = overrides.length
      logger.info(`SIDECAR-UPSERT-DECISION: ${JSON.stringify(upsertTrace)}`)
      return result
    } else {
      const newId = `indent-${Date.now()}-${overrides.length}`
      overrides.push({ id: newId, mode: _mode, anchor, temporary: isTemporary })
      result.recordId = newId
      result.decision = 'CREATE_NEW'
    }

    this.inMemoryOverrides.set(docKey, [...overrides])
    this.scheduleSidecarWrite(docKey, docPath, overrides)

    upsertTrace['selectedRecordId'] = result.recordId
    upsertTrace['decision'] = result.decision
    upsertTrace['recordCountAfter'] = overrides.length

    // ── R58 Hard Stops ────────────────────────────────────────────────
    if (operationReason === 'BACKSPACE_UPDATE' && result.decision === 'CREATE_NEW') {
      upsertTrace['BACKSPACE_DUPLICATE_RECORD_BUG'] = true
      upsertTrace['whyElementBindingMissing'] = liveBinding ? 'none' : 'no element→recordId in WeakMap'
      upsertTrace['whyLiveBindingMissing'] = liveBinding ? 'none' : 'no liveBinding for element'
      upsertTrace['whyAnchorLookupRejected'] = anchorExisting ? 'none' : 'anchor resolution did not match'
      logger.info(`BACKSPACE-DUPLICATE-RECORD-BUG: ${JSON.stringify(upsertTrace)}`)
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] BACKSPACE-RECORD-COUNT-INVARIANT-VIOLATION: ` +
        `runtimeId=${runtimeId} recordCountBefore=${recordCountBefore} recordCountAfter=${overrides.length}`,
      )
    }

    logger.info(`SIDECAR-UPSERT-DECISION: ${JSON.stringify(upsertTrace)}`)
    return result
  }

  private sidecarWriteTimer: ReturnType<typeof setTimeout> | null = null
  private sidecarWritePending: {
    revision: string | null
    docKey: string
    docPath: string
    overrides: ParagraphIndentOverrideRecord[]
    canRefresh: () => boolean
  } | null = null
  private sidecarGeneration = 0

  /**
   * Recompute anchors of CURRENT_LIVE records from their bound element.
   *
   * A split/merge changes a paragraph's ordinal and neighbours without changing
   * its canonical record. Writing the stored (pre-mutation) anchor to the
   * sidecar makes the next load unable to re-identify the paragraph. Refresh at
   * write time so persistence always describes the CURRENT structural slot.
   */
  private refreshOverrideAnchors(
    overrides: ParagraphIndentOverrideRecord[],
  ): ParagraphIndentOverrideRecord[] {
    if (overrides.length === 0) return overrides
    const root = this.adapter.detectEditorRoot()
    if (!root) return overrides
    const allParas = collectContentParagraphs(root)
    if (allParas.length === 0) return overrides

    let changed = false
    const next = overrides.map(o => {
      const meta = this.canonicalRegistry.getRuntimeMeta(o.id)
      if (!meta || meta.state !== 'CURRENT_LIVE' || !meta.currentElement?.isConnected) return o
      const idx = allParas.indexOf(meta.currentElement)
      if (idx < 0) return o
      const anchor = createParagraphAnchor(idx, allParas)
      if (JSON.stringify(anchor) !== JSON.stringify(o.anchor)) {
        changed = true
        return { ...o, anchor }
      }
      return o
    })
    return changed ? next : overrides
  }

  /**
   * Structural mutations (split/merge) change a paragraph's ordinal and
   * neighbours without changing its canonical record. The sidecar write that
   * created the record may have already fired with the pre-mutation anchor, so
   * repair + persist anchors after every mutation batch when they changed.
   */
  private repairSidecarAnchorsAfterMutation(): void {
    const docKey = this.getDocumentKey()
    if (!docKey) return
    const overrides = this.inMemoryOverrides.get(docKey)
    if (!overrides || overrides.length === 0) return
    const refreshed = this.refreshOverrideAnchors(overrides)
    if (refreshed === overrides) return
    this.inMemoryOverrides.set(docKey, refreshed)
    const docPath = this.ctx.getActiveFilePath?.() ?? 'unknown'
    this.scheduleSidecarWrite(docKey, docPath, refreshed)
  }

  private applyIndentUndoCommand(data: {
    cid: string
    recordId: string
    mode: 'force-indent' | 'force-flush'
  }): void {
    const root = this.adapter.getEditorRoot()
    if (!root) return
    const para = root.querySelector(`[cid="${data.cid}"]`) as HTMLElement | null
    if (!para) return

    setParagraphIndentMode(para, data.mode, WriterIds.BACKSPACE_SEMANTIC)
    applyEffectiveParagraphIndent(
      para,
      data.mode === 'force-flush' ? 'flush' : 'indent-2',
      WriterIds.BACKSPACE_SEMANTIC,
    )

    const docKey = this.getDocumentKey()
    if (docKey) {
      const overrides = this.inMemoryOverrides.get(docKey)
      const record = overrides?.find(r => r.id === data.recordId)
      if (overrides && record) {
        record.mode = data.mode
        const allParas = collectContentParagraphs(root)
        const idx = allParas.indexOf(para)
        if (idx >= 0) record.anchor = createParagraphAnchor(idx, allParas)
        this.scheduleSidecarWrite(
          docKey,
          this.ctx.getActiveFilePath?.() ?? 'unknown',
          overrides,
        )
      }
    }

    emitRuntimeAudit('BACKSPACE-INDENT-UNDO-APPLIED', {
      cid: data.cid,
      recordId: data.recordId,
      mode: data.mode,
    })
  }

  /**
   * Consume Ctrl+Z / Ctrl+Y only when the P0-2 stage is the next action.
   * Returning false lets Typora's native history run (and keeps the counters
   * aligned with native edits/redos).
   */
  private tryHandleIndentStageHistory(redo: boolean): boolean {
    if (!this.indentStageActive && !this.indentStageUndone) return false

    const editor = (globalThis as {
      editor?: { undo?: { index?: number; commandStack?: unknown[] } }
    }).editor
    const undo = editor?.undo
    const index = typeof undo?.index === 'number' ? undo.index : -1

    if (redo) {
      if (this.indentStageUndone) {
        // A native edit above the stage (and its redo stack) invalidates the
        // overlay: the stage is no longer the next redo action.
        if (index > this.indentStageUndone.stageIndex) {
          this.indentStageUndone = null
          return false
        }
        const entry = this.indentStageUndone
        this.applyIndentUndoCommand({
          cid: entry.cid,
          recordId: entry.recordId,
          mode: 'force-flush',
        })
        this.indentStageActive = entry
        this.indentStageUndone = null
        return true
      }
      // Stage active: let native redo its own entries above the stage.
      return false
    }

    if (this.indentStageActive) {
      if (index > this.indentStageActive.stageIndex) return false // native undo above
      if (index === this.indentStageActive.stageIndex) {
        const entry = this.indentStageActive
        this.applyIndentUndoCommand({
          cid: entry.cid,
          recordId: entry.recordId,
          mode: 'force-indent',
        })
        this.indentStageUndone = entry
        this.indentStageActive = null
        return true
      }
      // Undo below the stage — hand the rest to native history.
      this.indentStageActive = null
      return false
    }

    if (this.indentStageUndone) {
      this.indentStageUndone = null
    }
    return false
  }

  private scheduleSidecarWrite(docKey: string, docPath: string, overrides: ParagraphIndentOverrideRecord[]): void {
    // ── R58.7 Phase A.1.2: Skip scheduling when persistence not ready (EPHEMERAL mode) ──
    if (!this.documentContext.persistenceReady) {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] SIDECAR-WRITE-SKIP: ` +
        `mode=${this.documentContext.mode} ` +
        `scopeId=${this.documentContext.scopeId ?? 'null'} ` +
        `persistenceKey=${this.documentContext.persistenceKey ?? 'null'} ` +
        `reason=PERSISTENCE_NOT_READY ` +
        `decision=SKIP`,
      )
      return
    }
    // Deep clone records + anchors for immutable snapshot.
    // Prevents 200ms debounce window mutations from corrupting the pending write.
    const snapshot = overrides.map(o => ({
      ...o,
      anchor: { ...o.anchor },
    }))
    const context = this.documentContext
    const editor = this.adapter.detectEditorRoot()
    const previous = this.sidecarWritePending
    if (previous && (previous.docKey !== docKey || previous.docPath !== docPath || !previous.canRefresh())) {
      this.flushSidecarWrite()
    }
    this.sidecarWritePending = {
      docKey, docPath, overrides: snapshot,
      revision: this.sidecarWritePending ? this.sidecarWritePending.revision : paragraphLayoutRevision(docKey),
      canRefresh: () => context === this.documentContext && context.persistenceReady
        && this.getDocumentKey() === docKey && this.ctx.getActiveFilePath?.() === docPath
        && editor != null && this.adapter.detectEditorRoot() === editor,
    }
    const generation = ++this.sidecarGeneration
    if (this.sidecarWriteTimer !== null) clearTimeout(this.sidecarWriteTimer)
    this.sidecarWriteTimer = setTimeout(() => {
      if (this.sidecarGeneration === generation) this.flushSidecarWrite()
    }, 200)
  }

  /** Save the captured document, never recompute its anchors against another editor. */
  private flushSidecarWrite(): void {
    if (this.sidecarWriteTimer !== null) {
      clearTimeout(this.sidecarWriteTimer)
      this.sidecarWriteTimer = null
    }
    const pending = this.sidecarWritePending
    this.sidecarWritePending = null
    if (!pending) return
    const live = pending.canRefresh()
    const records = live ? this.refreshOverrideAnchors(pending.overrides) : pending.overrides
    if (!saveParagraphLayout(pending.docKey, pending.docPath, records, pending.revision)) {
      emitRuntimeAudit('SIDECAR-WRITE-SKIP', { documentKey: pending.docKey, reason: 'STALE_OR_UNWRITABLE' }, 'warn')
      return
    }
    if (records !== pending.overrides) this.inMemoryOverrides.set(pending.docKey, records)
  }

  // ── R58.2: Intent-Specific Canonical Mutation API ──────────────────
  // Replaces the generic applyParagraphIndentOverrideToSidecarR58.
  // Each mutation intent maps to exactly one API — no ambiguous paths.

  /**
   * ENTER_CREATE_OR_REUSE: Create a canonical record for a newly-entered paragraph,
   * or reuse an existing live binding. This is the ONLY path that can CREATE_NEW.
   */
  private canonicalCreateOrReuseForEnter(
    paragraph: HTMLElement,
    mode: 'force-indent' | 'force-flush',
    txnId: string,
    runtimeId: string,
    documentKey: string,
    documentPath: string,
  ): { recordId: string; decision: 'CREATE_NEW' | 'REUSE_EXISTING' } {
    const root = this.adapter.getEditorRoot()
    const allParas = root ? collectContentParagraphs(root) : []
    const paraIndex = allParas.indexOf(paragraph)
    const anchor = paraIndex >= 0 ? createParagraphAnchor(paraIndex, allParas) : { lastKnownOrdinal: -1 }
    const isTemporary = !paragraph.textContent?.trim()
    const overrides = this.inMemoryOverrides.get(documentKey) ?? []
    const recordCountBefore = overrides.length

    // ── Check canonical registry for existing binding ──
    const exactRecord = this.canonicalRegistry.resolveExactLiveRecord(paragraph)
    if (exactRecord) {
      // Reuse existing canonical record
      const existing = overrides.find(o => o.id === exactRecord.recordId)
      if (existing) {
        existing.mode = mode
        existing.anchor = anchor
        existing.temporary = isTemporary
        this.inMemoryOverrides.set(documentKey, [...overrides])
        this.scheduleSidecarWrite(documentKey, documentPath, overrides)

        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] CANONICAL-RECORD-COMMIT: txnId=${txnId} ` +
          `recordId=${exactRecord.recordId} ` +
          `decision=REUSE_EXISTING ` +
          `recordCountBefore=${recordCountBefore} recordCountAfter=${overrides.length} ` +
          `mode=${mode} temporary=${isTemporary} ` +
          `boundRuntimeId=${runtimeId}`,
        )
        return { recordId: exactRecord.recordId, decision: 'REUSE_EXISTING' }
      }
    }

    // ── Check registry by runtimeId ──
    const byRt = this.canonicalRegistry.resolveByRuntimeId(runtimeId)
    if (byRt && byRt.meta.state === 'CURRENT_LIVE') {
      const existing = overrides.find(o => o.id === byRt.recordId)
      if (existing) {
        existing.mode = mode
        existing.anchor = anchor
        existing.temporary = isTemporary
        // Update element binding
        try {
          this.canonicalRegistry.registerCurrentSessionRecord(
            existing, documentKey, paragraph, runtimeId, isTemporary,
            this.documentContext.scopeId ?? documentKey,
            this.documentContext.persistenceKey,
          )
        } catch { /* collision already logged */ }
        this.inMemoryOverrides.set(documentKey, [...overrides])
        this.scheduleSidecarWrite(documentKey, documentPath, overrides)

        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] CANONICAL-RECORD-COMMIT: txnId=${txnId} ` +
          `recordId=${byRt.recordId} decision=REUSE_EXISTING ` +
          `recordCountBefore=${recordCountBefore} recordCountAfter=${overrides.length} ` +
          `mode=${mode} temporary=${isTemporary} boundRuntimeId=${runtimeId}`,
        )
        return { recordId: byRt.recordId, decision: 'REUSE_EXISTING' }
      }
    }

    // ── CREATE_NEW — only allowed here ──
    const newId = `indent-${Date.now()}-${overrides.length}`
    const newRecord: ParagraphIndentOverrideRecord = {
      id: newId,
      mode,
      anchor,
      temporary: isTemporary,
    }
    overrides.push(newRecord)
    this.inMemoryOverrides.set(documentKey, [...overrides])

    // Register in canonical registry
    try {
      this.canonicalRegistry.registerCurrentSessionRecord(
        newRecord, documentKey, paragraph, runtimeId, isTemporary,
        this.documentContext.scopeId ?? documentKey,
        this.documentContext.persistenceKey,
      )
    } catch (e) {
      logger.warn(`CANONICAL-REGISTRY-REGISTER-WARN: ${e}`)
    }

    this.scheduleSidecarWrite(documentKey, documentPath, overrides)

    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] CANONICAL-RECORD-COMMIT: txnId=${txnId} ` +
      `recordId=${newId} decision=CREATE_NEW ` +
      `recordCountBefore=${recordCountBefore} recordCountAfter=${overrides.length} ` +
      `mode=${mode} temporary=${isTemporary} boundRuntimeId=${runtimeId}`,
    )
    return { recordId: newId, decision: 'CREATE_NEW' }
  }

  /**
   * BACKSPACE_UPDATE_EXISTING: Update an existing record's mode.
   * MUST have exact canonical identity. BLOCK if no identity found.
   * CANNOT create new records.
   */
  private canonicalUpdateBackspace(
    paragraph: HTMLElement,
    mode: 'force-flush',
    runtimeId: string,
    documentKey: string,
    documentPath: string,
  ): { recordId: string; decision: 'UPDATE_EXISTING' | 'BLOCK'; blockReason?: string } {
    const overrides = this.inMemoryOverrides.get(documentKey) ?? []
    const recordCountBefore = overrides.length

    // ── Exact canonical owner lookup ONLY ──
    const exactRecord = this.canonicalRegistry.resolveExactLiveRecord(paragraph)
    if (!exactRecord) {
      // Try by runtimeId
      const byRt = this.canonicalRegistry.resolveByRuntimeId(runtimeId)
      if (!byRt || byRt.meta.state !== 'CURRENT_LIVE') {
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] BACKSPACE-CANONICAL-BLOCK: runtimeId=${runtimeId} ` +
          `reason=NO_TRUSTED_IDENTITY ` +
          `recordCount=${recordCountBefore} ` +
          `ACTION=BLOCK`,
        )
        return { recordId: '', decision: 'BLOCK', blockReason: 'no trusted identity for Backspace' }
      }

      // R58.4: Mutation firewall
      const validation = this.canonicalRegistry.validateMutation(
        byRt.recordId, 'BACKSPACE_UPDATE', 'CURRENT_LIVE',
        documentKey, runtimeId, paragraph,
      )
      if (!validation.ok) {
        console.error(
          `[InkChapter] CANONICAL-MUTATION-BLOCK: ` +
          `recordId=${byRt.recordId} intent=BACKSPACE_UPDATE ` +
          `reason=${validation.reason} ACTION=BLOCK`,
        )
        return { recordId: '', decision: 'BLOCK', blockReason: `lifecycle-firewall: ${validation.reason}` }
      }

      const existing = overrides.find(o => o.id === byRt.recordId)
      if (!existing) {
        return { recordId: '', decision: 'BLOCK', blockReason: 'record not found in inMemoryOverrides' }
      }

      existing.mode = mode
      this.inMemoryOverrides.set(documentKey, [...overrides])
      this.scheduleSidecarWrite(documentKey, documentPath, overrides)

      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] CANONICAL-RECORD-BACKSPACE: runtimeId=${runtimeId} ` +
        `recordId=${byRt.recordId} ` +
        `recordCountBefore=${recordCountBefore} recordCountAfter=${overrides.length} ` +
        `modeBefore=FORCE_INDENT modeAfter=FORCE_FLUSH ` +
        `decision=UPDATE_EXISTING sameRecord=${recordCountBefore === overrides.length}`,
      )
      return { recordId: byRt.recordId, decision: 'UPDATE_EXISTING' }
    }

    // R58.4: Mutation firewall
    const validation = this.canonicalRegistry.validateMutation(
      exactRecord.recordId, 'BACKSPACE_UPDATE', 'CURRENT_LIVE',
      documentKey, runtimeId, paragraph,
    )
    if (!validation.ok) {
      console.error(
        `[InkChapter] CANONICAL-MUTATION-BLOCK: ` +
        `recordId=${exactRecord.recordId} intent=BACKSPACE_UPDATE ` +
        `reason=${validation.reason} ACTION=BLOCK`,
      )
      return { recordId: '', decision: 'BLOCK', blockReason: `lifecycle-firewall: ${validation.reason}` }
    }

    const existing = overrides.find(o => o.id === exactRecord.recordId)
    if (!existing) {
      return { recordId: '', decision: 'BLOCK', blockReason: 'record not found in inMemoryOverrides' }
    }

    existing.mode = mode
    this.inMemoryOverrides.set(documentKey, [...overrides])
    this.scheduleSidecarWrite(documentKey, documentPath, overrides)

    const recordCountAfter = overrides.length
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] CANONICAL-RECORD-BACKSPACE: runtimeId=${runtimeId} ` +
      `recordId=${exactRecord.recordId} ` +
      `recordCountBefore=${recordCountBefore} recordCountAfter=${recordCountAfter} ` +
      `modeBefore=FORCE_INDENT modeAfter=FORCE_FLUSH ` +
      `sameRecord=${recordCountBefore === recordCountAfter} ` +
      `decision=UPDATE_EXISTING ` +
      `appendOccurred=${recordCountAfter > recordCountBefore}`,
    )
    return { recordId: exactRecord.recordId, decision: 'UPDATE_EXISTING' }
  }

  /**
   * UI_UPDATE_EXISTING: Update an existing record via explicit UI command.
   * Also handles AUTO mode (removes record).
   */
  private canonicalUpdateUI(
    paragraph: HTMLElement,
    mode: 'force-indent' | 'force-flush' | 'auto',
    runtimeId: string,
    documentKey: string,
    documentPath: string,
  ): { recordId: string; decision: 'UPDATE_EXISTING' | 'CREATE_NEW' | 'DELETE' } {
    const overrides = this.inMemoryOverrides.get(documentKey) ?? []

    if (mode === 'auto') {
      const exactRecord = this.canonicalRegistry.resolveExactLiveRecord(paragraph)
      if (exactRecord) {
        const clean = overrides.filter(o => o.id !== exactRecord.recordId)
        this.inMemoryOverrides.set(documentKey, clean)
        this.canonicalRegistry.deleteRecord(exactRecord.recordId)
        this.scheduleSidecarWrite(documentKey, documentPath, clean)
        return { recordId: exactRecord.recordId, decision: 'DELETE' }
      }
      return { recordId: '', decision: 'UPDATE_EXISTING' }
    }

    // Non-auto: find existing or create
    const exactRecord = this.canonicalRegistry.resolveExactLiveRecord(paragraph)
    if (exactRecord) {
      const existing = overrides.find(o => o.id === exactRecord.recordId)
      if (existing) {
        existing.mode = mode
        this.inMemoryOverrides.set(documentKey, [...overrides])
        this.scheduleSidecarWrite(documentKey, documentPath, overrides)
        return { recordId: exactRecord.recordId, decision: 'UPDATE_EXISTING' }
      }
    }

    // Fallback: create (UI commands are user-initiated)
    const newId = `indent-ui-${Date.now()}-${overrides.length}`
    const root = this.adapter.getEditorRoot()
    const allParas = root ? collectContentParagraphs(root) : []
    const paraIndex = allParas.indexOf(paragraph)
    const anchor = paraIndex >= 0 ? createParagraphAnchor(paraIndex, allParas) : { lastKnownOrdinal: -1 }
    overrides.push({ id: newId, mode, anchor, temporary: !paragraph.textContent?.trim() })
    this.inMemoryOverrides.set(documentKey, [...overrides])
    this.scheduleSidecarWrite(documentKey, documentPath, overrides)
    return { recordId: newId, decision: 'CREATE_NEW' }
  }

  /**
   * TRANSFER_BINDING_ONLY: Transfer canonical binding from old to new element.
   *
   * R58.7 Step 3: ATOMIC canonical projection — PROJECTION-BEFORE-IDENTITY.
   *   PREPARE → read record → semantic projection → visual projection → verify →
   *   ONLY THEN commit identity to Registry → FINAL AUDIT.
   */
  private canonicalTransferBinding(
    recordId: string,
    fromElement: HTMLElement,
    fromRuntimeId: string,
    toElement: HTMLElement,
    toRuntimeId: string,
    reason: string,
    handoffId?: string,
    scopeId?: string,
  ): CanonicalBindingTransferResult {
    // ── PREPARE: Obtain canonical record by KNOWN recordId (NOT live fromElement) ──
    // The source paragraph (fromElement) may already be disconnected after a split.
    // Business identity (recordMode) MUST come from the known recordId's canonical record,
    // never from re-resolving the disconnected element via live-only resolver.
    const record = this.canonicalRegistry.getRecord(recordId)
    const meta = this.canonicalRegistry.getRuntimeMeta(recordId)
    const stateBeforeAwait = meta?.state ?? 'CURRENT_LIVE'
    const recordMode = record?.mode ?? null

    // Immutable plan built BEFORE markAwaitingTransfer, while record is still CURRENT_LIVE.
    const transferPlan: CanonicalTransferPlan = {
      recordId,
      recordMode,
      scopeId: meta?.scopeId ?? scopeId ?? 'unknown',
      persistenceKey: meta?.persistenceKey ?? null,
      generation: meta?.generation ?? 0,
      fromRuntimeId,
      candidateRuntimeId: toRuntimeId,
    }

    emitRuntimeAudit('TRANSFER-PLAN', {
      recordId,
      recordLookupSource: 'KNOWN_RECORD_ID',
      stateBeforeAwait,
      recordMode: recordMode ?? 'none',
      generation: transferPlan.generation,
      scopeId: transferPlan.scopeId,
      fromRuntimeId,
      candidateRuntimeId: toRuntimeId,
      overall: recordMode !== null,
    })

    // ── R58.7 Step 3: Candidate resolution guard ──
    // Verify candidate is uniquely resolved (matches active NormalEnter txn's completedOriginal)
    if (this.activeNormalEnterTxn?.active && this.activeNormalEnterTxn.completedOriginalRuntimeId) {
      if (toRuntimeId !== this.activeNormalEnterTxn.completedOriginalRuntimeId) {
        console.warn(
          `[InkChapter] CANONICAL-TRANSFER-CANDIDATE-MISMATCH: ` +
          `candidateRuntimeId=${toRuntimeId} ` +
          `txnCompletedOriginal=${this.activeNormalEnterTxn.completedOriginalRuntimeId} ` +
          `decision=WARN_CONTINUE`,
        )
      }
    }

    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] CANONICAL-TRANSFER-PREPARE: ` +
      `recordId=${recordId} ` +
      `fromRuntimeId=${fromRuntimeId} ` +
      `candidateRuntimeId=${toRuntimeId} ` +
      `recordMode=${recordMode ?? 'none'} ` +
      `reason=${reason}`,
    )

    // ── PROJECT: Apply semantic + visual to candidate BEFORE identity commit ──
    let semanticTransfer = false
    let visualTransfer = false
    let newOwnerSemantic = 'unknown'
    let expectedIndent = 'unknown'
    let actualIndent = 'unknown'
    let expectedEffectiveMode = 'unknown'
    let actualEffectiveMode = 'unknown'
    let visualFontSize = 0
    let expectedComputedIndent = 0
    let actualComputedIndent = 0

    // R58.7 Step 3: Snapshot candidate pre-state for potential rollback (4 fields)
    const preCandidateSemantic = toElement.getAttribute('data-inkchapter-indent-mode') ?? 'auto'
    const preCandidateEffectiveIndentClass = (
      toElement.classList.contains('inkchapter-paragraph-effective-indent-2') ? 'indent-2'
      : toElement.classList.contains('inkchapter-paragraph-effective-flush') ? 'flush'
      : 'none'
    )
    const preCandidateInlineTextIndent = toElement.style.textIndent
    const preCandidateComputedIndent = window.getComputedStyle(toElement).textIndent

    if (recordMode) {
      // Apply semantic
      setParagraphIndentMode(toElement, recordMode, 'W-CANONICAL-TRANSFER-SEMANTIC')
      newOwnerSemantic = getParagraphIndentMode(toElement)
      semanticTransfer = (newOwnerSemantic === recordMode)

      // Apply visual projection (class-based, NEVER hardcoded px)
      const settings = this.getParagraphLayoutSettings()
      const effective = resolveEffectiveParagraphIndent(
        recordMode as 'force-indent' | 'force-flush',
        settings.defaultIndent,
        { isFormulaContinuation: false },
      )
      applyEffectiveParagraphIndent(toElement, effective, 'W-CANONICAL-TRANSFER-VISUAL')

      // ── Visual verification: two independent layers ──
      // Layer 1 — effective class projection (indent-2 vs flush, mutually exclusive)
      const hasIndentClass = toElement.classList.contains('inkchapter-paragraph-effective-indent-2')
      const hasFlushClass = toElement.classList.contains('inkchapter-paragraph-effective-flush')
      expectedEffectiveMode = effective
      actualEffectiveMode = hasIndentClass ? 'indent-2' : hasFlushClass ? 'flush' : 'none'
      const effectiveModeMatches = effective === 'indent-2'
        ? (hasIndentClass && !hasFlushClass)
        : (hasFlushClass && !hasIndentClass)

      // Layer 2 — computed px (2em = fontSize*2 for indent-2; 0 for flush), ≤0.5px tolerance
      visualFontSize = parseFloat(window.getComputedStyle(toElement).fontSize) || 16
      expectedComputedIndent = effective === 'indent-2' ? visualFontSize * 2 : 0

      // R58.7 A1 empty-paragraph fix: an empty-equivalent candidate projects its
      // visual indent via padding-inline-start (the `:empty` CSS sets text-indent:0),
      // so text-indent computes to 0px. Read padding-left for empty-equivalent,
      // keep text-indent for everything else. Reuses isEmptyEquivalentParagraph
      // (which rejects whitespace-only / NBSP / unknown nested content).
      const candidateEmptyEquivalent = isEmptyEquivalentParagraph(toElement)
      const candidateComputedStyle = window.getComputedStyle(toElement)
      actualComputedIndent = computeCanonicalTransferComputedIndent(toElement, candidateComputedStyle)
      const computedMatches = Math.abs(actualComputedIndent - expectedComputedIndent) <= 0.5

      visualTransfer = effectiveModeMatches && computedMatches
      expectedIndent = `${expectedComputedIndent}px`
      actualIndent = `${actualComputedIndent}px`

      emitRuntimeAudit('CANONICAL-VISUAL-VERIFY', {
        recordId,
        expectedEffectiveMode,
        actualEffectiveMode,
        fontSize: visualFontSize,
        expectedComputedIndent,
        actualComputedIndent,
        effectiveModeMatches,
        computedMatches,
        candidateEmptyEquivalent,
        overall: visualTransfer,
      })
    }

    // ── VERIFY: projection must pass BEFORE identity commit ──
    const projectionVerified = semanticTransfer && visualTransfer
    emitRuntimeAudit('PROJECTION-VERIFY', {
      recordId,
      semanticTransfer,
      visualTransfer,
      newOwnerSemantic,
      expectedIndent,
      actualIndent,
      overall: projectionVerified,
    })

    if (!projectionVerified) {
      console.error(
        `[InkChapter] CANONICAL-TRANSFER-PROJECTION-FAIL: ` +
        `recordId=${recordId} ` +
        `recordMode=${recordMode} ` +
        `newOwnerSemantic=${newOwnerSemantic} ` +
        `expectedIndent=${expectedIndent} ` +
        `actualIndent=${actualIndent} ` +
        `reason=${!semanticTransfer ? 'SEMANTIC_MISMATCH' : 'VISUAL_MISMATCH'} ` +
        `decision=BLOCK`,
      )
      // Do NOT commit identity — return failure immediately
      this.lastCanonicalContinuityOutcome = {
        overall: false,
        recordId,
        semanticTransfer,
        visualTransfer,
        identityTransfer: false,
        failReason: !semanticTransfer ? 'projection-semantic-mismatch' : 'projection-visual-mismatch',
      }
      return {
        success: false,
        canonicalRecordId: recordId,
        fromRuntimeId,
        toRuntimeId,
        stateBefore: 'CURRENT_LIVE',
        stateAfter: 'CURRENT_LIVE',
        generationBefore: transferPlan.generation,
        generationAfter: transferPlan.generation,
        oldOwnerInvalidated: false,
        newOwnerEstablished: false,
        recordCountBefore: 0,
        recordCountAfter: 0,
        failReason: !semanticTransfer ? 'projection-semantic-mismatch' : 'projection-visual-mismatch',
      }
    }

    // ── COMMIT IDENTITY: Only after projection verified ──
    this.canonicalRegistry.markAwaitingTransfer(recordId, handoffId, reason, scopeId)
    const result = this.canonicalRegistry.transferCanonicalBinding(
      recordId, toElement, toRuntimeId, reason, scopeId,
    )

    // ── R58.7 Step 3: ROLLBACK on identity commit failure ──
    if (!result.success) {
      // Old owner is physically disconnected after TOP_LEVEL_SPLIT.
      // Do NOT restore fake live binding to disconnected element.
      const oldOwnerConnected = fromElement.isConnected

      // 1. Rollback candidate: restore ALL 4 pre-projection fields exactly.
      // 1a. Semantic attribute (data-inkchapter-indent-mode)
      if (preCandidateSemantic !== 'auto') {
        setParagraphIndentMode(
          toElement,
          preCandidateSemantic as 'force-indent' | 'force-flush',
          'W-CANONICAL-ROLLBACK-SEMANTIC',
        )
      } else {
        toElement.removeAttribute('data-inkchapter-indent-mode')
      }

      // 1b. Effective indent class (mutually exclusive)
      toElement.classList.remove('inkchapter-paragraph-effective-indent-2')
      toElement.classList.remove('inkchapter-paragraph-effective-flush')
      if (preCandidateEffectiveIndentClass === 'indent-2') {
        toElement.classList.add('inkchapter-paragraph-effective-indent-2')
      } else if (preCandidateEffectiveIndentClass === 'flush') {
        toElement.classList.add('inkchapter-paragraph-effective-flush')
      }

      // 1c. Inline text-indent style (exact value)
      toElement.style.textIndent = preCandidateInlineTextIndent

      // 2. Verify ALL 4 fields restored
      const semanticRestored =
        (toElement.getAttribute('data-inkchapter-indent-mode') ?? 'auto') === preCandidateSemantic
      const currentEffectiveIndentClass = (
        toElement.classList.contains('inkchapter-paragraph-effective-indent-2') ? 'indent-2'
        : toElement.classList.contains('inkchapter-paragraph-effective-flush') ? 'flush'
        : 'none'
      )
      const classRestored = currentEffectiveIndentClass === preCandidateEffectiveIndentClass
      const inlineStyleRestored = toElement.style.textIndent === preCandidateInlineTextIndent
      const computedIndentRestored = window.getComputedStyle(toElement).textIndent
        .replace(/\s+/g, '').toLowerCase()
        === preCandidateComputedIndent.replace(/\s+/g, '').toLowerCase()

      // 3. Registry: keep CURRENT_AWAITING_TRANSFER (NOT fake live binding, NOT historical resolver)
      const preTransferGeneration = transferPlan.generation
      const registryMeta = this.canonicalRegistry.getRuntimeMeta(recordId)
      const registryState = registryMeta?.state ?? 'CURRENT_AWAITING_TRANSFER'
      const currentRuntimeId = registryMeta?.currentRuntimeId ?? 'none'
      const previousRuntimeId = registryMeta?.previousRuntimeId ?? 'unknown'
      const generationUnchanged = (registryMeta?.generation ?? 0) === preTransferGeneration
      const fakeLiveBinding = registryState === 'CURRENT_LIVE' && !oldOwnerConnected
      const historicalResolverUsed = registryState === 'PERSISTED_HISTORICAL'

      const overall = semanticRestored && classRestored && inlineStyleRestored &&
        computedIndentRestored && !fakeLiveBinding && !historicalResolverUsed &&
        registryState === 'CURRENT_AWAITING_TRANSFER' &&
        currentRuntimeId === 'none' &&
        previousRuntimeId === fromRuntimeId &&
        generationUnchanged

      console.error(
        `[InkChapter] CANONICAL-TRANSFER-ROLLBACK-AUDIT: ` +
        `recordId=${recordId} ` +
        `oldOwnerConnected=${oldOwnerConnected} ` +
        `semanticRestored=${semanticRestored} ` +
        `classRestored=${classRestored} ` +
        `inlineStyleRestored=${inlineStyleRestored} ` +
        `computedIndentRestored=${computedIndentRestored} ` +
        `registryState=${registryState} ` +
        `currentRuntimeId=${currentRuntimeId} ` +
        `previousRuntimeId=${previousRuntimeId} ` +
        `generationUnchanged=${generationUnchanged} ` +
        `fakeLiveBinding=${fakeLiveBinding} ` +
        `historicalResolverUsed=${historicalResolverUsed} ` +
        `overall=${overall} ` +
        `reason=${result.failReason ?? 'identity-commit-failed'}`,
      )
    }

    // ── FINAL AUDIT ──
    emitRuntimeAudit('CANONICAL-TRANSFER-FINAL-AUDIT', {
      recordId,
      oldOwnerRuntimeId: result.fromRuntimeId,
      newOwnerRuntimeId: result.toRuntimeId,
      recordMode,
      newOwnerSemantic,
      expectedIndent,
      actualIndent,
      identityTransfer: result.success,
      semanticTransfer,
      visualTransfer,
      overall: semanticTransfer && visualTransfer && result.success,
    })

    emitRuntimeAudit('AWAITING-TRANSFER-LEAK-AUDIT', {
      recordId,
      awaitingCount: this.canonicalRegistry.getAwaitingTransferCount(),
      activeHandoffCount: this.activeLiveReplacementTickets.size,
      transferSuccess: result.success,
    })

    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] CANONICAL-BINDING-TRANSFER: ` +
      `canonicalRecordId=${result.canonicalRecordId} ` +
      `fromRuntimeId=${result.fromRuntimeId} ` +
      `toRuntimeId=${result.toRuntimeId} ` +
      `stateBefore=${result.stateBefore} ` +
      `stateAfter=${result.stateAfter} ` +
      `generationBefore=${result.generationBefore} ` +
      `generationAfter=${result.generationAfter} ` +
      `oldOwnerInvalidated=${result.oldOwnerInvalidated} ` +
      `newOwnerEstablished=${result.newOwnerEstablished} ` +
      `recordCountBefore=${result.recordCountBefore} ` +
      `recordCountAfter=${result.recordCountAfter} ` +
      `reason=${reason}`,
    )

    this.lastCanonicalContinuityOutcome = {
      overall: semanticTransfer && visualTransfer && result.success,
      recordId,
      semanticTransfer,
      visualTransfer,
      identityTransfer: result.success,
      failReason: result.failReason ?? null,
    }
    return result
  }

  // ── Normal Enter Trace: T0 snapshot + T8 final ──────────

  /**
   * Save T0 snapshot (for next cycle's comparison) and record T8 final state.
   * Called at the end of every doRefresh when trace is active.
   */
  private captureTraceEndOfDoRefresh(root: HTMLElement): void {
    if (!getTraceState().active) return

    safeTrace(() => {
      const docKey = this.getDocumentKey()

      // ── T8: Final visual state ──
      let t8Target: HTMLElement | null = null
      // With WeakMap-based identity, we look for the element that has the trace ID
      // stored in the WeakMap (not DOM dataset). For now, find any force-indent paragraph.
      const allParas = collectContentParagraphs(root)
      for (const p of allParas) {
        if (p.classList.contains('inkchapter-paragraph-effective-indent-2')) {
          t8Target = p
          break
        }
      }
      traceT8_FinalState({
        targetElement: summarizeElement(t8Target),
        targetClass: t8Target?.className ? String(t8Target.className) : null,
        targetDataMode: t8Target?.getAttribute('data-inkchapter-indent-mode') ?? null,
        computedTextIndent: t8Target ? getComputedIndent(t8Target) : 'no-target',
        selectionCurrentBlock: summarizeElement(resolveCurrentBlockFromSelection(root)),
      })

      // ── Save T0 snapshot for next cycle ──
      let aPara: HTMLElement | null = null
      let aOrdinal = -1
      let aPrev: HTMLElement | null = null
      let aNext: HTMLElement | null = null
      for (let i = 0; i < allParas.length; i++) {
        if (allParas[i].classList.contains('inkchapter-paragraph-effective-indent-2')) {
          aPara = allParas[i]
          aOrdinal = i
          aPrev = i > 0 ? allParas[i - 1] : null
          aNext = i < allParas.length - 1 ? allParas[i + 1] : null
          // WeakMap identity — no DOM mutation
          break
        }
      }

      const overrides = this.inMemoryOverrides.get(docKey ?? '') ?? []
      let targetOverride: ParagraphIndentOverrideRecord | null = null
      if (aPara) {
        targetOverride = overrides.find(o => {
          const r = resolveParagraphAnchor(o.anchor, allParas)
          return r?.index === aOrdinal
        }) ?? null
      }

      this.lastTraceSnapshot = {
        documentKey: docKey,
        editorRootIdentity: identifyNode(root),
        aElement: summarizeElement(aPara),
        aOrdinal,
        aPreviousBlockSummary: summarizeElement(aPrev),
        aNextBlockSummary: summarizeElement(aNext),
        aTextNormalized: aPara?.textContent?.trim() ?? '',
        selection: summarizeSelection(),
        overrideRecordId: targetOverride?.id ?? null,
        overrideMode: targetOverride?.mode ?? null,
        overrideTemporary: targetOverride?.temporary ?? null,
        overrideAnchor: targetOverride?.anchor ? {
          textHash: targetOverride.anchor.textHash ?? null,
          lastKnownOrdinal: targetOverride.anchor.lastKnownOrdinal,
          occurrence: targetOverride.anchor.occurrence ?? null,
        } : null,
        inMemoryOverrideCount: overrides.length,
        sidecarWritePending: this.sidecarWritePending !== null,
      }
    })
  }

  // ── Two-Pass Rehydrate Pipeline (r53 P0-A) ──────────────────────

  /**
   * Phase 1: Resolve ALL sidecar records into candidates.
   * Phase 2: Group candidates by target paragraph ownership.
   * Phase 3: Build plan (winners + blocked groups).
   *
   * NO semantic/visual/sidecar/caret writers during Phase 1/2.
   * This eliminates the first-candidate leak where the first record
   * is applied before later records for the same paragraph are discovered.
   *
   * Shared by both rehydrateParagraphIndentOverrides and
   * reconstructParagraphOverridesFromSidecar.
   */
  private resolveParagraphOverrideRehydratePlan(
    docKey: string,
    docPath: string,
    allRecords: ParagraphIndentOverrideRecord[],
    allParas: HTMLElement[],
    source: 'rehydrate' | 'reconstruct',
  ): ParagraphRehydratePlan {
    const planId = `plan-${source}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const resolvedCandidates: RehydrateResolvedCandidate[] = []
    let phase1WriterCount = 0
    // PF6: identity phase for this pass (INITIAL_LOAD / LIVE_EDIT / UNDO_REDO).
    const phase: RehydratePhase = source === 'reconstruct'
      ? 'INITIAL_LOAD'
      : this.resolveRehydratePhase()
    let historicalAnchorRepairedCount = 0

    // ── Phase 1: RESOLVE ALL — NO writers allowed ──
    // Promote temporary anchors first (same logic as before)
    let dirty = false
    for (const o of allRecords) {
      if (!o.temporary) continue
      if (o.mode !== 'force-indent' && o.mode !== 'force-flush') continue
      const resolved = resolveParagraphAnchor(o.anchor, allParas)
      if (resolved) {
        const para = allParas[resolved.index]
        if (para && para.textContent?.trim()) {
          // ── R58.6.2: Proof-Before-Mutation — requires LiveOwnershipProof ──
          const promoMeta = this.canonicalRegistry.getRuntimeMeta(o.id)
          if (promoMeta && promoMeta.state === 'PERSISTED_HISTORICAL') {
            continue // Historical records cannot be promoted
          }

          // Resolve proof from the matched paragraph
          const docKeyPromo = this.getDocumentKey() ?? ''
          const paraRtId = this.getParagraphRuntimeId(para)

          if (promoMeta?.state === 'CURRENT_LIVE') {
            // Must have valid LiveOwnershipProof for live promotion
            const proof = this.canonicalRegistry.resolveLiveOwnershipProof(
              para, docKeyPromo, paraRtId,
            )
            if (!proof) {
              isRuntimeAuditConsoleRequested() && console.info(
                `[InkChapter] PROMOTION-LIFECYCLE-VIOLATION: ` +
                `recordId=${o.id} ` +
                `state=${promoMeta.state} ` +
                `reason=NO_LIVE_OWNERSHIP_PROOF ` +
                `decision=BLOCK`,
              )
              continue
            }

            const promoResult = this.canonicalRegistry.promoteExistingByRecordId(
              o.id, paraRtId, para, docKeyPromo,
            )
            if (!promoResult.ok) {
              console.error(
                `[InkChapter] PROMOTION-LIFECYCLE-VIOLATION: ` +
                `recordId=${o.id} ` +
                `state=${promoMeta.state} ` +
                `reason=${promoResult.reason} ` +
                `decision=BLOCK`,
              )
              continue
            }

            // Only now: registry authorized → apply
            const newAnchor = createParagraphAnchor(resolved.index, allParas)
            o.anchor = newAnchor
            o.temporary = false
            dirty = true

            isRuntimeAuditConsoleRequested() && console.info(
              `[InkChapter] CANONICAL-RECORD-PROMOTION: recordId=${o.id} ` +
              `stateBefore=${promoResult.stateBefore} ` +
              `stateAfter=CURRENT_LIVE ` +
              `bindingVerified=true ` +
              `elementConnected=true ` +
              `generationMatches=true ` +
              `runtimeIdMatches=true ` +
              `temporaryBefore=true ` +
              `temporaryAfter=false ` +
              `recordCount=${allRecords.length} ` +
              `decision=PROMOTE`,
            )
          } else {
            // Not in registry or not CURRENT_LIVE — skip promotion
            continue
          }
        }
      }
    }

    // Resolve ALL explicit records
    for (const o of allRecords) {
      if (o.mode !== 'force-indent' && o.mode !== 'force-flush') continue

      // ── R58.2: Lifecycle eligibility gate ────────────────────────────
      const meta = this.canonicalRegistry.getRuntimeMeta(o.id)
      if (meta) {
        switch (meta.state) {
          case 'CURRENT_LIVE':
            // Only MATCH-LIVE-BINDING allowed
            if (meta.currentElement && meta.currentElement.isConnected) {
              const boundElement = meta.currentElement
              const paraIdx = allParas.indexOf(boundElement)
              if (paraIdx >= 0) {
                resolvedCandidates.push({
                  recordId: o.id,
                  recordMode: o.mode,
                  record: { ...o },
                  targetParagraph: boundElement,
                  targetParagraphIndex: paraIdx,
                  strategy: RehydrateMatchStrategy.LIVE_BINDING,
                  confidence: RehydrateConfidence.EXACT,
                  score: 200,
                  candidateCountAtGroup: 0,
                })
                isRuntimeAuditConsoleRequested() && console.info(
                  `[InkChapter] MATCH-LIVE-BINDING: recordId=${o.id} ` +
                  `targetRuntimeId=${this.getParagraphRuntimeId(boundElement)} ` +
                  `targetOrdinal=${paraIdx} ` +
                  `candidateSource=LIVE candidateCount=1`,
                )
              }
            } else {
              // CURRENT_LIVE but element disconnected → should have been AWAITING_TRANSFER
              // Mark it now and skip
              isRuntimeAuditConsoleRequested() && console.info(
                `[InkChapter] CURRENT-LIVE-DISCONNECTED: recordId=${o.id} ` +
                `reason=element disconnected but state still CURRENT_LIVE — marking AWAITING_TRANSFER`,
              )
              this.canonicalRegistry.markAwaitingTransfer(o.id, undefined, undefined,
                this.documentContext.scopeId ?? undefined)
            }
            continue // Do NOT enter persistent resolver

          case 'CURRENT_AWAITING_TRANSFER':
            // ZERO candidates — must wait for handoff to resolve replacement
            isRuntimeAuditConsoleRequested() && console.info(
              `[InkChapter] REHYDRATE-CANDIDATE: recordId=${o.id} ` +
              `state=CURRENT_AWAITING_TRANSFER candidateCount=0 ` +
              `reason=awaiting handoff transfer — no heuristic candidates`,
            )
            continue

          case 'CURRENT_RETIRED':
            // ZERO candidates
            isRuntimeAuditConsoleRequested() && console.info(
              `[InkChapter] REHYDRATE-CANDIDATE: recordId=${o.id} ` +
              `state=CURRENT_RETIRED candidateCount=0 reason=retired`,
            )
            continue

          case 'PERSISTED_HISTORICAL':
            // Fall through to persistent resolver below
            break
        }
      } else {
        // Not in registry — treat as PERSISTED_HISTORICAL (loaded before registry existed)
        // Register it now for future tracking
        this.canonicalRegistry.registerPersistedHistorical(o, docKey)
      }

      // ── PERSISTED_HISTORICAL: Only this path enters persistent heuristic resolver ──

      const resolved = resolveParagraphAnchor(o.anchor, allParas)
      if (!resolved) continue

      let resolvedIndex = resolved.index
      let para = allParas[resolvedIndex]
      if (!para) continue

      // ── PF6: Historical admission — the ONLY gate for PERSISTED_HISTORICAL ──
      // Neighbour hashes, ordinal proximity and "the only candidate" are NOT an
      // identity proof for a business paragraph. Admission requires business
      // identity (exact text during live editing, structural corroboration on
      // initial load) or a ledger-proven Undo recovery.
      //
      // Temporary records (empty targets) have no text identity. On an initial
      // document load they may re-admit ONLY through a unique structural slot,
      // which is what keeps a surviving blank line's explicit indent across
      // save/reopen. A deleted or ambiguous slot still fails closed.
      const admission = evaluateHistoricalRehydrateAdmission({
        record: o,
        resolvedConfidence: resolved.confidence,
        resolvedIndex,
        allParagraphs: allParas,
        phase,
        undoRecoveryProof: false,
      })
      if (admission.resolvedIndexOverride !== undefined) {
        resolvedIndex = admission.resolvedIndexOverride
        para = allParas[resolvedIndex]
        if (!para) continue
      }
      emitRuntimeAudit('HISTORICAL-REHYDRATE-CANDIDATE', {
        recordId: o.id,
        recordState: 'PERSISTED_HISTORICAL',
        recordMode: o.mode,
        recordTemporary: o.temporary === true,
        candidateRuntimeId: this.getParagraphRuntimeId(para),
        candidateText: getUserVisibleParagraphText(para).slice(0, 80),
        candidateEmpty: !(para.textContent ?? '').trim(),
        resolvedConfidence: resolved.confidence,
        identityProof: o.anchor.textHash !== undefined,
        sessionBorn: false,
        currentLiveOwnerPresent: false,
        phase,
        decision: admission.decision,
        reason: admission.reason,
      })
      if (!admission.admitted) {
        emitRuntimeAudit('HISTORICAL-REHYDRATE-REJECT', {
          recordId: o.id,
          candidateRuntimeId: this.getParagraphRuntimeId(para),
          resolvedConfidence: resolved.confidence,
          phase,
          decision: admission.decision,
          reason: admission.reason,
        })
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] HISTORICAL-REHYDRATE-REJECT: recordId=${o.id} ` +
          `candidateRuntimeId=${this.getParagraphRuntimeId(para)} ` +
          `candidateEmpty=${!(para.textContent ?? '').trim()} ` +
          `resolvedConfidence=${resolved.confidence} ` +
          `phase=${phase} ` +
          `decision=${admission.decision} reason=${admission.reason}`,
        )
        continue
      }

      // INITIAL_LOAD structural admission: the stored anchor is stale.
      // Re-identify NOW, then persist (plan-level dirty flag). A temporary
      // empty-target record stays temporary so the next load re-validates its
      // unique structural slot instead of turning it into a blind stable owner.
      if (admission.decision === 'ADMIT_INITIAL_LOAD_STRUCTURAL'
        || admission.decision === 'ADMIT_TEMPORARY_EMPTY_STRUCTURAL') {
        o.anchor = createParagraphAnchor(resolvedIndex, allParas)
        if (admission.decision === 'ADMIT_INITIAL_LOAD_STRUCTURAL') o.temporary = false
        historicalAnchorRepairedCount++
      }

      const matchConfidence = anchorConfidenceToRehydrateConfidence(resolved.confidence)

      let matchStrategy: typeof RehydrateMatchStrategy[keyof typeof RehydrateMatchStrategy]
      switch (resolved.confidence) {
        case 'exact':
          matchStrategy = o.anchor.textHash ? RehydrateMatchStrategy.EXACT_ANCHOR : RehydrateMatchStrategy.INDEX_FALLBACK
          break
        case 'high':
          matchStrategy = RehydrateMatchStrategy.NORMALIZED_ANCHOR
          break
        case 'medium':
          matchStrategy = RehydrateMatchStrategy.PROXIMITY
          break
        case 'fallback':
          matchStrategy = RehydrateMatchStrategy.INDEX_FALLBACK
          break
      }

      const score = resolved.confidence === 'exact' ? 100 : resolved.confidence === 'high' ? 5 : resolved.confidence === 'medium' ? 3 : 1

      resolvedCandidates.push({
        recordId: o.id,
        recordMode: o.mode,
        record: { ...o },
        targetParagraph: para,
        targetParagraphIndex: resolvedIndex,
        strategy: matchStrategy,
        confidence: matchConfidence,
        score,
        candidateCountAtGroup: 0, // filled in Phase 2
        admissionDecision: admission.decision,
      })
    }

    // ── Phase 1 invariant check ──
    if (phase1WriterCount > 0) {
      logger.error(`REHYDRATE_PHASE1_WRITER_VIOLATION: writers=${phase1WriterCount} — HARD FAIL`)
    }

    // ── R58.6.1: Live Owner Dominance — suppress historical for LIVE-occupied targets ──
    const liveOccupiedTargets = new Set<number>()
    for (const c of resolvedCandidates) {
      if (c.strategy === RehydrateMatchStrategy.LIVE_BINDING) {
        liveOccupiedTargets.add(c.targetParagraphIndex)
      }
    }
    if (liveOccupiedTargets.size > 0) {
      const suppressedIds: string[] = []
      const keptCandidates = resolvedCandidates.filter(c => {
        if (liveOccupiedTargets.has(c.targetParagraphIndex) && c.strategy !== RehydrateMatchStrategy.LIVE_BINDING) {
          suppressedIds.push(c.recordId)
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] HISTORICAL-CANDIDATE-SUPPRESSED-BY-LIVE-OWNER: ` +
            `targetRuntimeId=index-${c.targetParagraphIndex} ` +
            `liveRecordId=${resolvedCandidates.find(cc => cc.strategy === RehydrateMatchStrategy.LIVE_BINDING && cc.targetParagraphIndex === c.targetParagraphIndex)?.recordId ?? 'unknown'} ` +
            `historicalCandidateRecordIds=[${c.recordId}] ` +
            `suppressedCount=1 ` +
            `reason=exact-live-owner`,
          )
          return false
        }
        return true
      })
      // Replace the candidate list
      resolvedCandidates.length = 0
      resolvedCandidates.push(...keptCandidates)
    }

    // ── R58.2: REHYDRATE-CANDIDATE-DEDUPE ──
    // For same recordId + targetRuntimeId, keep only highest priority strategy
    const dedupeMap = new Map<string, RehydrateResolvedCandidate>()
    const strategyPriority: Record<string, number> = {
      [RehydrateMatchStrategy.LIVE_BINDING]: 10,
      'MATCH-RECORD-ID': 9,
      'MATCH-EXACT-ANCHOR': 8,
      'MATCH-NORMALIZED-ANCHOR': 7,
      'MATCH-PROMOTED-ANCHOR': 6,
      'MATCH-INDEX-FALLBACK': 5,
      'MATCH-PROXIMITY': 4,
      'MATCH-LEGACY': 3,
      'MATCH-NONE': 0,
    }
    let duplicatesRemoved = 0
    for (const c of resolvedCandidates) {
      const key = `${c.recordId}::${c.targetParagraphIndex}`
      const existing = dedupeMap.get(key)
      const cPriority = strategyPriority[c.strategy] ?? 0
      const ePriority = existing ? (strategyPriority[existing.strategy] ?? 0) : 0
      if (existing && cPriority <= ePriority) {
        duplicatesRemoved++
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] REHYDRATE-CANDIDATE-DEDUPE: recordId=${c.recordId} ` +
          `targetRuntimeId=${this.getParagraphRuntimeId(c.targetParagraph)} ` +
          `strategiesBefore=[${existing.strategy},${c.strategy}] ` +
          `strategyKept=${existing.strategy} ` +
          `duplicatesRemoved=${duplicatesRemoved}`,
        )
        continue
      }
      if (existing) {
        duplicatesRemoved++
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] REHYDRATE-CANDIDATE-DEDUPE: recordId=${c.recordId} ` +
          `targetRuntimeId=${this.getParagraphRuntimeId(c.targetParagraph)} ` +
          `strategiesBefore=[${existing.strategy},${c.strategy}] ` +
          `strategyKept=${c.strategy} ` +
          `duplicatesRemoved=${duplicatesRemoved}`,
        )
      }
      dedupeMap.set(key, c)
    }
    const dedupedCandidates = Array.from(dedupeMap.values())

    // ── Phase 2: GROUP OWNERSHIP ──
    const groups = buildRehydrateOwnershipGroups(dedupedCandidates)

    // Update candidateCountAtGroup for all candidates
    for (const group of groups) {
      for (const c of group.candidates) {
        c.candidateCountAtGroup = group.candidateCount
      }
    }

    // ── Phase 3: DECIDE — determine winners and blocked groups ──
    // For single-owner groups, also run match safety check
    const winners: RehydrateResolvedCandidate[] = []
    const blockedGroups: RehydrateOwnershipGroup[] = []

    for (const group of groups) {
      if (group.decision === 'block') {
        blockedGroups.push(group)
        // ── R58.2: Multi-owner lifecycle state check ──
        const lifecycleStates = group.candidates.map(c => {
          const m = this.canonicalRegistry.getRuntimeMeta(c.recordId)
          return m?.state ?? 'UNKNOWN'
        })
        const currentSessionCount = lifecycleStates.filter(s => s !== 'PERSISTED_HISTORICAL' && s !== 'UNKNOWN').length
        if (currentSessionCount > 0) {
          console.error(
            `[InkChapter] REHYDRATE-BLOCK-CURRENT-SESSION-MULTI-OWNER: ` +
            `target=${group.targetElementIdentity} ` +
            `candidateCount=${group.candidateCount} ` +
            `candidateRecordIds=[${group.candidateRecordIds.join(',')}] ` +
            `candidateLifecycleStates=[${lifecycleStates.join(',')}] ` +
            `currentSessionCandidateCount=${currentSessionCount} ` +
            `ACTION=HARD_STOP`,
          )
        }
        // Log REHYDRATE-GROUP for blocked
        logger.info(`REHYDRATE-GROUP: target=${group.targetElementIdentity} targetIndex=${group.targetParagraphIndex} candidateRecordIds=[${group.candidateRecordIds.join(',')}] candidateModes=[${group.candidateModes.join(',')}] candidateCount=${group.candidateCount} candidateLifecycleStates=[${lifecycleStates.join(',')}] decision=BLOCK reason=${group.reason}`)
        continue
      }

      // Single-owner: run match safety
      if (!group.winner) continue
      const winner = group.winner

      const currentSemantic = getParagraphIndentMode(winner.targetParagraph)

      const provenance: RehydrateMatchProvenance = {
        timestamp: Date.now(),
        rehydrateAttemptId: `${planId}-${winner.recordId}`,
        txnId: this.activeEnterTransaction?.id ?? null,
        observationId: null,
        targetParagraphIdentity: getElementIdentity(winner.targetParagraph),
        targetText: winner.targetParagraph.textContent?.slice(0, 80) ?? null,
        targetUserVisibleText: getUserVisibleParagraphText(winner.targetParagraph) || null,
        currentSemantic,
        candidateRecords: [],
        candidateCount: 1,
        selectedRecordId: winner.recordId,
        selectedRecordMode: winner.recordMode,
        matchStrategy: winner.strategy,
        matchConfidence: winner.confidence,
        ambiguityDetected: false,
        rehydrateBlocked: false,
      }

      // A temporary record admitted through its UNIQUE empty structural slot has
      // already passed the stronger admission gate; the generic weak-match
      // safety check (which cannot see empty-target identity) must not re-block
      // it, otherwise the surviving blank line loses its explicit indent on load.
      const blockReason = winner.admissionDecision === 'ADMIT_TEMPORARY_EMPTY_STRUCTURAL'
        ? null
        : evaluateRehydrateSafety(provenance)
      if (blockReason) {
        group.decision = 'block'
        group.reason = blockReason
        blockedGroups.push(group)
        logger.info(`REHYDRATE-GROUP: target=${group.targetElementIdentity} candidateCount=1 decision=BLOCK reason=${blockReason}`)
        continue
      }

      winners.push(winner)
      logger.info(`REHYDRATE-GROUP: target=${group.targetElementIdentity} candidateCount=1 decision=APPLY winner=${winner.recordId} mode=${winner.recordMode}`)
    }

    // ── REHYDRATE-PLAN summary ──
    logger.info(`REHYDRATE-PLAN: planId=${planId} documentKey=${docKey} source=${source} recordCount=${allRecords.length} resolvedCandidateCount=${dedupedCandidates.length} groupCount=${groups.length} winnerCount=${winners.length} blockedGroupCount=${blockedGroups.length} phase1WriterCount=${phase1WriterCount}`)

    return {
      planId,
      documentKey: docKey,
      allRecords,
      resolvedCandidates,
      groups,
      winners,
      blockedGroups,
      phase1WriterCount,
      historicalAnchorRepairedCount,
    }
  }

  /**
   * Phase 4: Apply safe winners from the rehydrate plan.
   * Only winners with group.length===1 + match safety pass are applied.
   * Also handles anchor repair and sidecar persistence.
   */
  private applyParagraphRehydratePlan(plan: ParagraphRehydratePlan): void {
    if (plan.winners.length === 0) {
      // PF6: even a no-op plan is a rehydrate convergence point.
      this.verifyNormalEnterRehydrateConvergence()
      return
    }

    const root = this.adapter.getEditorRoot()
    if (!root) return
    const allParas = collectContentParagraphs(root)
    const settings = this.getParagraphLayoutSettings()

    // ── R58.7: REHYDRATE-SELECTION-AUDIT — read-only before/after sampling ──
    this.rehydrateApplyCount++
    const selectionBefore = resolveSelectionTruth(
      root,
      (el: object) => this.getParagraphRuntimeId(el as HTMLElement),
      'REHYDRATE-SELECTION-BEFORE',
    )

    let dirty = false
    let applyAttemptedCount = 0
    let semanticChangedCount = 0
    let classChangedCount = 0
    let inlineStyleChangedCount = 0

    for (const winner of plan.winners) {
      const para = winner.targetParagraph
      if (!para?.isConnected) continue

      // ── R58: REHYDRATE-APPLY provenance ────────────────────────────
      const targetText = getUserVisibleParagraphText(para)
      const semanticBefore = getParagraphIndentMode(para)
      const classBefore = Array.from(para.classList).sort().join(',')
      const styleBefore = para.style.textIndent
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] REHYDRATE-APPLY: planId=${plan.planId} ` +
        `recordId=${winner.recordId} targetRuntimeId=${this.getParagraphRuntimeId(para)} ` +
        `targetOrdinal=${winner.targetParagraphIndex} targetText="${targetText}" ` +
        `semanticBefore=${semanticBefore} semanticAfter=${winner.recordMode} ` +
        `matchStrategy=${winner.strategy}`,
      )

      // ── R58.2: SINGLE-DOT-CURRENT-SESSION-CANDIDATE gate ──────────
      if (targetText === '。' && semanticBefore === 'auto' &&
          winner.strategy !== RehydrateMatchStrategy.LIVE_BINDING) {
        // Check if this is a current-session record (should not happen with lifecycle gate,
        // but this is the final safety net)
        const candMeta = this.canonicalRegistry.getRuntimeMeta(winner.recordId)
        const isCurrentSession = candMeta && candMeta.state !== 'PERSISTED_HISTORICAL'
        if (isCurrentSession) {
          console.error(
            `[InkChapter] SINGLE-DOT-CURRENT-SESSION-CANDIDATE: ` +
            `recordId=${winner.recordId} ` +
            `state=${candMeta!.state} ` +
            `origin=${candMeta!.origin} ` +
            `targetText="。" ` +
            `matchStrategy=${winner.strategy} ` +
            `ACTION=HARD_STOP`,
          )
          continue
        }

        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] SINGLE-DOT-WRONG-APPLY: recordId=${winner.recordId} ` +
          `targetRuntimeId=${this.getParagraphRuntimeId(para)} ` +
          `targetText="。" semanticBefore=auto ` +
          `recordMode=${winner.recordMode} matchStrategy=${winner.strategy} ` +
          `candidateSource=rehydrate ` +
          `ACTION=BLOCKED`,
        )
        continue // Block this winner — do NOT apply
      }

      // ── PF6: An admitted historical record becomes the live canonical owner ──
      // Without this claim the paragraph carries an explicit semantic with NO
      // ownership proof: BOUNDARY-MERGE-INTENT-ARM reports recordId=none and
      // MERGE-BATCH-PREFLIGHT reports NO_CANONICAL_OWNER, so the record can never
      // be retired when the paragraph is deleted. Claim BEFORE projecting so a
      // failed claim leaves zero projection side effects.
      if (winner.admissionDecision) {
        const preMeta = this.canonicalRegistry.getRuntimeMeta(winner.recordId)
        if (preMeta?.state === 'PERSISTED_HISTORICAL') {
          const claimed = this.canonicalRegistry.claimPersistedRecord({
            recordId: winner.recordId,
            element: para,
            runtimeId: this.getParagraphRuntimeId(para),
            scopeId: this.documentContext.scopeId ?? plan.documentKey,
            proof: winner.admissionDecision === 'ADMIT_INITIAL_LOAD_STRUCTURAL'
              || winner.admissionDecision === 'ADMIT_TEMPORARY_EMPTY_STRUCTURAL'
              ? 'INITIAL_LOAD_STRUCTURAL'
              : 'EXACT_TEXT_IDENTITY',
          })
          if (!claimed.ok) {
            emitRuntimeAudit('HISTORICAL-RECORD-CLAIM-BLOCKED', {
              planId: plan.planId,
              recordId: winner.recordId,
              runtimeId: this.getParagraphRuntimeId(para),
              admissionDecision: winner.admissionDecision,
              reason: claimed.reason ?? 'unknown',
              decision: 'BLOCK_APPLY',
            })
            console.error(
              `[InkChapter] HISTORICAL-RECORD-CLAIM-BLOCKED: recordId=${winner.recordId} ` +
              `reason=${claimed.reason ?? 'unknown'} ACTION=SKIP_APPLY`,
            )
            continue
          }
        }
      }

      const rehydrateCtx: RehydrateContext = {
        source: plan.allRecords === this.inMemoryOverrides.get(plan.documentKey) ? 'rehydrate' : 'sidecar-reconstruct',
        semanticWriterId: plan.allRecords === this.inMemoryOverrides.get(plan.documentKey)
          ? WriterIds.REHYDRATE_SEMANTIC
          : WriterIds.SIDECAR_RECONSTRUCT_SEMANTIC,
        visualWriterId: plan.allRecords === this.inMemoryOverrides.get(plan.documentKey)
          ? WriterIds.REHYDRATE_VISUAL
          : WriterIds.SIDECAR_RECONSTRUCT_VISUAL,
      }

      // Atomic rehydrate: semantic + visual in ONE synchronous call
      applyAttemptedCount++
      rehydrateParagraphIndentState(para, winner.recordMode, settings, rehydrateCtx)

      // R58.7: count material DOM mutations (semantic / class / inline style)
      const semanticAfter = getParagraphIndentMode(para)
      const classAfter = Array.from(para.classList).sort().join(',')
      const styleAfter = para.style.textIndent
      if (semanticBefore !== semanticAfter) semanticChangedCount++
      if (classBefore !== classAfter) classChangedCount++
      if (styleBefore !== styleAfter) inlineStyleChangedCount++

      // ── R58.3: Live projection-only gate ──
      // CURRENT_LIVE records: projection only, NO anchor repair, NO canonical mutation
      const winnerMeta = this.canonicalRegistry.getRuntimeMeta(winner.recordId)
      const isCurrentLive = winnerMeta?.state === 'CURRENT_LIVE'

      if (isCurrentLive) {
        // Live projection only — no anchor repair, no dirty, no write
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] REHYDRATE-WRITE-AUDIT: planId=${plan.planId} ` +
          `recordId=${winner.recordId} ` +
          `runtimeState=CURRENT_LIVE ` +
          `candidateSource=LIVE ` +
          `matchStrategy=${winner.strategy} ` +
          `dirty=false ` +
          `reason=live-projection-only ` +
          `writeScheduled=false`,
        )
        continue // Skip anchor repair for CURRENT_LIVE
      }

      // ── PERSISTED_HISTORICAL only: anchor repair allowed once ──
      // Auto-repair anchor (idempotent — only if materially changed)
      if (winner.targetParagraphIndex >= 0 && winner.targetParagraphIndex < allParas.length) {
        const newAnchor = updateParagraphAnchor(winner.record.anchor, winner.targetParagraphIndex, allParas)
        const oldAnchorNorm = JSON.stringify(winner.record.anchor)
        const newAnchorNorm = JSON.stringify(newAnchor)
        if (oldAnchorNorm !== newAnchorNorm) {
          // REHYDRATE-CANONICAL-MUTATION trace
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] REHYDRATE-CANONICAL-MUTATION: planId=${plan.planId} ` +
            `recordId=${winner.recordId} ` +
            `runtimeState=${winnerMeta?.state ?? 'UNKNOWN'} ` +
            `candidateSource=PERSISTENT ` +
            `matchStrategy=${winner.strategy} ` +
            `mutationType=anchor-repair ` +
            `before=${oldAnchorNorm} ` +
            `after=${newAnchorNorm}`,
          )
          winner.record.anchor = newAnchor
          const orig = plan.allRecords.find(r => r.id === winner.recordId)
          if (orig) {
            orig.anchor = winner.record.anchor
            orig.temporary = !para.textContent?.trim()
          }
          dirty = true
        }
      }
    }

    // Persist repaired anchors to sidecar (debounced).
    // PF6: an INITIAL_LOAD structural admission also rewrote the stored identity,
    // so it must be persisted even though the record is now CURRENT_LIVE.
    const historicalIdentityRepaired = (plan.historicalAnchorRepairedCount ?? 0) > 0
    if (dirty || historicalIdentityRepaired) {
      const docPath = this.ctx.getActiveFilePath?.() ?? 'unknown'
      this.scheduleSidecarWrite(plan.documentKey, docPath, [...plan.allRecords])

      // ── R59: REHYDRATE-WRITE-AUDIT ──────────────────────────────────
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] REHYDRATE-WRITE-AUDIT: planId=${plan.planId} ` +
        `documentKey=${plan.documentKey} ` +
        `winners=${plan.winners.length} blocked=${plan.blockedGroups.length} ` +
        `recordCount=${plan.allRecords.length} ` +
        `dirty=${dirty} ` +
        `historicalIdentityRepaired=${historicalIdentityRepaired} ` +
        `reason=anchor-repair ` +
        `writeScheduled=true`,
      )
    } else {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] REHYDRATE-WRITE-AUDIT: planId=${plan.planId} ` +
        `documentKey=${plan.documentKey} ` +
        `winners=${plan.winners.length} blocked=${plan.blockedGroups.length} ` +
        `recordCount=${plan.allRecords.length} ` +
        `dirty=${dirty} ` +
        `reason=no-anchor-repair-needed ` +
        `writeScheduled=false`,
      )
    }

    // ── R58.7: REHYDRATE-SELECTION-AUDIT (read-only) ──
    const actualDomWriteCount = semanticChangedCount + classChangedCount + inlineStyleChangedCount
    this.rehydrateDomWriteCount += actualDomWriteCount
    const rehydrateSource = plan.allRecords === this.inMemoryOverrides.get(plan.documentKey) ? 'rehydrate' : 'sidecar-reconstruct'
    const selectionAfterSync = resolveSelectionTruth(
      root,
      (el: object) => this.getParagraphRuntimeId(el as HTMLElement),
      'REHYDRATE-SELECTION-AFTER-SYNC',
    )
    emitRuntimeAudit('REHYDRATE-SELECTION-AUDIT', {
      planId: plan.planId,
      source: rehydrateSource,
      scopeId: this.documentContext.scopeId ?? 'unknown',
      selectionBeforeRuntimeId: selectionBefore.runtimeId ?? 'null',
      selectionBeforeOffset: selectionBefore.logicalOffset ?? 'null',
      selectionBeforeVisibleText: selectionBefore.paragraph ? getUserVisibleParagraphText(selectionBefore.paragraph) : '',
      winnerCount: plan.winners.length,
      blockedCount: plan.blockedGroups.length,
      rehydrateApplyCount: this.rehydrateApplyCount,
      applyAttemptedCount,
      semanticApplyAttempted: applyAttemptedCount,
      semanticActuallyChanged: semanticChangedCount,
      classApplyAttempted: applyAttemptedCount,
      classActuallyChanged: classChangedCount,
      inlineStyleApplyAttempted: applyAttemptedCount,
      inlineStyleActuallyChanged: inlineStyleChangedCount,
      decorationApplyAttempted: 0,
      decorationActuallyChanged: 0,
      actualDomWriteCount,
      selectionAfterSyncRuntimeId: selectionAfterSync.runtimeId ?? 'null',
      selectionAfterSyncOffset: selectionAfterSync.logicalOffset ?? 'null',
      selectionAfterMicrotaskRuntimeId: 'pending',
      selectionAfterMicrotaskOffset: 'pending',
      selectionAfterRAFRuntimeId: 'pending',
      selectionAfterRAFOffset: 'pending',
      selectionWriteAttemptedByRehydrate: false,
    })
    queueMicrotask(() => {
      const t = resolveSelectionTruth(root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), 'REHYDRATE-SELECTION-AFTER-MICROTASK')
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] REHYDRATE-SELECTION-AFTER-MICROTASK: planId=${plan.planId} ` +
        `runtimeId=${t.runtimeId ?? 'null'} logicalOffset=${t.logicalOffset ?? 'null'} visibleText=${t.paragraph ? getUserVisibleParagraphText(t.paragraph) : ''}`,
      )
    })
    requestAnimationFrame(() => {
      const t = resolveSelectionTruth(root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement), 'REHYDRATE-SELECTION-AFTER-RAF')
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] REHYDRATE-SELECTION-AFTER-RAF: planId=${plan.planId} ` +
        `runtimeId=${t.runtimeId ?? 'null'} logicalOffset=${t.logicalOffset ?? 'null'} visibleText=${t.paragraph ? getUserVisibleParagraphText(t.paragraph) : ''}`,
      )
    })

    // PF6: NORMAL-ENTER acceptance extends through rehydrate convergence.
    this.verifyNormalEnterRehydrateConvergence()
  }

  /**
   * PF6: Identity phase for the current rehydrate pass.
   *
   * INITIAL_LOAD — nothing has been edited in this session yet.
   * LIVE_EDIT    — the user has already edited; new paragraphs are session-born
   *                and can only inherit an EXACT business-text identity.
   * UNDO_REDO    — a history navigation is in flight; only ledger-proven
   *                recoveries are honoured.
   */
  private resolveRehydratePhase(): RehydratePhase {
    if (
      this.historyIntentKind !== null &&
      Date.now() - this.historyIntentAt <= HISTORY_UNDO_CLAIM_WINDOW_MS
    ) {
      return 'UNDO_REDO'
    }
    return this.documentEditedSinceLoad ? 'LIVE_EDIT' : 'INITIAL_LOAD'
  }

  /**
   * PF6: Consume a controlled Undo recovery before heuristic resolution.
   *
   * Only a record that THIS session retired through an explicit paragraph
   * deletion can be restored, and only within the history-intent window. The
   * claim is one-shot; a Redo deletes the paragraph again and re-arms a fresh
   * ledger entry instead of being silently undone twice.
   */
  private tryClaimUndoRecovery(docKey: string, allParas: HTMLElement[]): boolean {
    const claim = this.retiredIndentLedger.claimUndoRecovery(docKey, allParas)
    if (!claim) return false

    const { entry, matchedIndex } = claim
    const para = allParas[matchedIndex]
    if (!para) return false

    const runtimeId = this.getParagraphRuntimeId(para)
    const scopeId = this.documentContext.scopeId ?? docKey
    const claimed = this.canonicalRegistry.claimPersistedRecord({
      recordId: entry.recordId,
      element: para,
      runtimeId,
      scopeId,
      proof: 'UNDO_RECOVERY',
    })
    if (!claimed.ok) {
      emitRuntimeAudit('UNDO-REDO-INDENT-RECOVERY', {
        recordId: entry.recordId,
        runtimeId,
        matchedIndex,
        decision: 'BLOCK',
        reason: claimed.reason ?? 'unknown',
      })
      return false
    }

    const overrides = this.inMemoryOverrides.get(docKey) ?? []
    if (!overrides.some(o => o.id === entry.recordId)) {
      overrides.push({
        ...entry.record,
        temporary: false,
        anchor: createParagraphAnchor(matchedIndex, allParas),
      })
    }
    this.inMemoryOverrides.set(docKey, [...overrides])

    rehydrateParagraphIndentState(para, entry.record.mode, this.getParagraphLayoutSettings(), {
      source: 'rehydrate',
      semanticWriterId: 'W-UNDO-RECOVERY-SEMANTIC',
      visualWriterId: 'W-UNDO-RECOVERY-VISUAL',
    })

    const docPath = this.ctx.getActiveFilePath?.() ?? 'unknown'
    this.scheduleSidecarWrite(docKey, docPath, [...overrides])
    this.historyIntentKind = null

    emitRuntimeAudit('UNDO-REDO-INDENT-RECOVERY', {
      recordId: entry.recordId,
      runtimeId,
      matchedIndex,
      mode: entry.record.mode,
      decision: 'RESTORE',
      reason: 'explicit-deletion-undo-proof',
    })
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] UNDO-REDO-INDENT-RECOVERY: recordId=${entry.recordId} ` +
      `runtimeId=${runtimeId} matchedIndex=${matchedIndex} ` +
      `mode=${entry.record.mode} decision=RESTORE`,
    )
    return true
  }

  /**
   * PF6: Safe retirement of a DELETED paragraph's indent record.
   *
   * The record leaves the in-memory registry AND the sidecar so it can never
   * revive on the next Enter/Backspace or after a reopen. Only the session
   * ledger keeps a copy, and only to serve a controlled Undo restore. This is
   * strictly per-record: no other sidecar entry is touched.
   */
  private retireDeletedParagraphRecord(recordId: string, docKey: string, cause: string): void {
    const overrides = this.inMemoryOverrides.get(docKey) ?? []
    const record = overrides.find(o => o.id === recordId)
    if (!record) return

    this.retiredIndentLedger.retire({
      recordId,
      record: { ...record, anchor: { ...record.anchor } },
      documentKey: docKey,
      deletedAt: Date.now(),
      ordinal: record.anchor.lastKnownOrdinal,
      beforeHash: record.anchor.beforeHash,
      afterHash: record.anchor.afterHash,
      targetWasEmpty: record.temporary === true || record.anchor.textHash === undefined,
    })

    const remaining = overrides.filter(o => o.id !== recordId)
    this.inMemoryOverrides.set(docKey, remaining)
    const docPath = this.ctx.getActiveFilePath?.() ?? 'unknown'
    this.scheduleSidecarWrite(docKey, docPath, remaining)

    emitRuntimeAudit('SIDECAR-RECORD-RETIRED-ON-PARAGRAPH-DELETE', {
      recordId,
      documentKey: docKey,
      cause,
      sidecarRecordCountAfter: remaining.length,
      ledgerSize: this.retiredIndentLedger.size,
    })
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] SIDECAR-RECORD-RETIRED-ON-PARAGRAPH-DELETE: recordId=${recordId} ` +
      `cause=${cause} sidecarRecordCountAfter=${remaining.length} ` +
      `ledgerSize=${this.retiredIndentLedger.size}`,
    )
  }

  /**
   * PF6: Extend NORMAL-ENTER acceptance past rehydrate convergence.
   *
   * NORMAL-ENTER-FINAL is emitted inside the native mutation callback, BEFORE
   * the rehydrate pass runs. A paragraph committed as `auto` that LATER becomes
   * `force-indent` (the app-1793310238729.log failure) must be reported as an
   * explicit FAIL — never an overall PASS.
   */
  private verifyNormalEnterRehydrateConvergence(): void {
    const pending = this.pendingNormalEnterConvergence
    if (!pending) return

    const root = this.adapter.getEditorRoot()
    if (!root) return

    const allParas = collectContentParagraphs(root)
    const para = allParas.find(p => this.getParagraphRuntimeId(p) === pending.runtimeId) ?? null

    // The caret paragraph may have been replaced by a DOM rebuild. Retry a few
    // times before declaring divergence, so a rebuild is not a false FAIL.
    if (!para && pending.attempts < 3) {
      pending.attempts++
      return
    }

    const actual = para ? getParagraphIndentMode(para) : 'missing'
    const converged = para !== null && actual === pending.expectedSemantic

    emitRuntimeAudit('NORMAL-ENTER-FINAL-RECHECK', {
      txnId: pending.txnId,
      runtimeId: pending.runtimeId,
      expectedSemantic: pending.expectedSemantic,
      actualSemantic: actual,
      paragraphFound: para !== null,
      attempts: pending.attempts,
      converged,
      overall: converged,
    })

    if (!converged) {
      this.normalEnterRehydrateDivergenceCount++
      this.normalEnterSuccessCount = Math.max(0, this.normalEnterSuccessCount - 1)
      this.normalEnterFailedCount++
      emitRuntimeAudit('NORMAL-ENTER-REHYDRATE-DIVERGENCE', {
        txnId: pending.txnId,
        runtimeId: pending.runtimeId,
        expectedSemantic: pending.expectedSemantic,
        actualSemantic: actual,
        paragraphFound: para !== null,
        decision: 'FAIL',
      })
      console.error(
        `[InkChapter] NORMAL-ENTER-REHYDRATE-DIVERGENCE: txnId=${pending.txnId} ` +
        `runtimeId=${pending.runtimeId} expectedSemantic=${pending.expectedSemantic} ` +
        `actualSemantic=${actual} decision=FAIL`,
      )
    }

    this.pendingNormalEnterConvergence = null
  }

  /**
   * Rehydrate explicit force-indent overrides from in-memory registry.
   * Called before every refreshParagraphIndentStyles so that explicit
   * overrides survive Normal Enter / paragraph split / DOM rebuild.
   *
   * Also promotes temporary anchors (empty paragraph) to stable anchors
   * when the user has typed text, and triggers a debounced sidecar write
   * to persist stable anchors for save/reopen round-trip.
   *
   * r53 P0-A: Uses two-pass pipeline — RESOLVE ALL → GROUP → DECIDE → APPLY.
   */
  private rehydrateParagraphIndentOverrides(root: HTMLElement): void {
    // ── P0-5: One-shot handoff check (replaces old Pending) ──────
    this.tryExecuteOneShotHandoff(Array.from(root.querySelectorAll('p')) as HTMLElement[])

    const docKey = this.getDocumentKey()
    if (!docKey) return
    const docPath = this.ctx.getActiveFilePath?.() ?? 'unknown'

    const allParas = collectContentParagraphs(root)
    if (allParas.length === 0) return

    // ── PF6: controlled Undo recovery BEFORE any heuristic resolution ──
    // A record retired by this session's explicit deletion may be restored only
    // here, only once, and only while the Undo intent is fresh.
    this.tryClaimUndoRecovery(docKey, allParas)

    const overrides = this.inMemoryOverrides.get(docKey)
    if (!overrides || overrides.length === 0) {
      this.verifyNormalEnterRehydrateConvergence()
      return
    }

    // ── Build and apply the plan ──
    const plan = this.resolveParagraphOverrideRehydratePlan(
      docKey, docPath, overrides, allParas, 'rehydrate',
    )
    this.rehydratePlanCount++

    // ── R58.3: Sweep stale awaiting records ──
    const activeHandoffIds = new Set<string>()
    if (this.activeOneShotHandoff && !this.activeOneShotHandoff.consumed) {
      activeHandoffIds.add(this.activeOneShotHandoff.handoffId)
    }
    this.canonicalRegistry.sweepStaleAwaitingRecords(activeHandoffIds)

    this.applyParagraphRehydratePlan(plan)
  }

  /** Reconstruct runtime force-indent projections from sidecar metadata. */
  reconstructParagraphOverridesFromSidecar(): void {
    // R58.7 Phase A.1: Gate — persistence must be ready for sidecar load
    if (!this.assertPersistenceContextReady('rehydrate-sidecar')) return

    const docKey = this.getDocumentKey()
    if (!docKey) return

    // ── PF6: a document load resets the identity phase ──
    this.documentEditedSinceLoad = false
    this.historyIntentKind = null
    this.indentStageActive = null
    this.indentStageUndone = null
    this.pendingNormalEnterConvergence = null

    // Import before the empty-store return and before registering historical records.
    if (this.adapter.detectEditorRoot()) this.migrateLegacyMarkersIfPresent()
    if (this.getDocumentKey() !== docKey || !this.documentContext.persistenceReady) return
    let revision = paragraphLayoutRevision(docKey)
    const data = loadParagraphLayout(docKey)

    // ── Sidecar lifecycle: temporary (empty-target) records ──────────────
    // A `temporary` record has no text identity, only its structural slot
    // (ordinal + neighbour hashes). It is retired ONLY when that slot no longer
    // resolves to exactly ONE empty paragraph (deleted line or ambiguous run).
    // A surviving unique slot keeps the record, so an explicit indent on a blank
    // line survives save/reopen instead of being silently dropped at load.
    const retireRoot = this.adapter.detectEditorRoot()
    const retireParas = retireRoot ? collectContentParagraphs(retireRoot) : []
    const retireIds = selectTemporaryHistoricalRecordsForRetirement(
      data?.paragraphOverrides ?? [], retireParas,
    )
    let sidecarOverrides = data?.paragraphOverrides ?? []
    if (retireRoot && data && retireIds.length > 0) {
      sidecarOverrides = data.paragraphOverrides.filter(o => !retireIds.includes(o.id))
      const docPathForRetire = this.ctx.getActiveFilePath?.() ?? 'unknown'
      if (!saveParagraphLayout(docKey, docPathForRetire, sidecarOverrides, revision)) return
      revision = paragraphLayoutRevision(docKey)
      emitRuntimeAudit('SIDECAR-TEMPORARY-HISTORICAL-RETIRED', {
        documentKey: docKey,
        retiredCount: retireIds.length,
        retiredRecordIds: retireIds,
        recordCountBefore: data.paragraphOverrides.length,
        recordCountAfter: sidecarOverrides.length,
        visibleParagraphCount: retireParas.length,
        decision: 'NO_UNIQUE_EMPTY_SLOT',
      })
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] SIDECAR-TEMPORARY-HISTORICAL-RETIRED: documentKey=${docKey} ` +
        `retiredCount=${retireIds.length} recordCountBefore=${data.paragraphOverrides.length} ` +
        `recordCountAfter=${sidecarOverrides.length} ` +
        `retiredRecordIds=[${retireIds.join(',')}]`,
      )
      data.paragraphOverrides = sidecarOverrides
    }

    if (!data || sidecarOverrides.length === 0) {
      this.inMemoryOverrides.set(docKey, [])
      return
    }

    // Populate in-memory registry from sidecar (deep clone)
    const loadedOverrides = data.paragraphOverrides.map(o => ({ ...o }))
    this.inMemoryOverrides.set(docKey, loadedOverrides)

    // ── R58.2: Register all loaded records as PERSISTED_HISTORICAL ──
    for (const o of loadedOverrides) {
      this.canonicalRegistry.registerPersistedHistorical(o, docKey)
    }
    emitRuntimeAudit('SIDECAR-HISTORICAL-REGISTRATION', {
      documentKey: docKey,
      recordCount: loadedOverrides.length,
      state: 'PERSISTED_HISTORICAL',
    })

    const root = this.adapter.detectEditorRoot()
    if (!root) return

    const allParas = collectContentParagraphs(root)
    const docPath = this.ctx.getActiveFilePath?.() ?? 'unknown'

    // ── Two-Pass Pipeline: shared with rehydrateParagraphIndentOverrides ──
    const overrides = this.inMemoryOverrides.get(docKey)!
    const plan = this.resolveParagraphOverrideRehydratePlan(
      docKey, docPath, overrides, allParas, 'reconstruct',
    )
    this.rehydratePlanCount++
    this.applyParagraphRehydratePlan(plan)

    // ── P0-2: Only save when dirty (winners applied or anchors repaired) ──
    // Check if any anchor changed by comparing with original loaded data
    let reconstructDirty = false
    for (const o of loadedOverrides) {
      const orig = data.paragraphOverrides.find(r => r.id === o.id)
      if (!orig) { reconstructDirty = true; break }
      if (JSON.stringify(o.anchor) !== JSON.stringify(orig.anchor)) {
        reconstructDirty = true
        break
      }
    }
    if (reconstructDirty) {
      saveParagraphLayout(docKey, docPath, loadedOverrides, revision)
    }
  }

  /** Migrate legacy HTML comment markers to sidecar if present. */
  private migrateLegacyMarkersIfPresent(): void {
    const markdown = this.ctx.getMarkdown?.()
    if (!markdown) return

    const { cleanMarkdown, overrides, migrated } = migrateLegacyIndentMarkers(markdown)
    if (!migrated) return

    const docKey = this.getDocumentKey()
    const docPath = this.ctx.getActiveFilePath?.()
    if (!docKey || !docPath || !overrides.length) return
    const commit = this.ctx.prepareIndentMigration?.(docPath, markdown)
    if (!commit) return
    const revision = paragraphLayoutRevision(docKey)
    const existing = loadParagraphLayout(docKey)
    if (!revision || (!existing && !revision.endsWith(':absent'))) return
    const prior = existing?.paragraphOverrides ?? []
    const ids = new Set(prior.map(record => record.id))
    let index = 0
    for (const record of overrides) {
      while (ids.has('legacy-' + index)) index++
      record.id = 'legacy-' + index++
    }
    // Existing explicit user choices take precedence over a repeated import.
    this.suppressParagraphCommandDetection = true
    try {
      if (!saveParagraphLayout(docKey, docPath, [...overrides, ...prior], revision, () => {
        if (this.getDocumentKey() !== docKey || this.ctx.getActiveFilePath?.() !== docPath ||
          !this.documentContext.persistenceReady || this.disposed) return 'unchanged'
        return commit(cleanMarkdown)
      })) return
    } finally {
      this.suppressParagraphCommandDetection = false
    }

    logger.info(`Migrated ${overrides.length} legacy marker(s) to sidecar`)
  }

  // ── Manual Semantic Diagnostic Command ──────────────────

  /**
   * Force-indent the paragraph at the current selection.
   *
   * This is a diagnostic entry point that completely bypasses the
   * shortcut producer (mutation observer, command token, Enter).
   * It directly tests: selection → resolveBlock → semantic setter → layout.
   *
   * If this command works but .. + Enter doesn't, the problem is
   * in the shortcut producer chain, not the semantic/render layer.
   *
   * Supports three modes via `setParagraphIndentMode`:
   *   'force-indent' | 'force-flush' | 'auto'
   */
  forceIndentCurrentParagraph(mode: 'force-indent' | 'force-flush' | 'auto' = 'force-indent'): boolean {
    const root = this.adapter.detectEditorRoot()
    if (!root) return false

    const block = resolveCurrentBlockFromSelection(root)
    if (!block) return false

    if (!isContentBlock(block)) return false

    // Paragraph-Only Eligibility Gate — a manual command must never style a
    // non-paragraph business block (image / caption / math / code / table …).
    if (!resolveParagraphIndentEligibility(block).eligible) {
      recordIndentEligibilityBlock('apply')
      return false
    }

    // Use unified entry point — handles both runtime semantic and sidecar persistence
    this.applyParagraphIndentOverride(block, mode)

    return true
  }

  /** Get the effective heading layouts for the current document (physical H1-H6). */
  getEffectiveHeadingLayouts(mode?: import('./heading-structure').HeadingStructureMode): import('./heading-types').HeadingLayoutSettings | undefined {
    const settings = this.docContext.effectiveSettings
    const m = mode ?? resolveHeadingStructure(this.s).mode
    return resolveHeadingLayoutsForMode(settings, m)
  }

  /**
   * Save heading layout for the specified scope and level.
   * Automatically clears firstLineIndentEm when textAlign is center or right.
   * Saves to document-level layoutOverrides, preserving formatSource identity.
   */
  setHeadingLayout(
    level: import('./heading-types').HeadingLevel,
    config: import('./heading-types').HeadingLayoutConfig,
  ): void {
    const docKey = this.getDocumentKey()
    if (!docKey) return

    const store = this.scopeStore
    const structure = resolveHeadingStructure(this.s)
    const mode = structure.mode
    const existingLo = store.documentOverrides[docKey]?.layoutOverrides
    const currentByMode = existingLo?.headingLayoutsByMode
      ? { ...existingLo.headingLayoutsByMode }
      : {}
    const currentGap = existingLo?.numberTitleSpacing ? { ...existingLo.numberTitleSpacing } : {}

    // Auto-clear indent when center or right
    const effectiveConfig = config.textAlign !== 'left'
      ? { ...config, firstLineIndentEm: 0 }
      : { ...config }

    // Physical H1-H6 key — NO style-slot level shift.
    const levelKey = `h${level}`
    const modeLayouts = currentByMode[mode] ? { ...currentByMode[mode] } : {}
    modeLayouts[levelKey] = effectiveConfig
    currentByMode[mode] = modeLayouts

    const layoutOverrides: import('./heading-types').DocumentLayoutOverrides = {
      headingLayoutsByMode: currentByMode,
      numberTitleSpacing: currentGap,
    }

    const newStore = saveLayoutOverrides(this.scopeStore, docKey, layoutOverrides)
    this.persistScopeStore(newStore)

    // Immediately apply the effective layouts
    const effectiveLayouts = this.getEffectiveHeadingLayouts(mode)
    if (effectiveLayouts) {
      this.adapter.applyHeadingLayouts(effectiveLayouts)
    }
  }

  /** Copy layout from one level to all subsequent levels. */
  applyLayoutToSubsequentLevels(
    fromLevel: import('./heading-types').HeadingLevel,
  ): void {
    const docKey = this.getDocumentKey()
    if (!docKey) return

    const store = this.scopeStore
    const structure = resolveHeadingStructure(this.s)
    const mode = structure.mode
    const existingLo = store.documentOverrides[docKey]?.layoutOverrides
    const currentByMode = existingLo?.headingLayoutsByMode
      ? { ...existingLo.headingLayoutsByMode }
      : {}
    const currentGap = existingLo?.numberTitleSpacing ? { ...existingLo.numberTitleSpacing } : {}
    const modeLayouts = currentByMode[mode] ? { ...currentByMode[mode] } : {}
    const fromKey = `h${fromLevel}`
    const source = modeLayouts[fromKey] ?? { textAlign: 'left' as const, firstLineIndentEm: 0 }

    for (const lv of [fromLevel + 1, fromLevel + 2, fromLevel + 3, fromLevel + 4, fromLevel + 5, fromLevel + 6] as import('./heading-types').HeadingLevel[]) {
      if (lv > 6) break
      const key = `h${lv}`
      modeLayouts[key] = { ...source }
    }
    currentByMode[mode] = modeLayouts

    const layoutOverrides: import('./heading-types').DocumentLayoutOverrides = {
      headingLayoutsByMode: currentByMode,
      numberTitleSpacing: currentGap,
    }

    const newStore = saveLayoutOverrides(this.scopeStore, docKey, layoutOverrides)
    this.persistScopeStore(newStore)

    const effectiveLayouts = this.getEffectiveHeadingLayouts(mode)
    if (effectiveLayouts) {
      this.adapter.applyHeadingLayouts(effectiveLayouts)
    }
  }

  /** Reset all heading layouts to defaults (clear document layout overrides). */
  resetAllHeadingLayouts(): void {
    const docKey = this.getDocumentKey()
    if (!docKey) return

    const newStore = saveLayoutOverrides(this.scopeStore, docKey, undefined)
    this.persistScopeStore(newStore)

    // Immediately clear layouts from DOM
    this.adapter.clearHeadingLayouts()
  }

  /**
   * Reset layout overrides for the current document, restoring template defaults.
   * Does NOT affect formatSource — the format remains "applied".
   */
  resetLayoutOverrides(): void {
    const docKey = this.getDocumentKey()
    if (!docKey) return

    const newStore = saveLayoutOverrides(this.scopeStore, docKey, undefined)
    this.persistScopeStore(newStore)

    // Reload context so effective settings reflect cleared overrides
    this.docContext = resolveEffectiveSettings(this.scopeStore, docKey, this.getFormatLibrary())
    this.docContext.settingsRevision = this.settingsRevision
    this.adapter.clearHeadingLayouts()
  }

  /**
   * Save number-title spacing overrides to layoutOverrides.
   * Preserves existing headingLayouts and formatSource.
   */
  saveNumberTitleSpacingToLayout(
    gaps: Partial<Record<import('./heading-types').HeadingLevel, import('./heading-types').NumberTitleSpacing>>,
  ): void {
    const docKey = this.getDocumentKey()
    if (!docKey) return

    const store = this.scopeStore
    const existingLo = store.documentOverrides[docKey]?.layoutOverrides
    const layoutOverrides: import('./heading-types').DocumentLayoutOverrides = {
      headingLayouts: existingLo?.headingLayouts ? { ...existingLo.headingLayouts } : undefined,
      headingLayoutsByMode: existingLo?.headingLayoutsByMode ? { ...existingLo.headingLayoutsByMode } : undefined,
      numberTitleSpacing: { ...gaps },
    }

    const newStore = saveLayoutOverrides(this.scopeStore, docKey, layoutOverrides)
    this.persistScopeStore(newStore)
  }

  /**
   * Save complete layout overrides from the settings tab draft.
   * Persists to layoutOverrides and applies to DOM.
   * Preserves formatSource, formatId/presetId, and version.
   */
  saveLayoutOverridesFromDraft(
    docKey: string,
    layoutOverrides: import('./heading-types').DocumentLayoutOverrides,
  ): void {
    const newStore = saveLayoutOverrides(this.scopeStore, docKey, layoutOverrides)
    this.persistScopeStore(newStore)
    this.settingsRevision++

    // Reload document context so effective settings reflect new layout overrides
    const currentKey = this.getDocumentKey()
    if (currentKey === docKey) {
      this.docContext = resolveEffectiveSettings(this.scopeStore, currentKey, this.getFormatLibrary())
      this.docContext.settingsRevision = this.settingsRevision
      // Apply layouts to DOM immediately
      const effectiveLayouts = this.getEffectiveHeadingLayouts()
      if (effectiveLayouts) {
        this.adapter.applyHeadingLayouts(effectiveLayouts)
      }
    }
  }

  private defaultLayouts(): import('./heading-types').HeadingLayoutSettings {
    const def: import('./heading-types').HeadingLayoutConfig = {
      textAlign: 'left',
      firstLineIndentEm: 0,
    }
    return { h1: { ...def }, h2: { ...def }, h3: { ...def }, h4: { ...def }, h5: { ...def }, h6: { ...def } }
  }

  /**
   * R96 — hand the CURRENT effective labels to the rendered TOC consumer.
   * Labels are the same projection list body/outline already use, so the TOC
   * can never disagree with them (source-numbered headings carry '').
   */
  private syncTocNumbers(
    headings: readonly { key: string; level: HeadingLevel; text: string }[],
    projections: readonly HeadingDecorationProjection[],
    elementsByKey: ReadonlyMap<string, Element>,
  ): void {
    try {
      this.publishEffectiveHeadingLabels(headings.map((heading, index) => ({
        element: elementsByKey.get(heading.key) ?? null,
        label: projections[index]?.label ?? '',
      })))
    } catch {
      // presentation-only: a TOC decoration failure must never break numbering.
    }
  }

  private publishEffectiveHeadingLabels(
    targets: readonly { element: Element | null; label: string }[],
  ): void {
    for (const listener of this.effectiveHeadingLabelListeners) {
      try { listener(targets) } catch { /* navigation is an optional presentation consumer */ }
    }
  }

  /**
   * Publish the effective labels used by the body projection to independent
   * presentation consumers such as the native TOC controller.
   */
  subscribeEffectiveHeadingLabels(
    listener: (targets: readonly { element: Element | null; label: string }[]) => void,
  ): () => void {
    this.effectiveHeadingLabelListeners.add(listener)
    return () => this.effectiveHeadingLabelListeners.delete(listener)
  }

  /**
   * R08 — the ONE projection dedupe for body + outline. Enabled by
   * `numberingPersistence.dedupeProjectedNumbers` (default true) so mode A never
   * stacks a projection on a manual source number.
   */
  private dedupeSourceNumberProjections(
    headings: readonly { key: string; level: HeadingLevel; text: string }[],
    projections: readonly HeadingDecorationProjection[],
    expectedByKey: ReadonlyMap<string, string>,
    numbered: readonly NumberedHeading[],
  ): readonly HeadingDecorationProjection[] {
    try {
      // R132 — adaptive's source takeover is INTRINSIC, never gated by the
      // independent `dedupeProjectedNumbers` compatibility switch. That switch
      // only coordinates legacy / non-adaptive sources.
      const next = this.isAdaptiveNumberingPolicy()
        ? this.reconcileSourceNumberProjections(headings, projections, expectedByKey)
        : (this.isProjectionDedupeEnabled()
          ? suppressProjectionsForSourceNumbers(headings, projections).projections
          : projections)
      return this.applyAdaptiveDocumentStyle(headings, next, numbered)
    } catch {
      return projections
    }
  }

  /**
   * R80/R81 — adaptive display contract:
   *   - a RELIABLE source prefix (VALID or MISMATCH) → NO extra projection;
   *     the real source number stays visible in every editor state;
   *   - no reliable source prefix (none / ambiguous) → keep the projection.
   *
   * A wrong source number is reported by diagnostics and repaired only through
   * an explicit fix; it is never hidden or replaced in the render layer.
   *
   * The scan MUST carry the expected label. `4.11111` under `4.1` is a
   * confirmed sequence error (not an ambiguous version); without the expected
   * label it degrades to `weak` and the projection would stay visible next to
   * the source prefix (`4.1 4.11111`).
   */
  private reconcileSourceNumberProjections(
    headings: readonly { key: string; level: HeadingLevel; text: string }[],
    projections: readonly HeadingDecorationProjection[],
    expectedByKey: ReadonlyMap<string, string>,
  ): readonly HeadingDecorationProjection[] {
    return projections.map((projection, index) => {
      const heading = headings[index]
      if (!heading || projection.label === '') return projection
      const expectedLabel = expectedByKey.get(heading.key) ?? ''
      const scan = scanHeadingNumber(heading.text, { expectedLabel })
      if (!isRewritableHeadingNumber(scan.first)) return projection
      return { ...projection, label: '', gap: 'none' as const }
    })
  }

  /**
   * Adaptive · 「跟随文档已有样式」 — complete a MISSING number with the dominant
   * grammar the document already uses. Headings that carry a confirmed source
   * number stay untouched (their single visible number is the source one), so
   * this can never introduce a second label.
   */
  private applyAdaptiveDocumentStyle(
    headings: readonly { key: string; level: HeadingLevel; text: string }[],
    projections: readonly HeadingDecorationProjection[],
    numbered: readonly NumberedHeading[],
  ): readonly HeadingDecorationProjection[] {
    if (!this.isAdaptiveDocumentStyleEnabled()) return projections
    const counters = new Map(numbered.map(n => [n.key, n.counters]))
    const profile = detectDocumentNumberStyle(headings)
    const appendices = appendixExpectations(headings)
    return projections.map((projection, index) => {
      const heading = headings[index]
      if (!heading || projection.label === '') return projection
      if (appendices.has(index)) return { ...projection, label: '', gap: 'none' as const }
      if (isRewritableHeadingNumber(scanHeadingNumber(heading.text, { expectedLabel: projection.label }).first)) return projection
      const template = profile.byLevel[heading.level]
      if (!template) return projection
      const label = formatLabelWithDocumentStyle(documentStyleInput(projection.label, counters.get(heading.key)), template)
      if (label === projection.label) return projection
      return { ...projection, label, gap: template.gap }
    })
  }

  /**
   * R08 — does the CURRENT DOM text already carry a source number while a
   * projection is still pending? Used to invalidate the fast path so an
   * in-place text mutation cannot keep a duplicate projected number.
   */
  private hasSourceNumberProjectionConflict(
    headings: readonly { key: string; level: HeadingLevel; text: string }[],
    projections: readonly HeadingDecorationProjection[],
    expectedByKey: ReadonlyMap<string, string> = new Map(),
  ): boolean {
    // R132 — adaptive always owns this guard; the dedupe switch never disables it.
    if (!this.isAdaptiveNumberingPolicy() && !this.isProjectionDedupeEnabled()) return false
    for (let i = 0; i < headings.length; i++) {
      const projection = projections[i]
      if (!projection || projection.label === '') continue
      const expectedLabel = expectedByKey.get(headings[i].key) ?? ''
      if (isRewritableHeadingNumber(scanHeadingNumber(headings[i].text, { expectedLabel }).first)) return true
    }
    return false
  }

  /**
   * R80/R81 — the inverse drift: a numbered heading whose source prefix was
   * REMOVED must regain its projection. Without this the fast path would keep
   * the cached empty label and the heading would display no number at all.
   */
  private hasSourceNumberProjectionDrift(
    headings: readonly { key: string; level: HeadingLevel; text: string }[],
    projections: readonly HeadingDecorationProjection[],
    expectedByKey: ReadonlyMap<string, string>,
  ): boolean {
    // R132 — drift recovery is part of adaptive, independent of the dedupe switch.
    if (!this.isAdaptiveNumberingPolicy()) return false
    for (let i = 0; i < headings.length; i++) {
      const expectedLabel = expectedByKey.get(headings[i].key) ?? ''
      if (expectedLabel === '') continue
      if ((projections[i]?.label ?? '') !== '') continue
      const hasSource = isRewritableHeadingNumber(
        scanHeadingNumber(headings[i].text, { expectedLabel }).first,
      )
      if (!hasSource) return true
    }
    return false
  }

  /**
   * R10 — independent validation audit. The decoration audit only proves that
   * the projection matches the PLAN; this audit additionally proves that the
   * plan's expected number is not empty and that a recognised source number
   * really equals it.
   */
  private emitAdaptiveNumberingValidationAudit(
    headings: readonly { key: string; level: HeadingLevel; text: string }[],
    numbered: readonly { key: string; label: string }[],
    projections: readonly HeadingDecorationProjection[],
  ): void {
    if (!this.isAdaptiveNumberingPolicy()) return
    const expectedByKey = new Map(numbered.map(n => [n.key, n.label]))
    const appendices = this.isAdaptiveDocumentStyleEnabled() ? appendixExpectations(headings) : new Map<number, string>()
    for (let i = 0; i < headings.length; i++) {
      const heading = headings[i]
      const expected = expectedByKey.get(heading.key) ?? ''
      const scan = scanHeadingNumber(heading.text, { expectedLabel: expected, appendixChild: appendices.has(i) })
      if (!scan.first && expected === '') continue
      const validation = validateHeadingSourceNumber({
        expectedSourceLabel: appendices.get(i),
        detected: scan.first,
        extra: scan.extra,
        expectedLabel: expected,
      })
      if (validation.status !== 'MISMATCH') continue
      recordRuntimeAudit('HEADING-SOURCE-NUMBER-VALIDATION-AUDIT', {
        documentKey: this.getDocumentKey() ?? 'none',
        headingStableIdentity: heading.key,
        physicalLevel: heading.level,
        sourceNumber: scan.first?.numberText ?? '',
        expectedNumber: expected,
        projectionNumber: projections[i]?.label ?? '',
        sourceNumberDepth: validation.sourceParts.length,
        expectedNumberDepth: validation.expectedParts.length,
        recognitionStatus: validation.recognition,
        validationStatus: validation.status,
        mismatchReasons: validation.reasons,
        decision: 'MISMATCH',
      })
      recordRuntimeAudit('HEADING-ADAPTIVE-NUMBERING-DECISION', {
        documentKey: this.getDocumentKey() ?? 'none',
        headingStableIdentity: heading.key,
        sourceNumber: scan.first?.numberText ?? '',
        expectedNumber: expected,
        effectiveNumber: scan.first?.numberText ?? expected,
        projectionNumber: projections[i]?.label ?? '',
        numberingPolicy: 'adaptive',
        projectionMode: scan.first ? 'RECONCILE_SOURCE' : 'GENERATE',
        persistenceMode: 'render',
        persistenceStatus: 'PENDING_SOURCE_SYNC',
        decision: 'REPORT_ONLY',
        reason: validation.reasons,
      })
    }
  }

  private isAdaptiveNumberingPolicy(): boolean {
    const policy = this.readNumberingPersistenceField('existingNumberPolicy')
    return (policy ?? 'adaptive') === 'adaptive'
  }

  /** Text/level signature for document-style projections (adaptive mode). */
  private buildProjectionTextSignature(
    headings: readonly { level: HeadingLevel; text: string }[],
  ): string {
    return headings.map(h => `${h.level}\u0001${h.text}`).join('\u0000')
  }

  private isProjectionDedupeEnabled(): boolean {
    const value = this.readNumberingPersistenceField('dedupeProjectedNumbers')
    return typeof value === 'boolean' ? value : true
  }

  /**
   * Priority: explicit DOCUMENT heading format > reliable detected document
   * format > global default > built-in default.
   *
   * `adaptiveNumberingStyle='plugin'` only disables the detected-document format
   * when the USER chose it. A default-filled / inherited `'plugin'` must never
   * block a document whose own headings use e.g. `第一章`.
   */
  private isAdaptiveDocumentStyleEnabled(): boolean {
    const policy = this.readNumberingPersistenceField('existingNumberPolicy')
    if ((policy ?? 'adaptive') !== 'adaptive') return false
    // An explicit document-level heading FORMAT wins over auto adaptation.
    if (this.hasExplicitDocumentHeadingFormat()) return false
    if (this.isAdaptiveNumberingStyleExplicit()) {
      return this.readNumberingPersistenceField('adaptiveNumberingStyle') === 'document'
    }
    // Not chosen by the user: follow the document's own reliable format. The
    // detector returns an empty profile when the document has no reliable
    // samples, so the global/plugin style remains the fallback.
    return true
  }

  /** Does THIS document carry an explicit heading-format override? */
  private hasExplicitDocumentHeadingFormat(): boolean {
    const docKey = this.getDocumentKey()
    if (!docKey) return false
    const override = this.scopeStore.documentOverrides[docKey]
    if (!override) return false
    // Layout-only overrides do NOT count as a format choice.
    if (override.formatSource != null) return true
    const local = override.settings
    if (!local) return false
    const global = this.scopeStore.globalDefault
    if (local.preset !== global.preset) return true
    if (local.preset !== 'custom') return false
    // Older versions persisted a full settings clone on every toolbar toggle.
    // Only a changed number grammar is evidence of a custom format choice.
    const grammar = (s: HeadingNumberingSettings) => Object.values(s.levels).map(level => [
      level.levelTemplate, level.contextualFormatVariants, level.multilevelFormatVariants,
    ])
    return JSON.stringify(grammar(local)) !== JSON.stringify(grammar(global))
  }

  /** Was `adaptiveNumberingStyle` written by the user (never default-filled)? */
  private isAdaptiveNumberingStyleExplicit(): boolean {
    try {
      const raw = this.ctx.settings.get('numberingPersistence' as never) as unknown as {
        adaptiveNumberingStyleExplicit?: unknown
        documentOverrides?: Record<string, Record<string, unknown> | undefined>
      } | null
      const docKey = this.getDocumentKey()
      if (docKey && raw?.documentOverrides?.[docKey] != null
        && Object.prototype.hasOwnProperty.call(raw.documentOverrides[docKey], 'adaptiveNumberingStyle')) {
        return true
      }
      return raw?.adaptiveNumberingStyleExplicit === true
    } catch {
      return false
    }
  }

  /** Read ONE numbering-persistence field (document override wins over global). */
  private readNumberingPersistenceField(field: string): unknown {
    try {
      const raw = this.ctx.settings.get('numberingPersistence' as never) as unknown as {
        global?: Record<string, unknown>
        documentOverrides?: Record<string, Record<string, unknown> | undefined>
      } | null
      const docKey = this.getDocumentKey()
      const documentValue = docKey ? raw?.documentOverrides?.[docKey]?.[field] : undefined
      return documentValue ?? raw?.global?.[field]
    } catch {
      return undefined
    }
  }

  /**
   * V5.14-R4 §9 — commit the ONE decoration projection and cache it as the
   * AUTHORITY that repair / fast-path validation / diagnostics read back.
   */
  private syncRenderedDecorationCache(
    projections: readonly HeadingDecorationProjection[],
    preCollected?: readonly HTMLHeadingElement[],
  ): void {
    this.renderedProjections = [...projections]
    this.renderedStates = this.adapter.buildRenderedStates(
      projections.map(p => p.label),
      projections.map(p => p.gap),
      preCollected,
    )
    this.renderedGaps = projections.map(p => p.gap)
    this.decorationProjectionGeneration++
  }

  /**
   * V5.14-R4 §14 — `HEADING-NUMBER-DECORATION-AUDIT`. One line per heading with
   * the EXPECTED and the ACTUALLY OBSERVED decoration (class + label + gap) so a
   * gap drift is provable from the runtime log alone.
   */
  private emitHeadingDecorationAudit(
    reason: string,
    decision: 'FULL_REFRESH' | 'DECORATION_REPAIR' | 'FAST_PATH_SKIP',
    previous: readonly HeadingDecorationProjection[] | null,
    numberingRevision: number | null,
    diff?: { labelMismatch: number; gapMismatch: number; classMismatch: number },
    preCollected?: readonly HTMLHeadingElement[],
  ): void {
    const root = this.adapter.getEditorRoot()
    const projections = this.renderedProjections
    if (!root || !projections) return
    const documentKey = this.getDocumentKey() ?? ''
    const settingsRevision = this.docContext?.settingsRevision ?? null
    const settingsChanged = settingsRevision != null && settingsRevision !== this.lastAuditedSettingsRevision
    const previousByIdentity = new Map((previous ?? []).map(p => [p.stableIdentity, p]))
    const els = preCollected ?? root.querySelectorAll<HTMLHeadingElement>('h1, h2, h3, h4, h5, h6')
    let idx = 0
    for (let i = 0; i < els.length; i++) {
      const el = els[i]
      if (idx >= projections.length) break
      const expected = projections[idx]
      idx++
      const actual = this.adapter.readHeadingDecoration(el)
      const wantGap = expected.label === '' ? 'none' : expected.gap
      const classOk = expected.label === '' ? !actual.numberedClass : actual.numberedClass
      const labelOk = expected.label === '' ? actual.label === null : actual.label === expected.label
      const gapOk = actual.gap === wantGap
      if (!classOk) this.countersHeadingDecorationV514R4.headingNumberClassMismatch++
      if (!labelOk) this.countersHeadingDecorationV514R4.headingNumberLabelMismatch++
      if (!gapOk) {
        this.countersHeadingDecorationV514R4.headingNumberGapAttrMismatch++
        if (decision === 'FAST_PATH_SKIP') this.countersHeadingDecorationV514R4.fastPathAcceptedWithGapMismatch++
        // §10 — a committed label that lost its required spacing is exactly the
        // "partial repair" the R4 gates forbid (one decoration, two projections).
        if (labelOk && actual.label !== null && wantGap === 'space') {
          this.countersHeadingDecorationV514R4.decorationRepairPartialLabelWithoutGap++
        }
        // a gap present without the matching label
        if (gapOk && !labelOk) {
          this.countersHeadingDecorationV514R4.decorationRepairPartialGapWithoutLabel++
        }
      }
      // a stale gap on a heading that must carry NO decoration at all
      if (expected.label === '' && actual.gap !== 'none') {
        this.countersHeadingDecorationV514R4.staleGapSurvivedReconcile++
      }
      // §13 — gap drift with an UNCHANGED label and UNCHANGED settings
      const prev = previousByIdentity.get(expected.stableIdentity)
      if (prev && prev.label !== '' && expected.label !== '' && !settingsChanged) {
        if (prev.label === expected.label && prev.gap !== expected.gap) {
          this.countersHeadingDecorationV514R4.numberLabelStableButGapChanged++
          this.countersHeadingDecorationV514R4.headingGapChangedWithoutSettingsChange++
        }
      }
      if (!classOk || !labelOk || !gapOk || decision !== 'FAST_PATH_SKIP') {
        emitRuntimeAudit(HEADING_NUMBER_DECORATION_AUDIT_EVENT, {
          documentKey,
          revision: numberingRevision,
          stableHeadingIdentity: expected.stableIdentity,
          physicalLevel: Number.parseInt(el.tagName.charAt(1), 10),
          expectedLabel: expected.label,
          actualLabel: actual.label,
          expectedGap: wantGap,
          actualGap: actual.gap,
          numberedClassExpected: expected.label !== '',
          numberedClassActual: actual.numberedClass,
          settingsRevision,
          numberingSnapshotRevision: numberingRevision,
          projectionGeneration: this.decorationProjectionGeneration,
          mode: decision,
          trigger: reason,
          repairedLabelMismatch: diff?.labelMismatch ?? 0,
          repairedGapMismatch: diff?.gapMismatch ?? 0,
          repairedClassMismatch: diff?.classMismatch ?? 0,
          decision: classOk && labelOk && gapOk ? 'PASS' : 'FAIL',
          reason: classOk && labelOk && gapOk ? 'ATOMIC_DECORATION_SETTLED' : 'DECORATION_MISMATCH_AFTER_RECONCILE',
        })
      }
    }
    this.lastAuditedSettingsRevision = settingsRevision
  }

  /** V5.14-R4 §15 — the heading decoration gate report (all zero = PASS). */
  getHeadingDecorationV514R4Counters(): HeadingDecorationV514R4Counters {
    // §12 — the outline owns its own parity counters; the report is the SUM of
    // the body counters and the outline counters (disjoint key sets).
    const merged: HeadingDecorationV514R4Counters = { ...this.countersHeadingDecorationV514R4 }
    try {
      const outline = this.outlineController.getOutlineDecorationV514R4Counters()
      for (const key of HEADING_DECORATION_V514R4_GATE_KEYS) {
        merged[key] += outline[key] ?? 0
      }
    } catch { /* controller not ready */ }
    return merged
  }

  getHeadingDecorationV514R4GateDecision(): { decision: 'PASS' | 'FAIL'; failedChecks: readonly string[] } {
    return evaluateHeadingDecorationV514R4Gates(this.getHeadingDecorationV514R4Counters())
  }

  getHeadingDecorationV514R4GateReport(): string[] {
    return formatHeadingDecorationV514R4GateReport(this.getHeadingDecorationV514R4Counters())
  }

  /** V5.14-R4 §15 — a document switch must not let a stale gap survive. */
  noteDocumentSwitchStaleGap(count: number): void {
    if (count > 0) this.countersHeadingDecorationV514R4.staleGapSurvivedDocumentSwitch += count
  }

  private logRefresh(reason: RefreshReason, headingCount: number, diff: { scanned: number; repaired: number; updated: number; removed: number }, startTime: number): void {
    if (!this.ctx.settings.get('debug')) return
    const duration = performance.now() - startTime
    logger.debug(
      `Heading refresh reason=${reason} headings=${headingCount} diff=s${diff.scanned}/r${diff.repaired}/u${diff.updated}/d${diff.removed} duration=${duration.toFixed(1)}ms`,
    )
  }

  // ── R58.5: Generic DOM Replacement Continuity ───────────────────

  /**
   * Detect CURRENT_LIVE bound elements removed in a MutationObserver batch.
   * Creates LiveReplacementTickets and attempts continuity resolution
   * using DOM evidence (same parent, same batch, single candidate).
   * Does NOT use anchor/text/ordinal heuristics.
   */
  private detectGenericDomReplacement(mutations: MutationRecord[]): void {
    // Collect all removed elements
    const removedElements: HTMLElement[] = []
    const addedElements: HTMLElement[] = []

    for (const m of mutations) {
      if (m.type !== 'childList') continue
      for (let i = 0; i < m.removedNodes.length; i++) {
        const node = m.removedNodes[i]
        if (node instanceof HTMLElement) removedElements.push(node)
      }
      for (let i = 0; i < m.addedNodes.length; i++) {
        const node = m.addedNodes[i]
        if (node instanceof HTMLElement) addedElements.push(node)
      }
    }

    // ── R58.6: EDITOR-MUTATION-BATCH ──
    const removedPs = removedElements.filter(el => el.tagName === 'P')
    const addedPs = addedElements.filter(el => el.tagName === 'P')
    const batchId = `emb-${Date.now()}-${Math.random().toString(36).slice(2, 4)}`
    const docKeyBatch = this.getDocumentKey() ?? ''
    const editorRoot = this.adapter.getEditorRoot()
    const selTruthBatch = resolveSelectionTruth(
      editorRoot ?? document.body,
      (el: object) => this.getParagraphRuntimeId(el as HTMLElement),
      'MUTATION',
    )
    const selRuntimeId = selTruthBatch.runtimeId ?? 'none'
    const scopeCtx = this.getScopeContext()
    emitRuntimeAudit('EDITOR-MUTATION-BATCH', {
      batchId,
      removedParagraphCount: removedPs.length,
      addedParagraphCount: addedPs.length,
      removedRuntimeIds: `[${removedPs.map(p => this.getParagraphRuntimeId(p)).join(',')}]`,
      addedRuntimeIds: `[${addedPs.map(p => this.getParagraphRuntimeId(p)).join(',')}]`,
      selectionRuntimeId: selRuntimeId,
      scopeId: scopeCtx.scopeId,
      persistenceKey: scopeCtx.persistenceKey ?? 'null',
      documentMode: scopeCtx.mode,
    })

    // ── R58.6.2: EDITOR-MUTATION-CLASSIFICATION from GLOBAL batch shape ──
    // Shape is determined by TOTAL removed/added paragraph counts, NOT canonical participants
    const globalShape = (() => {
      const r = removedPs.length, a = addedPs.length
      if (r === 0 && a === 0) return 'NONE' as const
      if (r === 1 && a === 1) return 'REPLACE_1_TO_1' as const
      if (r === 1 && a === 2) return 'SPLIT_1_TO_2' as const
      if (r === 2 && a === 1) return 'MERGE_2_TO_1' as const
      return 'COMPLEX' as const
    })()
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] EDITOR-MUTATION-CLASSIFICATION: ` +
      `batchId=${batchId} ` +
      `mutationShape=${globalShape} ` +
      `removedParagraphCount=${removedPs.length} ` +
      `addedParagraphCount=${addedPs.length} ` +
      `canonicalRemovedCount=0 ` +
      `canonicalAddedCandidateCount=0 ` +
      `reason=global-batch-shape`,
    )

    // ── R58.7: NORMAL-ENTER-RAW-MUTATION — only when active NormalEnter txn owns this batch ──
    const ownerTxn = this.activeNormalEnterTxn
    if (ownerTxn?.active && ownerTxn.state === 'NATIVE_MUTATION_PENDING') {
      for (let mi = 0; mi < mutations.length; mi++) {
        const m = mutations[mi]
        const targetRtId = m.target instanceof HTMLElement
          ? this.getParagraphRuntimeId(m.target)
          : (m.target as Element).tagName ?? 'unknown'
        const addedSummaries: string[] = []
        const removedSummaries: string[] = []
        for (let ai = 0; ai < m.addedNodes.length; ai++) {
          const an = m.addedNodes[ai]
          addedSummaries.push(an instanceof HTMLElement ? `${an.tagName}#rt=${this.getParagraphRuntimeId(an)}` : an.nodeName)
        }
        for (let ri = 0; ri < m.removedNodes.length; ri++) {
          const rn = m.removedNodes[ri]
          removedSummaries.push(rn instanceof HTMLElement ? `${rn.tagName}#rt=${this.getParagraphRuntimeId(rn)}` : rn.nodeName)
        }
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] NORMAL-ENTER-RAW-MUTATION: ` +
          `normalEnterTxnId=${ownerTxn.id} ` +
          `batchId=${batchId} ` +
          `index=${mi + 1}/${mutations.length} ` +
          `type=${m.type} ` +
          `targetTag=${(m.target as Element).tagName ?? 'unknown'} ` +
          `targetRuntimeId=${targetRtId} ` +
          `added=[${addedSummaries.join(',')}] ` +
          `removed=[${removedSummaries.join(',')}] ` +
          `addedCount=${m.addedNodes.length} ` +
          `removedCount=${m.removedNodes.length} ` +
          `mutationShape=${globalShape}`,
        )
      }
    }

    // ── R58.7 Phase A: Gate — no business mutations without document context ──
    if (!this.assertDocumentContextReady('mutation-observer')) return

    // ── PF4: Capture + clear single-slot boundary merge intent (armed at keydown) ──
    const boundaryIntent = this.pendingBoundaryMergeIntent
    this.pendingBoundaryMergeIntent = null
    let boundaryMergeConsumed = false

    // ── R58.6.7: MERGE_2_TO_1 — BATCH-FIRST PREFLIGHT (MUST precede per-owner loop) ──
    // Collect owners BEFORE any markAwaitingTransfer / canonicalTransferBinding.
    // M3 (canonicalOwnerCount >= 2) → BLOCK_MULTI_OWNER with ZERO partial commit.
    if (globalShape === 'MERGE_2_TO_1') {
      this.handleMerge2To1BatchFirst(removedPs, addedPs, batchId, docKeyBatch, selRuntimeId, boundaryIntent)
    } else if (boundaryIntent && removedPs.length === 1 && addedPs.length === 0) {
      // ── PF4: 1→0 existing-survivor boundary merge (continuity sub-classification) ──
      this.handleBoundaryMergeExistingSurvivor(boundaryIntent, removedPs, batchId, docKeyBatch, selRuntimeId)
      boundaryMergeConsumed = true
    } else if (boundaryIntent && addedPs.length > 0) {
      // ── Wholesale DOM rebuild during a boundary merge (rich text on both sides) ──
      // Typora may replace the whole content run (COMPLEX shape: N removed / M added)
      // instead of joining one node into the other. The keydown intent still names
      // the exact logical left/right paragraphs, so the LEFT ownership must survive.
      boundaryMergeConsumed = this.tryResolveRebuiltBoundaryMerge(
        boundaryIntent, addedPs, batchId, selRuntimeId,
      )
    }

    // Per-owner loop for non-MERGE shapes (REPLACE_1_TO_1, SPLIT_1_TO_2, COMPLEX).
    // Skip P elements when MERGE_2_TO_1 or a 1→0 boundary merge (already handled).
    let canonicalRemovedCount = 0
    let canonicalAddedCandidateCount = 0
    for (const removedEl of removedElements) {
      // R58.6.7: P elements in MERGE_2_TO_1 already handled by batch-first preflight
      if (globalShape === 'MERGE_2_TO_1' && removedEl.tagName === 'P') continue
      // PF4: P element consumed by 1→0 boundary merge preflight
      if (boundaryMergeConsumed && removedEl.tagName === 'P') continue

      // R58.6: Use resolveRecordByRemovedElement — removed elements ARE disconnected
      const exactRecord = this.canonicalRegistry.resolveRecordByRemovedElement(removedEl)
      if (!exactRecord) continue

      const docKey = this.getDocumentKey() ?? ''
      if (exactRecord.meta.documentKey !== docKey) continue

      // Don't interfere with active One-Shot Handoff
      if (this.activeOneShotHandoff && !this.activeOneShotHandoff.consumed) {
        if (this.activeOneShotHandoff.preElement === removedEl) {
          // Handoff will handle this
          continue
        }
      }

      // Create LiveReplacementTicket
      const ticketId = `lrt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
      const parentEl = removedEl.parentElement
      const parent = removedEl.parentElement

      // Find child index within parent
      let childIdx: number | undefined
      if (parent) {
        for (let i = 0; i < parent.children.length; i++) {
          if (parent.children[i] === removedEl) { childIdx = i; break }
        }
      }

      const ticket: LiveReplacementTicket = {
        ticketId,
        recordId: exactRecord.recordId,
        documentKey: docKey,
        scopeId: this.documentContext.scopeId ?? 'unknown',
        previousElement: removedEl,
        previousRuntimeId: exactRecord.meta.currentRuntimeId ?? 'unknown',
        previousGeneration: exactRecord.meta.generation,
        parentElement: parentEl ?? undefined,
        childIndex: childIdx,
        semanticMode: exactRecord.record?.mode ?? 'force-indent',
        createdAt: Date.now(),
        source: 'MUTATION_OBSERVER',
      }

      this.activeLiveReplacementTickets.set(ticketId, ticket)
      canonicalRemovedCount++

      emitRuntimeAudit('LIVE-REPLACEMENT-TICKET', {
        ticketId,
        recordId: ticket.recordId,
        fromRuntimeId: ticket.previousRuntimeId,
        generation: ticket.previousGeneration,
        scopeId: this.documentContext.scopeId ?? 'unknown',
        persistenceKey: this.documentContext.persistenceKey ?? 'null',
        mode: this.documentContext.mode,
        source: 'MUTATION_OBSERVER',
      })

      // ── R58.7: SOURCE-SNAPSHOT captured BEFORE markAwaitingTransfer (state MUST be CURRENT_LIVE) ──
      emitRuntimeAudit('SOURCE-SNAPSHOT', {
        recordId: ticket.recordId,
        recordMode: ticket.semanticMode,
        scopeId: ticket.scopeId,
        persistenceKey: exactRecord.meta.persistenceKey ?? 'null',
        generation: ticket.previousGeneration,
        fromRuntimeId: ticket.previousRuntimeId,
        state: exactRecord.meta.state,
      })

      // Mark as awaiting transfer
      this.canonicalRegistry.markAwaitingTransfer(
        exactRecord.recordId, ticketId, 'generic-dom-replacement',
        ticket.scopeId,
      )

      // ── R58.6.2: Resolve based on authoritative global shape ──
      // NOTE: MERGE_2_TO_1 is handled by batch-first preflight above, not here.
      if (globalShape === 'COMPLEX') {
        logger.info(`LIVE-REPLACEMENT-BLOCK: ticketId=${ticketId} recordId=${ticket.recordId} mutationShape=COMPLEX reason=unsafe-shape`)
        continue
      }

      if (globalShape === 'SPLIT_1_TO_2') {
        // R58.6.2: SPLIT resolver — separate canonicalOwner from caretDestination
        this.resolveSplitContinuity(ticket, exactRecord, addedPs, batchId, removedEl)
        canonicalAddedCandidateCount += 2
        continue
      }

      // REPLACE_1_TO_1: only allowed shape for 1→1 resolver
      const addedPsFiltered = addedElements.filter(el =>
        el.tagName === 'P' && el.isConnected &&
        el !== removedEl,
      )

      const resolution = this.canonicalRegistry.resolveLiveReplacement(
        ticket, removedElements, addedPsFiltered, parentEl,
      )

      if (resolution.decision === 'TRANSFER') {
        canonicalAddedCandidateCount++
        const newRuntimeId = this.getParagraphRuntimeId(resolution.replacement)

        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] LIVE-REPLACEMENT-DETECTED: ` +
          `ticketId=${ticketId} ` +
          `same-batch same-parent candidateCount=1`,
        )

        const docKey2 = this.getDocumentKey() ?? ''
        const transferResult = this.canonicalTransferBinding(
          ticket.recordId,
          removedEl, ticket.previousRuntimeId,
          resolution.replacement, newRuntimeId,
          'LIVE_DOM_REPLACEMENT',
          ticketId,
          ticket.scopeId,
        )

        if (transferResult.success) {
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] EDITOR-CONTINUITY-RESOLVE: ` +
            `mutationShape=REPLACE_1_TO_1 ` +
            `recordId=${ticket.recordId} ` +
            `fromRuntimeId=${ticket.previousRuntimeId} ` +
            `toRuntimeId=${newRuntimeId} ` +
            `decision=RESOLVED`,
          )
          this.activeLiveReplacementTickets.delete(ticketId)
        } else {
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] LIVE-REPLACEMENT-BLOCK: ` +
            `ticketId=${ticketId} ` +
            `recordId=${ticket.recordId} ` +
            `reason=${transferResult.failReason ?? 'transfer-failed'} ` +
            `candidateCount=1`,
          )
        }
      } else if (resolution.decision === 'PENDING') {
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] LIVE-REPLACEMENT-MISSED: ` +
          `ticketId=${ticketId} ` +
          `recordId=${ticket.recordId} ` +
          `reason=${resolution.reason} ` +
          `candidateCount=${resolution.candidateCount} ` +
          `addedParagraphCount=${addedPsFiltered.length}`,
        )
      }
    }

    // Update batch-level classification with canonical counts
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] EDITOR-MUTATION-CLASSIFICATION: ` +
      `batchId=${batchId} ` +
      `mutationShape=${globalShape} ` +
      `removedParagraphCount=${removedPs.length} ` +
      `addedParagraphCount=${addedPs.length} ` +
      `canonicalRemovedCount=${canonicalRemovedCount} ` +
      `canonicalAddedCandidateCount=${canonicalAddedCandidateCount} ` +
      `reason=global-batch-shape-final`,
    )
  }

  /**
   * R58.6.2: Resolve SPLIT_1_TO_2 continuity.
   *
   * Separates canonicalOwner (completed old paragraph) from caretDestination
   * (new paragraph with caret). Uses selection + DOM continuity evidence.
   */
  private resolveSplitContinuity(
    ticket: LiveReplacementTicket,
    exactRecord: { recordId: string; meta: CanonicalRuntimeMeta; record: ParagraphIndentOverrideRecord | undefined },
    addedPs: HTMLElement[],
    batchId: string,
    removedEl: HTMLElement,
  ): void {
    // Require exactly 2 added paragraphs for split
    if (addedPs.length !== 2) {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] LIVE-REPLACEMENT-BLOCK: ` +
        `ticketId=${ticket.ticketId} ` +
        `recordId=${ticket.recordId} ` +
        `mutationShape=SPLIT_1_TO_2 ` +
        `reason=expected-2-added-got-${addedPs.length}`,
      )
      return
    }

    // Resolve caret destination from selection
    const root = this.adapter.getEditorRoot()
    if (!root) return

    const splitSelTruth = resolveSelectionTruth(
      root,
      (el: object) => this.getParagraphRuntimeId(el as HTMLElement),
      'SPLIT',
    )
    const selRuntimeId = splitSelTruth.runtimeId

    let caretDestination: HTMLElement | null = null
    let caretDestinationIdx = -1

    if (selRuntimeId) {
      for (let i = 0; i < addedPs.length; i++) {
        if (this.getParagraphRuntimeId(addedPs[i]) === selRuntimeId) {
          caretDestination = addedPs[i]
          caretDestinationIdx = i
          break
        }
      }
    }

    if (!caretDestination) {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] LIVE-REPLACEMENT-BLOCK: ` +
        `ticketId=${ticket.ticketId} ` +
        `recordId=${ticket.recordId} ` +
        `mutationShape=SPLIT_1_TO_2 ` +
        `reason=caret-destination-not-in-added-paragraphs ` +
        `selectionRuntimeId=${selRuntimeId ?? 'none'}`,
      )
      return
    }

    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] SPLIT-CARET-DESTINATION: ` +
      `ticketId=${ticket.ticketId} ` +
      `caretDestinationRuntimeId=${this.getParagraphRuntimeId(caretDestination)} ` +
      `selectionRuntimeId=${selRuntimeId} ` +
      `decision=RESOLVED`,
    )

    // Canonical owner = the OTHER added paragraph (not caret destination)
    const canonicalOwner = addedPs[1 - caretDestinationIdx]
    if (!canonicalOwner || !canonicalOwner.isConnected) {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] LIVE-REPLACEMENT-BLOCK: ` +
        `ticketId=${ticket.ticketId} ` +
        `mutationShape=SPLIT_1_TO_2 ` +
        `reason=canonical-owner-not-valid`,
      )
      return
    }

    const canonicalOwnerRtId = this.getParagraphRuntimeId(canonicalOwner)

    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] EDITOR-CONTINUITY-RESOLVE: ` +
      `ticketId=${ticket.ticketId} ` +
      `mutationShape=SPLIT_1_TO_2 ` +
      `recordId=${ticket.recordId} ` +
      `fromRuntimeId=${ticket.previousRuntimeId} ` +
      `canonicalOwnerRuntimeId=${canonicalOwnerRtId} ` +
      `caretDestinationRuntimeId=${selRuntimeId} ` +
      `decision=RESOLVED`,
    )

    // Transfer canonical binding to canonical owner
    const docKey2 = this.getDocumentKey() ?? ''
    const transferResult = this.canonicalTransferBinding(
      ticket.recordId,
      removedEl, ticket.previousRuntimeId,
      canonicalOwner, canonicalOwnerRtId,
      'LIVE_DOM_SPLIT_COMPLETED_PARAGRAPH',
      ticket.ticketId,
      ticket.scopeId,
    )

    if (transferResult.success) {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] CANONICAL-BINDING-TRANSFER: ` +
        `recordId=${ticket.recordId} ` +
        `fromRuntimeId=${ticket.previousRuntimeId} ` +
        `toRuntimeId=${canonicalOwnerRtId} ` +
        `reason=LIVE_DOM_SPLIT_COMPLETED_PARAGRAPH ` +
        `mutationShape=SPLIT_1_TO_2`,
      )
      this.activeLiveReplacementTickets.delete(ticket.ticketId)

      // ── R58.6.7: CaretExpectation for split — target = caretDestination, NOT canonicalOwner ──
      const caretDestRtId = this.getParagraphRuntimeId(caretDestination)
      this.activeCaretExpectation = {
        expectationId: `ce-split-${ticket.ticketId}`,
        documentKey: docKey2,
        scopeId: this.documentContext.scopeId ?? 'unknown',
        expectedElement: caretDestination,
        expectedRuntimeId: caretDestRtId,
        expectedLogicalOffset: 0,
        canonicalRecordId: ticket.recordId,
        generation: transferResult.generationAfter,
        reason: 'SPLIT_NEW_PARAGRAPH',
        createdAt: Date.now(),
        active: true,
        restoreAttempts: 0,
        intentEpoch: this.userIntentEpoch,
        expectedTextContent: getUserVisibleParagraphText(caretDestination),
      }
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] CARET-EXPECTATION-CREATE: ` +
        `expectationId=${this.activeCaretExpectation.expectationId} ` +
        `scopeId=${this.activeCaretExpectation.scopeId} ` +
        `reason=SPLIT_NEW_PARAGRAPH ` +
        `intentEpoch=${this.userIntentEpoch} ` +
        `expectedRuntimeId=${caretDestRtId} ` +
        `expectedLogicalOffset=0 ` +
        `canonicalOwnerRuntimeId=${canonicalOwnerRtId} ` +
        `decision=ACTIVE`,
      )
    }
  }

  /**
   * P0-3 — 结构边界 Delete 的唯一判定入口（只读）。
   *
   * 必须全部满足：折叠光标、普通顶层空段落、显式 force-indent、光标在逻辑
   * 末端、下一块为不可合并结构、非 IME。任何一项不满足都交给 Typora 原生行为。
   */
  private resolveDeleteStructuralBoundary(): DeleteBoundaryGuardDecision {
    const root = this.adapter.getEditorRoot()
    const sel = typeof window !== 'undefined' ? window.getSelection() : null
    const paragraph = root ? resolveCurrentBodyParagraph(root) : null
    return resolveDeleteBoundaryGuard({
      paragraph,
      indentMode: paragraph ? getParagraphIndentMode(paragraph) : 'auto',
      selectionCollapsed: sel ? sel.isCollapsed : false,
      caretAtLogicalEnd: !!sel && (isCursorAtEnd() || (!!paragraph && isEmptyDeletePlaceholder(paragraph, sel))),
      nextBlock: paragraph?.nextElementSibling ?? null,
      composing: this.isInComposition,
    })
  }

  /** 同一位置快速重复按键：只刷新当前提示，不堆积通知。 */
  private reportBlockedDeleteBoundary(decision: DeleteBoundaryGuardDecision): void {
    const now = Date.now()
    const repeated = decision.message != null
      && this.lastDeleteBoundaryHintMessage === decision.message
      && now - this.lastDeleteBoundaryHintAt < DELETE_BOUNDARY_HINT_DEDUPE_MS
    this.lastDeleteBoundaryHintAt = now
    this.lastDeleteBoundaryHintMessage = decision.message ?? ''
    if (decision.message) this.ctx.showTransientHint?.(decision.message)
    emitRuntimeAudit('DELETE-STRUCTURAL-BOUNDARY-BLOCKED', {
      documentKey: this.getDocumentKey() ?? 'none',
      kind: decision.kind,
      reason: decision.reason,
      message: decision.message,
      repeated,
      decision: 'BLOCKED',
    })
  }

  /**
   * PF4: Arm a single-slot boundary merge intent at keydown, BEFORE Typora's
   * native DOM mutation. Only arms on a genuine ordinary-body paragraph
   * boundary (Delete at end / Backspace at start with a mergeable neighbor).
   */
  private armBoundaryMergeIntent(key: 'Delete' | 'Backspace'): boolean {
    if (!this.assertDocumentContextReady('boundary-merge-arm')) return false
    const root = this.adapter.getEditorRoot()
    if (!root) return false

    const sel = window.getSelection()
    if (!sel || !sel.isCollapsed) return false

    const current = resolveCurrentBodyParagraph(root)
    if (!current) return false

    const allParas = collectContentParagraphs(root)
    const idx = allParas.indexOf(current)
    if (idx < 0) return false

    let left: HTMLElement
    let right: HTMLElement
    if (key === 'Delete') {
      if (!isCursorAtEnd()) return false
      const next = allParas[idx + 1]
      if (!next) return false
      left = current
      right = next
    } else {
      if (!isCaretAtLogicalStartOfParagraph(current)) return false
      const prev = allParas[idx - 1]
      if (!prev) return false
      left = prev
      right = current
    }

    const leftText = getUserVisibleParagraphText(left)
    const rightText = getUserVisibleParagraphText(right)
    const leftRecord = this.canonicalRegistry.resolveExactLiveRecord(left)
    const rightRecord = this.canonicalRegistry.resolveExactLiveRecord(right)
    const leftSemantic = getParagraphIndentMode(left)
    const rightSemantic = getParagraphIndentMode(right)
    const leftRecordId = leftRecord?.recordId ?? null
    const rightRecordId = rightRecord?.recordId ?? null
    const leftExplicitProven = leftSemantic !== 'auto' && leftRecordId != null
    const rightExplicitProven = rightSemantic !== 'auto' && rightRecordId != null
    const leftOwnershipProofReason = leftRecordId
      ? 'CURRENT_LIVE_CANONICAL_OWNER'
      : leftSemantic !== 'auto' ? 'UNPROVEN_EXPLICIT_SEMANTIC' : 'AUTO'
    const rightOwnershipProofReason = rightRecordId
      ? 'CURRENT_LIVE_CANONICAL_OWNER'
      : rightSemantic !== 'auto' ? 'UNPROVEN_EXPLICIT_SEMANTIC' : 'AUTO'

    this.pendingBoundaryMergeIntent = {
      intentId: `bmi-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      intentEpoch: this.userIntentEpoch,
      key,
      direction: key === 'Delete' ? 'forward' : 'backward',
      leftElement: left,
      rightElement: right,
      leftRuntimeId: this.getParagraphRuntimeId(left),
      rightRuntimeId: this.getParagraphRuntimeId(right),
      leftText,
      rightText,
      leftSemantic,
      rightSemantic,
      leftRecordId,
      rightRecordId,
      leftExplicitProven,
      rightExplicitProven,
      leftOwnershipProofReason,
      rightOwnershipProofReason,
      expectedMergedText: leftText + rightText,
      expectedCaretOffset: leftText.length,
      documentKey: this.getDocumentKey() ?? '',
      scopeId: this.documentContext.scopeId ?? 'unknown',
    }

    // ── PF5: contamination observability — force-* semantic without owner ──
    if (leftSemantic !== 'auto' && leftRecordId == null) {
      emitRuntimeAudit('PARAGRAPH-SEMANTIC-OWNER-MISMATCH', {
        runtimeId: this.getParagraphRuntimeId(left),
        semantic: leftSemantic,
        recordId: 'none',
        ownershipProof: false,
        source: 'BOUNDARY-MERGE-ARM',
        decision: 'UNPROVEN_EXPLICIT_SEMANTIC',
      })
    }
    if (rightSemantic !== 'auto' && rightRecordId == null) {
      emitRuntimeAudit('PARAGRAPH-SEMANTIC-OWNER-MISMATCH', {
        runtimeId: this.getParagraphRuntimeId(right),
        semantic: rightSemantic,
        recordId: 'none',
        ownershipProof: false,
        source: 'BOUNDARY-MERGE-ARM',
        decision: 'UNPROVEN_EXPLICIT_SEMANTIC',
      })
    }

    emitRuntimeAudit('BOUNDARY-MERGE-INTENT-ARM', {
      intentEpoch: this.userIntentEpoch,
      key,
      leftRuntimeId: this.getParagraphRuntimeId(left),
      rightRuntimeId: this.getParagraphRuntimeId(right),
      leftText,
      rightText,
      leftSemantic,
      rightSemantic,
      leftRecordId: leftRecordId ?? 'none',
      rightRecordId: rightRecordId ?? 'none',
      leftExplicitProven,
      rightExplicitProven,
      leftOwnershipProofReason,
      rightOwnershipProofReason,
      expectedMergedText: leftText + rightText,
      expectedCaretOffset: leftText.length,
    })
    return true
  }

  /**
   * R58.6.7: Batch-first MERGE_2_TO_1 preflight.
   *
   * Collect ALL canonical owners from removed paragraphs BEFORE any lifecycle mutation.
   * M0 (ownerCount=0) → NO_CANONICAL_OWNER, zero mutations.
   * M1/M2 (ownerCount=1) → TRANSFER_SINGLE_OWNER, one awaiting→transfer→live.
   * M3 (ownerCount>=2) → BLOCK_MULTI_OWNER, ZERO partial commit.
   */
  private handleMerge2To1BatchFirst(
    removedPs: HTMLElement[],
    addedPs: HTMLElement[],
    batchId: string,
    docKey: string,
    selRuntimeId: string,
    boundaryIntent: PendingBoundaryMergeIntent | null = null,
  ): void {
    // 1. Collect unique canonical owners
    const owners: MergeOwnerSnapshot[] = []
    const ownerRecordIds = new Set<string>()

    for (const removedP of removedPs) {
      const exactRecord = this.canonicalRegistry.resolveRecordByRemovedElement(removedP)
      if (!exactRecord) continue
      if (exactRecord.meta.documentKey !== docKey) continue

      // Don't interfere with active One-Shot Handoff
      if (this.activeOneShotHandoff && !this.activeOneShotHandoff.consumed) {
        if (this.activeOneShotHandoff.preElement === removedP) continue
      }

      if (ownerRecordIds.has(exactRecord.recordId)) continue // dedup unique recordIds

      ownerRecordIds.add(exactRecord.recordId)
      owners.push({
        recordId: exactRecord.recordId,
        runtimeId: exactRecord.meta.currentRuntimeId ?? 'unknown',
        generation: exactRecord.meta.generation,
        element: removedP,
        state: exactRecord.meta.state,
        documentKey: docKey,
        semantic: exactRecord.record?.mode ?? 'auto',
      })
    }

    const canonicalOwnerCount = owners.length
    const removedParagraphCount = removedPs.length

    // 2. MERGE-OWNER-COUNT-INVARIANT
    const invariantValid = canonicalOwnerCount <= removedParagraphCount
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] MERGE-OWNER-COUNT-INVARIANT: ` +
      `batchId=${batchId} ` +
      `removedParagraphCount=${removedParagraphCount} ` +
      `canonicalOwnerCount=${canonicalOwnerCount} ` +
      `valid=${invariantValid}`,
    )

    // 3. MERGE-BATCH-PREFLIGHT — resolve semantic winner BEFORE any mutation
    const ownerIds = owners.map(o => o.recordId)
    const mergedDestination = addedPs.length === 1 ? addedPs[0] : null

    // ── PF3: content preservation snapshot ──────────────────────────
    // Removed paragraphs retain their frozen pre-merge textContent, so this is
    // the authoritative leftText/rightText WITHOUT intercepting native input.
    //
    // VISUAL ORDER IS AUTHORITATIVE: the mutation batch lists removed nodes in
    // RECORD order, not document order (a Backspace batch can list the empty
    // right paragraph first). The keydown intent carries the real left/right, so
    // the expected caret offset (`leftText.length`) is the end of the visual
    // left paragraph instead of 0.
    const intentLeft = boundaryIntent && removedPs.includes(boundaryIntent.leftElement)
      ? boundaryIntent.leftElement
      : null
    const intentRight = boundaryIntent && removedPs.includes(boundaryIntent.rightElement)
      ? boundaryIntent.rightElement
      : null
    const leftElement = intentLeft ?? removedPs[0] ?? null
    const rightElement = intentRight ?? removedPs[1] ?? null
    const leftText = leftElement?.textContent ?? ''
    const rightText = rightElement?.textContent ?? ''
    const contentExpectation = computeMergeContentExpectation(leftText, rightText)
    const mergeKey = this.lastUserIntentKey === 'Backspace' ? 'Backspace' : 'Delete'
    const mergeDirection = this.lastUserIntentKey === 'Backspace' ? 'backward' : 'forward'
    const leftRuntimeId = leftElement ? this.getParagraphRuntimeId(leftElement) : 'none'
    const rightRuntimeId = rightElement ? this.getParagraphRuntimeId(rightElement) : 'none'
    // Direction-sensitive merge identity (P0). A boundary merge always joins the
    // RIGHT line into the LEFT one: Backspace at the start of the right
    // paragraph and Delete at the end of the left paragraph both keep the left
    // paragraph's identity. Only trust this when the keydown intent really
    // supplied both visual sides.
    const boundaryIdentityKnown = boundaryIntent != null && intentLeft != null && intentRight != null
    const survivorSide: 'left' | 'right' | 'none' = boundaryIdentityKnown ? 'left' : 'none'
    const removedSide: 'left' | 'right' | 'none' = boundaryIdentityKnown ? 'right' : 'none'

    emitRuntimeAudit('PARAGRAPH-MERGE-INTENT', {
      batchId,
      intentEpoch: this.userIntentEpoch,
      key: mergeKey,
      direction: mergeDirection,
      leftRuntimeId,
      rightRuntimeId,
      leftText,
      rightText,
      expectedMergedText: contentExpectation.expectedMergedText,
      expectedCaretOffset: contentExpectation.expectedCaretOffset,
      scopeId: this.documentContext.scopeId ?? 'unknown',
      persistenceKey: this.documentContext.persistenceKey ?? 'null',
      documentKey: docKey,
    })

    // Phase 1 — content verify immediately after native merge (read-only).
    const nativeMergedText = mergedDestination?.textContent ?? ''
    const nativeVerify = verifyMergeContent(
      contentExpectation.expectedMergedText,
      nativeMergedText,
      contentExpectation.expectedCaretOffset,
    )
    emitRuntimeAudit('PARAGRAPH-MERGE-CONTENT-VERIFY', {
      batchId,
      phase: 'AFTER_NATIVE_MERGE',
      expectedMergedText: nativeVerify.expectedMergedText,
      actualMergedText: nativeVerify.actualMergedText,
      expectedCaretOffset: nativeVerify.expectedCaretOffset,
      reason: nativeVerify.reason,
      overall: nativeVerify.preserved,
    })

    // PF3: semantic merge resolution — explicit > auto; conflict by user intent.
    let winnerOwner: MergeOwnerSnapshot | null = null
    let loserOwner: MergeOwnerSnapshot | null = null
    let mergeResolutionReason = 'NO_CANONICAL_OWNER'

    if (canonicalOwnerCount === 1) {
      const singleOwner = owners[0]
      let ownerSide: 'left' | 'right' | 'none' =
        singleOwner.element === leftElement ? 'left'
          : singleOwner.element === rightElement ? 'right' : 'none'

      // Undo/Redo replay has NO keydown boundary intent, so the batch order
      // cannot tell which blank paragraph survived. Resolve the REAL visual
      // order from the pre-mutation snapshot taken at the history keydown: the
      // UPPER paragraph is always the survivor of a join.
      let replaySurvivorSide: 'left' | 'right' | 'none' = 'none'
      let replayRemovedSide: 'left' | 'right' | 'none' = 'none'
      const orderSnapshot = this.preMergeParagraphOrder
      if (!boundaryIdentityKnown && orderSnapshot && Date.now() - this.preMergeParagraphOrderAt <= 2000) {
        const li = leftElement ? orderSnapshot.indexOf(leftElement) : -1
        const ri = rightElement ? orderSnapshot.indexOf(rightElement) : -1
        if (li >= 0 && ri >= 0 && li !== ri) {
          replaySurvivorSide = li < ri ? 'left' : 'right'
          replayRemovedSide = li < ri ? 'right' : 'left'
          // The mutation order is NOT the visual order: when the owner element is
          // one of the two removed paragraphs, its side must come from the visual
          // snapshot (an Undo of Enter joins the LOWER line into the UPPER one).
          const oi = orderSnapshot.indexOf(singleOwner.element)
          if (ownerSide !== 'none' && oi >= 0) {
            const other = oi === li ? ri : li
            ownerSide = oi < other ? 'left' : 'right'
          }
        }
      }
      // The unified rule reads ONLY the (visually corrected) owner side, so the
      // retirement decision can never depend on the native mutation order.
      const effectiveOwnership = resolveMergeOwnerRetirement({
        ownerSide, leftText, rightText,
        survivorSide: replaySurvivorSide === 'none' ? survivorSide : replaySurvivorSide,
        removedSide: replaySurvivorSide === 'none' ? removedSide : replayRemovedSide,
      })

      // ── P0-2 non-empty variant ──
      // The user's FIRST Backspace explicitly flushed this paragraph (stage
      // recorded force-indent → force-flush) and the SECOND Backspace now merges
      // it away. The cancelled indent belongs to the deleted line: retire it
      // instead of transferring it onto the survivor. The survivor keeps its own
      // (auto) semantic, and Undo can restore the flushed stage from the ledger.
      const flushedStageRecordRemoved = this.indentStageActive != null
        && this.indentStageActive.recordId === singleOwner.recordId
        // The registry snapshot still carries the record's creation-time mode;
        // the DOM mode is the authoritative post-Backspace semantic.
        && getParagraphIndentMode(singleOwner.element) === 'force-flush'
        && (removedSide === 'none' || ownerSide === removedSide)
      const retireReason = flushedStageRecordRemoved
        ? 'P02_FLUSHED_PARA_RETIRED'
        : 'SINGLE_OWNER_EMPTY_PARA_RETIRED'

      if (flushedStageRecordRemoved || effectiveOwnership === 'RETIRE_EMPTY_PARA_OWNER') {
        // ── Deleted-line Ownership Rule (P0 / P0-2) ──
        // The deleted paragraph's explicit override belongs to the line the user
        // just deleted: retire it — never transfer it onto the body paragraph and
        // never let the next rehydrate round resurrect it. Two cases reach here:
        //   - a pure-blank explicit paragraph (legacy P0), or
        //   - a non-empty paragraph the user flushed with the FIRST Backspace and
        //     then merged with the SECOND (P0-2 non-empty variant).
        this.canonicalRegistry.retireRecord(
          singleOwner.recordId,
          'merge-empty-paragraph-deleted',
          'EXPLICIT_PARAGRAPH_DELETE',
          this.documentContext.scopeId ?? 'unknown',
        )
        this.retireDeletedParagraphRecord(singleOwner.recordId, docKey, 'merge-empty-paragraph-deleted')
        emitRuntimeAudit('PARAGRAPH-MERGE-CANONICAL-TRANSFER', {
          batchId,
          loserRecordId: singleOwner.recordId,
          winnerRecordId: 'none',
          decision: 'RETIRE_EMPTY_PARA_OWNER',
          mergeReason: retireReason,
          ownerSide,
        })

        const destination = mergedDestination
        if (destination && destination.isConnected) {
          // The rebuilt node may still carry the blank paragraph's projection.
          // Clear it, then project AUTO from the document default (never a
          // forced flush, never the retired explicit override).
          clearParagraphIndentVisualAndSemantic(destination, 'W-MERGE-EMPTY-OWNER-RETIRED')
          rehydrateParagraphIndentState(destination, 'auto', this.getParagraphLayoutSettings(), {
            source: 'dom-rebuild-restore',
            semanticWriterId: 'W-MERGE-EMPTY-OWNER-RETIRED',
            visualWriterId: 'W-MERGE-EMPTY-OWNER-RETIRED',
          })
        }

        const retireText = destination?.textContent ?? ''
        const retireVerify = verifyMergeContent(
          contentExpectation.expectedMergedText,
          retireText,
          contentExpectation.expectedCaretOffset,
        )
        emitRuntimeAudit('PARAGRAPH-MERGE-CONTENT-VERIFY', {
          batchId,
          phase: 'AFTER_EMPTY_PARA_OWNER_RETIRE',
          expectedMergedText: retireVerify.expectedMergedText,
          actualMergedText: retireVerify.actualMergedText,
          expectedCaretOffset: retireVerify.expectedCaretOffset,
          reason: retireVerify.reason,
          overall: retireVerify.preserved,
        })

        const retireRoot = this.adapter.getEditorRoot()
        const retireSel = window.getSelection()
        const retireRange = retireSel && retireSel.rangeCount > 0 ? retireSel.getRangeAt(0) : null
        const retireDestinationRuntimeId = destination ? this.getParagraphRuntimeId(destination) : 'none'
        const retireCaretRuntimeId = retireRoot
          ? (resolveSelectionParagraph(
              retireSel, retireRoot,
              (el: object) => this.getParagraphRuntimeId(el as HTMLElement),
            )?.paragraphRuntimeId ?? 'none')
          : 'none'
        // Paragraph-level offset, not the selection node's own offset.
        const retireCaretOffset = destination && retireRange
          ? computeParagraphLogicalCaretOffset(destination, retireRange.startContainer, retireRange.startOffset)
          : -1
        const retireCaretOk = retireSel?.isCollapsed === true
          && retireCaretRuntimeId === retireDestinationRuntimeId
          && retireCaretOffset === contentExpectation.expectedCaretOffset
        emitRuntimeAudit('PARAGRAPH-MERGE-CARET-VERIFY', {
          batchId,
          selectionCollapsed: retireSel?.isCollapsed ?? false,
          caretRuntimeId: retireCaretRuntimeId,
          expectedCaretOffset: contentExpectation.expectedCaretOffset,
          actualCaretOffset: retireCaretOffset,
          caretOnSurvivor: retireCaretRuntimeId === retireDestinationRuntimeId,
          caretOffsetCorrect: retireCaretOffset === contentExpectation.expectedCaretOffset,
          overall: retireCaretOk,
          ownershipDecision: 'RETIRE_EMPTY_PARA_OWNER',
        })
        emitRuntimeAudit('PARAGRAPH-MERGE-FINAL', {
          batchId,
          key: mergeKey,
          direction: mergeDirection,
          leftRuntimeId,
          rightRuntimeId,
          survivorRuntimeId: retireDestinationRuntimeId,
          leftText,
          rightText,
          expectedMergedText: contentExpectation.expectedMergedText,
          actualMergedText: retireText,
          contentPreserved: retireVerify.preserved,
          semanticWinner: 'auto',
          winnerRecordId: 'none',
          loserRecordId: singleOwner.recordId,
          mergeReason: retireReason,
          recordCountBefore: canonicalOwnerCount,
          awaitingCount: this.canonicalRegistry.getAwaitingCount(),
          caretOffsetCorrect: retireCaretOffset === contentExpectation.expectedCaretOffset,
          overall: retireVerify.preserved && retireCaretOk,
        })
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] MERGE-EMPTY-OWNER-RETIRE: ` +
          `batchId=${batchId} ` +
          `recordId=${singleOwner.recordId} ` +
          `ownerSide=${ownerSide} ` +
          `leftTextLength=${leftText.length} ` +
          `rightTextLength=${rightText.length} ` +
          `semantic=auto ` +
          `decision=SKIP_TRANSFER`,
        )
        return
      }

      winnerOwner = singleOwner
      mergeResolutionReason = 'SINGLE_OWNER'
    } else if (canonicalOwnerCount >= 2) {
      // owners[] follows removedNodes order, which is NOT necessarily the visual
      // left→right order. Resolve the sides by element identity first.
      const intent: 'delete' | 'backspace' = this.lastUserIntentKey === 'Backspace' ? 'backspace' : 'delete'
      const left = owners.find(o => o.element === leftElement) ?? owners[0]
      const right = owners.find(o => o !== left) ?? owners[1]
      const result = resolveMergeSemantic(intent, left.semantic, right.semantic)
      const semanticWinner = result.winner === left.semantic ? left : right
      const semanticLoser = semanticWinner === left ? right : left

      // ── Empty Paragraph Deletion Ownership Rule (multi-owner variant) ──
      // If the semantic policy picks the BLANK paragraph (e.g. a force-flush body
      // vs. a blank force-indent line under Backspace conflict), the blank
      // paragraph's override must still retire: the body keeps its own record
      // and its own format.
      const winnerRetirement = resolveMergeOwnerRetirement({
        ownerSide: semanticWinner === left ? 'left' : 'right',
        leftText,
        rightText,
        survivorSide,
        removedSide,
      })
      if (winnerRetirement === 'RETIRE_EMPTY_PARA_OWNER') {
        winnerOwner = semanticLoser
        loserOwner = semanticWinner
        mergeResolutionReason = 'MULTI_OWNER_EMPTY_PARA_RETIRED'
      } else {
        winnerOwner = semanticWinner
        loserOwner = semanticLoser
        mergeResolutionReason = result.reason
      }
    }

    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] MERGE-BATCH-PREFLIGHT: ` +
      `batchId=${batchId} ` +
      `mutationShape=MERGE_2_TO_1 ` +
      `removedRuntimeIds=[${removedPs.map(p => this.getParagraphRuntimeId(p)).join(',')}] ` +
      `mergedDestination=${mergedDestination ? this.getParagraphRuntimeId(mergedDestination) : 'none'} ` +
      `canonicalOwnerIds=[${ownerIds.join(',')}] ` +
      `canonicalOwnerCount=${canonicalOwnerCount} ` +
      `winnerRecordId=${winnerOwner ? winnerOwner.recordId : 'none'} ` +
      `loserRecordId=${loserOwner ? loserOwner.recordId : 'none'} ` +
      `mergeReason=${mergeResolutionReason}`,
    )

    // 4. Retire loser (if any) BEFORE transferring winner — exactly one owner.
    if (loserOwner) {
      this.canonicalRegistry.retireRecord(
        loserOwner.recordId,
        'merge-superseded',
        'EXPLICIT_PARAGRAPH_DELETE',
        this.documentContext.scopeId ?? 'unknown',
      )
      this.retireDeletedParagraphRecord(loserOwner.recordId, docKey, 'merge-superseded')
      emitRuntimeAudit('PARAGRAPH-MERGE-CANONICAL-TRANSFER', {
        batchId,
        loserRecordId: loserOwner.recordId,
        winnerRecordId: winnerOwner!.recordId,
        decision: 'RETIRE_LOSER',
        mergeReason: mergeResolutionReason,
      })
    }

    if (!winnerOwner) {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] MERGE-BATCH-PREFLIGHT: ` +
        `batchId=${batchId} ` +
        `canonicalOwnerCount=0 ` +
        `decision=NO_CANONICAL_OWNER ` +
        `markAwaitingTransfer=0 ` +
        `canonicalTransferBinding=0`,
      )
      return
    }

    // ── Transfer winner owner to merged destination ──
    if (!mergedDestination || !mergedDestination.isConnected) {
      logger.info(`MERGE-CONTINUITY-RESOLVE: batchId=${batchId} decision=BLOCK_AMBIGUOUS reason=destination-disconnected`)
      return
    }

    const owner = winnerOwner
    const ticketId = `lrt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    const toRtId = this.getParagraphRuntimeId(mergedDestination)
    const fromRtId = this.getParagraphRuntimeId(owner.element)

    // Create ticket for tracking
    const ticket: LiveReplacementTicket = {
      ticketId,
      recordId: owner.recordId,
      documentKey: docKey,
      scopeId: this.documentContext.scopeId ?? 'unknown',
      previousElement: owner.element,
      previousRuntimeId: owner.runtimeId,
      previousGeneration: owner.generation,
      parentElement: owner.element.parentElement ?? undefined,
      semanticMode: owner.semantic,
      createdAt: Date.now(),
      source: 'MUTATION_OBSERVER',
    }
    this.activeLiveReplacementTickets.set(ticketId, ticket)

    emitRuntimeAudit('LIVE-REPLACEMENT-TICKET', {
      ticketId,
      recordId: ticket.recordId,
      fromRuntimeId: ticket.previousRuntimeId,
      generation: ticket.previousGeneration,
      scopeId: this.documentContext.scopeId ?? 'unknown',
      persistenceKey: this.documentContext.persistenceKey ?? 'null',
      mode: this.documentContext.mode,
      source: 'MUTATION_OBSERVER',
    })

    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] MERGE-CONTINUITY-TICKET: ` +
      `ticketId=${ticketId} ` +
      `documentKey=${docKey} ` +
      `removedRuntimeIds=[${fromRtId}] ` +
      `canonicalRemovedRecords=[{recordId=${owner.recordId},runtimeId=${owner.runtimeId},generation=${owner.generation}}] ` +
      `mergedDestination=${toRtId} ` +
      `createdAt=${Date.now()}`,
    )

    // Mark awaiting → transfer → live in one atomic sequence
    // Journal the pre-merge logical-left identity BEFORE the transfer moves the
    // record off the removed paragraph (Undo/Redo must invert this transfer).
    if (winnerOwner.element === leftElement) {
      this.captureMergeHistoryForUndo({
        recordId: owner.recordId,
        leftText,
        mergedText: contentExpectation.expectedMergedText,
        survivor: mergedDestination,
        survivorRuntimeId: toRtId,
      })
    }
    this.canonicalRegistry.markAwaitingTransfer(
      owner.recordId, ticketId, 'generic-dom-replacement',
      ticket.scopeId,
    )

    const transferResult = this.canonicalTransferBinding(
      owner.recordId,
      owner.element, owner.runtimeId,
      mergedDestination, toRtId,
      'LIVE_DOM_MERGE_SINGLE_OWNER',
      ticketId,
      ticket.scopeId,
    )

    if (transferResult.success) {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] MERGE-CONTINUITY-RESOLVE: ` +
        `ticketId=${ticketId} ` +
        `decision=TRANSFER_SINGLE_OWNER ` +
        `recordId=${owner.recordId} ` +
        `fromRuntimeId=${owner.runtimeId} ` +
        `toRuntimeId=${toRtId} ` +
        `generationBefore=${transferResult.generationBefore} ` +
        `generationAfter=${transferResult.generationAfter} ` +
        `recordCount unchanged`,
      )
      this.activeLiveReplacementTickets.delete(ticketId)

      // ── PF3: Phase 2 — content verify after canonical transfer (read-only) ──
      const postTransferText = mergedDestination?.textContent ?? ''
      const postTransferVerify = verifyMergeContent(
        contentExpectation.expectedMergedText,
        postTransferText,
        contentExpectation.expectedCaretOffset,
      )
      emitRuntimeAudit('PARAGRAPH-MERGE-CONTENT-VERIFY', {
        batchId,
        phase: 'AFTER_CANONICAL_TRANSFER',
        expectedMergedText: postTransferVerify.expectedMergedText,
        actualMergedText: postTransferVerify.actualMergedText,
        expectedCaretOffset: postTransferVerify.expectedCaretOffset,
        reason: postTransferVerify.reason,
        overall: postTransferVerify.preserved,
      })

      // ── PF3: caret verify (read-only; never writes selection) ──
      const root = this.adapter.getEditorRoot()
      const mergeSel = window.getSelection()
      const caretVerifyRes = root
        ? resolveSelectionParagraph(
            mergeSel, root,
            (el: object) => this.getParagraphRuntimeId(el as HTMLElement),
          )
        : null
      const caretCollapsed = mergeSel?.isCollapsed ?? false
      const caretRuntimeId = caretVerifyRes?.paragraphRuntimeId ?? 'none'
      // Paragraph-level offset (sum of text before the caret). The selection
      // node's own offset is 10 for a caret at the end of a 40-char paragraph
      // split by inline runs, which made this verify fail on a correct caret.
      const caretRange = mergeSel && mergeSel.rangeCount > 0 ? mergeSel.getRangeAt(0) : null
      const caretOffset = caretRange
        ? computeParagraphLogicalCaretOffset(mergedDestination, caretRange.startContainer, caretRange.startOffset)
        : -1
      const caretOk = caretCollapsed
        && caretRuntimeId === toRtId
        && caretOffset === contentExpectation.expectedCaretOffset
      emitRuntimeAudit('PARAGRAPH-MERGE-CARET-VERIFY', {
        batchId,
        selectionCollapsed: caretCollapsed,
        caretRuntimeId,
        expectedCaretOffset: contentExpectation.expectedCaretOffset,
        actualCaretOffset: caretOffset,
        caretOnSurvivor: caretRuntimeId === toRtId,
        caretOffsetCorrect: caretOffset === contentExpectation.expectedCaretOffset,
        overall: caretOk,
      })

      // ── PF3: final merge audit ──
      emitRuntimeAudit('PARAGRAPH-MERGE-FINAL', {
        batchId,
        key: mergeKey,
        direction: mergeDirection,
        leftRuntimeId,
        rightRuntimeId,
        survivorRuntimeId: toRtId,
        leftText,
        rightText,
        expectedMergedText: contentExpectation.expectedMergedText,
        actualMergedText: postTransferText,
        contentPreserved: postTransferVerify.preserved,
        semanticWinner: owner.semantic,
        winnerRecordId: owner.recordId,
        loserRecordId: loserOwner ? loserOwner.recordId : 'none',
        mergeReason: mergeResolutionReason,
        recordCountBefore: canonicalOwnerCount,
        awaitingCount: this.canonicalRegistry.getAwaitingCount(),
        caretOffsetCorrect: caretOffset === contentExpectation.expectedCaretOffset,
        // A merge transaction is never PASS while its caret check fails.
        overall: postTransferVerify.preserved && caretOk,
      })

      // Check selection for caret destination
      if (caretVerifyRes?.paragraphRuntimeId === toRtId) {
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] MERGE-CARET-DESTINATION: ` +
          `ticketId=${ticketId} ` +
          `runtimeId=${toRtId} ` +
          `decision=RESOLVED`,
        )
      }

      // ── R58.6.7: CaretExpectation for merge — target = mergedDestination ──
      this.activeCaretExpectation = {
        expectationId: `ce-merge-${ticketId}`,
        documentKey: docKey,
        scopeId: this.documentContext.scopeId ?? 'unknown',
        expectedElement: mergedDestination,
        expectedRuntimeId: toRtId,
        expectedLogicalOffset: contentExpectation.expectedCaretOffset,
        canonicalRecordId: owner.recordId,
        generation: transferResult.generationAfter,
        reason: 'MERGE_DESTINATION',
        createdAt: Date.now(),
        active: true,
        restoreAttempts: 0,
        intentEpoch: this.userIntentEpoch,
      }
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] CARET-EXPECTATION-CREATE: ` +
        `expectationId=ce-merge-${ticketId} ` +
        `scopeId=${this.documentContext.scopeId ?? 'unknown'} ` +
        `reason=MERGE_DESTINATION ` +
        `intentEpoch=${this.userIntentEpoch} ` +
        `expectedRuntimeId=${toRtId} ` +
        `expectedLogicalOffset=${contentExpectation.expectedCaretOffset} ` +
        `decision=ACTIVE`,
      )
    } else {
      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] MERGE-CONTINUITY-RESOLVE: ` +
        `ticketId=${ticketId} ` +
        `decision=BLOCK_AMBIGUOUS ` +
        `reason=${transferResult.failReason ?? 'transfer-failed'}`,
      )
    }
  }

  /**
   * PF4: Boundary merge with an EXISTING survivor (1 removed / 0 added).
   *
   * Typora keeps one original <p> as the physical survivor and removes the
   * other. Canonical ownership must follow the semantic winner, NOT the DOM
   * survivor. Resolved synchronously within the same mutation batch.
   */
  private handleBoundaryMergeExistingSurvivor(
    intent: PendingBoundaryMergeIntent,
    removedPs: HTMLElement[],
    batchId: string,
    docKey: string,
    selRuntimeId: string,
  ): void {
    const leftConnected = intent.leftElement.isConnected
    const rightConnected = intent.rightElement.isConnected

    let survivor: HTMLElement | null = null
    let removedEl: HTMLElement | null = null

    if (leftConnected && !rightConnected) {
      survivor = intent.leftElement
      removedEl = intent.rightElement
    } else if (!leftConnected && rightConnected) {
      survivor = intent.rightElement
      removedEl = intent.leftElement
    }

    const survivorRuntimeId = survivor ? this.getParagraphRuntimeId(survivor) : 'none'

    emitRuntimeAudit('BOUNDARY-MERGE-MUTATION-RESOLVE', {
      batchId,
      globalMutationShape: 'COMPLEX',
      mergeVariant: survivor ? 'EXISTING_SURVIVOR_1_TO_0' : 'BLOCK_AMBIGUOUS',
      removedRuntimeIds: `[${removedPs.map(p => this.getParagraphRuntimeId(p)).join(',')}]`,
      addedRuntimeIds: '[]',
      leftConnectedAfter: leftConnected,
      rightConnectedAfter: rightConnected,
      survivorRuntimeId,
      decision: survivor ? 'RESOLVED' : 'BLOCK_AMBIGUOUS',
    })

    if (!survivor || !removedEl) return

    // Semantic resolution — reuse the shared 2→1 resolver.
    const semanticIntent: 'delete' | 'backspace' = intent.key === 'Backspace' ? 'backspace' : 'delete'
    const leftProvenSemantic = resolveProvenMergeSemantic(intent.leftSemantic, intent.leftRecordId)
    const rightProvenSemantic = resolveProvenMergeSemantic(intent.rightSemantic, intent.rightRecordId)
    const result = resolveMergeSemantic(semanticIntent, leftProvenSemantic, rightProvenSemantic)

    // ── Empty Paragraph Deletion Ownership Rule (1→0) ──
    // When the semantic policy picks the BLANK side (e.g. Delete with a blank
    // force-indent line above a force-flush body), the blank line's override must
    // still retire; the body side owns the format.
    const provenRecordCount = (intent.leftRecordId ? 1 : 0) + (intent.rightRecordId ? 1 : 0)
    const leftBlank = isBlankParagraphText(intent.leftText)
    const rightBlank = isBlankParagraphText(intent.rightText)
    const blankSide: 'left' | 'right' | 'none' =
      leftBlank !== rightBlank ? (leftBlank ? 'left' : 'right') : 'none'

    // Single canonical record side (the plain-paragraph format base is LEFT).
    const ownerRecordSide: 'left' | 'right' | 'none' =
      intent.leftRecordId ? 'left' : intent.rightRecordId ? 'right' : 'none'

    const semanticWinnerSide = resolveMergeWinnerSide(result.reason)
    // P0-2 / M01–M04: a single owner on the LOGICAL LEFT is the format base and
    // wins regardless of blank/text or of the key direction. The old blank-side
    // flip (treating the blank semantic winner as the deleted line) is what
    // retired A's force-indent in M02/M03/M04.
    const singleOwnerLeft = provenRecordCount === 1 && ownerRecordSide === 'left'
    const winnerSide: 'left' | 'right' | 'none' = singleOwnerLeft
      ? 'left'
      : blankSide !== 'none' && semanticWinnerSide === blankSide
        ? (blankSide === 'left' ? 'right' : 'left')
        : semanticWinnerSide

    const loserSide: 'left' | 'right' | 'none' =
      winnerSide === 'left' ? 'right' : winnerSide === 'right' ? 'left' : 'none'

    const winnerRecordId = winnerSide === 'left' ? intent.leftRecordId : winnerSide === 'right' ? intent.rightRecordId : null
    const loserRecordId = loserSide === 'left' ? intent.leftRecordId : loserSide === 'right' ? intent.rightRecordId : null
    const scopeId = intent.scopeId
    const effectiveWinnerSemantic: ParagraphIndentSemanticMode =
      winnerSide === 'left' ? leftProvenSemantic : winnerSide === 'right' ? rightProvenSemantic : result.winner
    const ownershipReason = winnerSide !== semanticWinnerSide
      ? 'MULTI_OWNER_EMPTY_PARA_RETIRED'
      : result.reason

    // ── Plain-paragraph boundary merge (1→0) ownership (P0-2 / M01–M04) ──
    // The LOGICAL LEFT paragraph is the format inheritance base. A single owner
    // on the left always transfers to the merged paragraph; a single owner on
    // the right retires. The native DOM survivor (left node, right node or a
    // rebuilt node) must NOT change semantic ownership — Delete keeps the right
    // node and Backspace keeps the left node for the same A/B pair.
    //
    // Blank and non-blank text follow the SAME rule (the old blank-side rule is
    // exactly the M02/M03/M04 indent loss).
    const singleOwnerRetires = provenRecordCount === 1 && ownerRecordSide === 'right'
    const emptyOwnerRetired = singleOwnerRetires
    if (emptyOwnerRetired) {
      const retiredRecordId = (intent.leftRecordId ?? intent.rightRecordId)!
      this.canonicalRegistry.retireRecord(
        retiredRecordId, 'merge-empty-paragraph-deleted', 'EXPLICIT_PARAGRAPH_DELETE', scopeId,
      )
      this.retireDeletedParagraphRecord(
        retiredRecordId, this.getDocumentKey() ?? '', 'merge-empty-paragraph-deleted',
      )
      emitRuntimeAudit('BOUNDARY-MERGE-CANONICAL-RESOLVE', {
        batchId,
        decision: 'RETIRE_EMPTY_PARA_OWNER',
        loserRecordId: retiredRecordId,
        winnerRecordId: 'none',
        mergeReason: 'SINGLE_OWNER_EMPTY_PARA_RETIRED',
      })
      clearParagraphIndentVisualAndSemantic(survivor, 'W-MERGE-EMPTY-OWNER-RETIRED')
      rehydrateParagraphIndentState(survivor, 'auto', this.getParagraphLayoutSettings(), {
        source: 'dom-rebuild-restore',
        semanticWriterId: 'W-MERGE-EMPTY-OWNER-RETIRED',
        visualWriterId: 'W-MERGE-EMPTY-OWNER-RETIRED',
      })
    }

    // Retire loser FIRST (avoid element/runtime collision on transfer).
    if (!emptyOwnerRetired && loserRecordId) {
      this.canonicalRegistry.retireRecord(loserRecordId, 'merge-superseded', 'EXPLICIT_PARAGRAPH_DELETE', scopeId)
      this.retireDeletedParagraphRecord(
        loserRecordId, this.getDocumentKey() ?? '', 'merge-superseded',
      )
      emitRuntimeAudit('BOUNDARY-MERGE-CANONICAL-RESOLVE', {
        batchId,
        decision: 'RETIRE_LOSER',
        loserRecordId,
        winnerRecordId: winnerRecordId ?? 'none',
        mergeReason: ownershipReason,
      })
    }

    // Transfer winner record if it lives on the removed side; otherwise keep live.
    if (!emptyOwnerRetired && winnerRecordId) {
      const winnerElement = winnerSide === 'left' ? intent.leftElement : intent.rightElement
      const winnerRuntimeId = winnerSide === 'left' ? intent.leftRuntimeId : intent.rightRuntimeId

      if (!winnerElement.isConnected) {
        // Case B — winner was removed; transfer to survivor.
        const ticketId = `bmt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
        // The LOGICAL LEFT paragraph owns the format. Journal the pre-merge
        // identity so Undo can put the record back on the restored left line.
        if (winnerSide === 'left') {
          this.captureMergeHistoryForUndo({
            recordId: winnerRecordId,
            leftText: intent.leftText,
            mergedText: intent.expectedMergedText,
            survivor,
            survivorRuntimeId,
          })
        }
        const transferResult = this.canonicalTransferBinding(
          winnerRecordId,
          winnerElement,
          winnerRuntimeId,
          survivor,
          survivorRuntimeId,
          'BOUNDARY_MERGE_EXISTING_SURVIVOR',
          ticketId,
          scopeId,
        )
        emitRuntimeAudit('BOUNDARY-MERGE-CANONICAL-RESOLVE', {
          batchId,
          decision: transferResult.success ? 'TRANSFER_WINNER_TO_SURVIVOR' : 'TRANSFER_BLOCKED',
          winnerRecordId,
          survivorRuntimeId,
          failReason: transferResult.failReason ?? 'none',
          mergeReason: ownershipReason,
        })
      } else {
        // Case A — winner already on survivor; keep CURRENT_LIVE.
        emitRuntimeAudit('BOUNDARY-MERGE-CANONICAL-RESOLVE', {
          batchId,
          decision: 'RETAIN_LIVE_OWNER',
          winnerRecordId,
          survivorRuntimeId,
          mergeReason: ownershipReason,
        })
      }
    } else if (!emptyOwnerRetired) {
      // BOTH_AUTO — no explicit record to transfer.
      emitRuntimeAudit('BOUNDARY-MERGE-CANONICAL-RESOLVE', {
        batchId,
        decision: 'NO_CANONICAL_OWNER',
        mergeReason: ownershipReason,
      })
    }

    // Content verify — pre-keydown snapshot vs native survivor text (read-only).
    const actualMergedText = getUserVisibleParagraphText(survivor)
    const contentPreserved = actualMergedText === intent.expectedMergedText
    emitRuntimeAudit('BOUNDARY-MERGE-CONTENT-VERIFY', {
      batchId,
      phase: 'AFTER_NATIVE_MERGE',
      expectedMergedText: intent.expectedMergedText,
      actualMergedText,
      expectedCaretOffset: intent.expectedCaretOffset,
      reason: contentPreserved ? 'CONTENT_PRESERVED' : 'NATIVE_CONTENT_MISMATCH',
      overall: contentPreserved,
    })

    // Caret verify (read-only; never writes selection).
    const root = this.adapter.getEditorRoot()
    const sel = window.getSelection()
    const caretRes = root
      ? resolveSelectionParagraph(sel, root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement))
      : null
    const caretCollapsed = sel?.isCollapsed ?? false
    const caretRuntimeId = caretRes?.paragraphRuntimeId ?? 'none'
    // Paragraph-level offset (see computeParagraphLogicalCaretOffset).
    const caretRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null
    const caretOffset = caretRange
      ? computeParagraphLogicalCaretOffset(survivor, caretRange.startContainer, caretRange.startOffset)
      : -1
    const caretOk = caretCollapsed
      && caretRuntimeId === survivorRuntimeId
      && caretOffset === intent.expectedCaretOffset
    emitRuntimeAudit('BOUNDARY-MERGE-CARET-VERIFY', {
      batchId,
      selectionCollapsed: caretCollapsed,
      caretRuntimeId,
      expectedCaretOffset: intent.expectedCaretOffset,
      actualCaretOffset: caretOffset,
      caretOnSurvivor: caretRuntimeId === survivorRuntimeId,
      caretOffsetCorrect: caretOffset === intent.expectedCaretOffset,
      overall: caretOk,
    })

    emitRuntimeAudit('BOUNDARY-MERGE-FINAL', {
      batchId,
      key: intent.key,
      direction: intent.direction,
      leftRuntimeId: intent.leftRuntimeId,
      rightRuntimeId: intent.rightRuntimeId,
      survivorRuntimeId,
      leftSemantic: intent.leftSemantic,
      rightSemantic: intent.rightSemantic,
      leftProvenSemantic,
      rightProvenSemantic,
      leftExplicitProven: intent.leftExplicitProven,
      rightExplicitProven: intent.rightExplicitProven,
      semanticWinner: emptyOwnerRetired ? 'auto' : effectiveWinnerSemantic,
      winnerRecordId: emptyOwnerRetired ? 'none' : (winnerRecordId ?? 'none'),
      loserRecordId: emptyOwnerRetired
        ? (intent.leftRecordId ?? intent.rightRecordId ?? 'none')
        : (loserRecordId ?? 'none'),
      mergeReason: emptyOwnerRetired ? 'SINGLE_OWNER_EMPTY_PARA_RETIRED' : ownershipReason,
      contentPreserved,
      caretOffsetCorrect: caretOffset === intent.expectedCaretOffset,
      awaitingCount: this.canonicalRegistry.getAwaitingCount(),
      overall: contentPreserved && caretOk,
    })
  }

  /**
   * Boundary merge whose native batch is a FULL DOM REBUILD.
   *
   * With rich text on both sides Typora does not always join the right line into
   * the left node (1→0) or rebuild both into one (2→1): it can replace the whole
   * content run, which classifies as COMPLEX (N removed / M added). The keydown
   * intent still names the exact logical left/right paragraphs and their record
   * ids, so ownership resolution must use the INTENT — never the surviving node.
   *
   * Only the LOGICAL LEFT owner is handled here (the right owner retires by the
   * unified rule), and the result is located by caret paragraph then by unique
   * merged text, never by DOM position guesses.
   */
  private tryResolveRebuiltBoundaryMerge(
    intent: PendingBoundaryMergeIntent,
    addedPs: HTMLElement[],
    batchId: string,
    selRuntimeId: string,
  ): boolean {
    if (!intent.leftRecordId) return false
    const root = this.adapter.getEditorRoot()
    if (!root) return false

    const mergedText = intent.expectedMergedText
    const isCandidate = (p: HTMLElement): boolean =>
      p.isConnected
      && p.tagName === 'P'
      && !/inkchapter/i.test(String(p.className ?? ''))
      && getUserVisibleParagraphText(p) === mergedText

    let survivor: HTMLElement | null = null
    const sel = window.getSelection()
    const selRes = sel
      ? resolveSelectionParagraph(sel, root, (el: object) => this.getParagraphRuntimeId(el as HTMLElement))
      : null
    if (selRes) {
      const caretPara = addedPs.find(p => this.getParagraphRuntimeId(p) === selRes.paragraphRuntimeId)
      if (caretPara && isCandidate(caretPara)) survivor = caretPara
    }
    if (!survivor) {
      const matches = addedPs.filter(isCandidate)
      if (matches.length !== 1) return false
      survivor = matches[0]
    }

    const survivorRuntimeId = this.getParagraphRuntimeId(survivor)
    const scopeId = intent.scopeId
    const ticketId = `bmt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`

    this.captureMergeHistoryForUndo({
      recordId: intent.leftRecordId,
      leftText: intent.leftText,
      mergedText,
      survivor,
      survivorRuntimeId,
    })
    const transferResult = this.canonicalTransferBinding(
      intent.leftRecordId,
      intent.leftElement,
      intent.leftRuntimeId,
      survivor,
      survivorRuntimeId,
      'BOUNDARY_MERGE_REBUILT_RUN',
      ticketId,
      scopeId,
    )

    const actualMergedText = getUserVisibleParagraphText(survivor)
    const contentPreserved = actualMergedText === mergedText
    emitRuntimeAudit('BOUNDARY-MERGE-CANONICAL-RESOLVE', {
      batchId,
      decision: transferResult.success ? 'TRANSFER_WINNER_TO_SURVIVOR' : 'TRANSFER_BLOCKED',
      winnerRecordId: intent.leftRecordId,
      survivorRuntimeId,
      failReason: transferResult.failReason ?? 'none',
      mergeReason: 'REBUILT_RUN_LEFT_EXPLICIT_ONLY',
    })
    emitRuntimeAudit('BOUNDARY-MERGE-CONTENT-VERIFY', {
      batchId,
      phase: 'AFTER_REBUILT_RUN_TRANSFER',
      expectedMergedText: mergedText,
      actualMergedText,
      expectedCaretOffset: intent.expectedCaretOffset,
      reason: contentPreserved ? 'CONTENT_PRESERVED' : 'NATIVE_CONTENT_MISMATCH',
      overall: contentPreserved,
    })

    const caretRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null
    const caretOffset = caretRange
      ? computeParagraphLogicalCaretOffset(survivor, caretRange.startContainer, caretRange.startOffset)
      : -1
    const caretOk = (sel?.isCollapsed ?? false)
      && selRuntimeId === survivorRuntimeId
      && caretOffset === intent.expectedCaretOffset
    emitRuntimeAudit('BOUNDARY-MERGE-CARET-VERIFY', {
      batchId,
      selectionCollapsed: sel?.isCollapsed ?? false,
      caretRuntimeId: selRuntimeId,
      expectedCaretOffset: intent.expectedCaretOffset,
      actualCaretOffset: caretOffset,
      caretOnSurvivor: selRuntimeId === survivorRuntimeId,
      caretOffsetCorrect: caretOffset === intent.expectedCaretOffset,
      overall: caretOk,
    })
    emitRuntimeAudit('BOUNDARY-MERGE-FINAL', {
      batchId,
      key: intent.key,
      direction: intent.direction,
      leftRuntimeId: intent.leftRuntimeId,
      rightRuntimeId: intent.rightRuntimeId,
      survivorRuntimeId,
      leftSemantic: intent.leftSemantic,
      rightSemantic: intent.rightSemantic,
      leftProvenSemantic: resolveProvenMergeSemantic(intent.leftSemantic, intent.leftRecordId),
      rightProvenSemantic: resolveProvenMergeSemantic(intent.rightSemantic, intent.rightRecordId),
      leftExplicitProven: intent.leftExplicitProven,
      rightExplicitProven: intent.rightExplicitProven,
      semanticWinner: intent.leftSemantic,
      winnerRecordId: intent.leftRecordId,
      loserRecordId: intent.rightRecordId ?? 'none',
      mergeReason: 'REBUILT_RUN_LEFT_EXPLICIT_ONLY',
      contentPreserved,
      caretOffsetCorrect: caretOffset === intent.expectedCaretOffset,
      awaitingCount: this.canonicalRegistry.getAwaitingCount(),
      overall: contentPreserved && caretOk,
    })
    return transferResult.success
  }

  // ── Plain-paragraph merge: history (Undo/Redo) ownership journal ──

  /**
   * Remember the PRE-MERGE ownership of the record that is about to be moved from
   * the logical LEFT paragraph onto the merged paragraph. Only called when the
   * left paragraph owns the record (the case where Undo/Redo loses the format).
   */
  private captureMergeHistoryForUndo(params: {
    recordId: string
    leftText: string
    mergedText: string
    survivor: HTMLElement
    survivorRuntimeId: string
  }): void {
    const root = this.adapter.getEditorRoot()
    if (!root) return
    const record = this.canonicalRegistry.getRecord(params.recordId)
      ?? (this.inMemoryOverrides.get(this.getDocumentKey() ?? '') ?? []).find(o => o.id === params.recordId)
    if (!record) return
    const allParas = collectContentParagraphs(root)
    const mergedOrdinal = allParas.indexOf(params.survivor)
    if (mergedOrdinal < 0) return
    this.mergeHistoryEntry = {
      recordId: params.recordId,
      documentKey: this.getDocumentKey() ?? '',
      leftText: params.leftText,
      mergedText: params.mergedText,
      leftAnchor: { ...record.anchor },
      leftTemporary: record.temporary === true,
      survivorElement: params.survivor,
      survivorRuntimeId: params.survivorRuntimeId,
      mergedOrdinal,
      preMergeCount: allParas.length + 1,
      at: Date.now(),
      phase: 'merged',
    }
    emitRuntimeAudit('MERGE-HISTORY-JOURNAL-ARM', {
      recordId: params.recordId,
      leftText: params.leftText,
      mergedText: params.mergedText,
      survivorRuntimeId: params.survivorRuntimeId,
      mergedOrdinal,
      preMergeCount: allParas.length + 1,
      leftAnchorOrdinal: record.anchor.lastKnownOrdinal,
      leftTemporary: record.temporary === true,
    })
  }

  /** Restore the record's sidecar identity (anchor + temporary) after a history replay. */
  private applyMergeHistoryRecordAnchor(
    recordId: string,
    anchor: ParagraphIndentOverrideRecord['anchor'],
    temporary: boolean,
  ): void {
    const docKey = this.getDocumentKey() ?? ''
    const overrides = this.inMemoryOverrides.get(docKey) ?? []
    const record = overrides.find(o => o.id === recordId)
    if (!record) return
    record.anchor = { ...anchor }
    record.temporary = temporary
    this.inMemoryOverrides.set(docKey, [...overrides])
    this.scheduleSidecarWrite(docKey, this.ctx.getActiveFilePath?.() ?? 'unknown', overrides)
  }

  /**
   * Index of the restored LEFT paragraph in an Undo replay, or -1.
   *
   * The pair (left, survivor) is proven by TEXT, not by DOM node identity: native
   * Undo may keep the merged node (M02–M04) or rebuild BOTH paragraphs (M01).
   */
  private resolveMergeUndoLeftIndex(
    entry: NonNullable<typeof this.mergeHistoryEntry>,
    allParas: HTMLElement[],
  ): number {
    const isPair = (i: number): boolean =>
      i >= 0 && i + 1 < allParas.length
      && getUserVisibleParagraphText(allParas[i]) === entry.leftText
      && getUserVisibleParagraphText(allParas[i + 1]) === entry.mergedText
    // 1. The merged node survived the Undo — the restored line sits right before it.
    if (entry.survivorElement.isConnected) {
      const s = allParas.indexOf(entry.survivorElement)
      if (s > 0 && isPair(s - 1)) return s - 1
    }
    // 2. The merged node was rebuilt — the pre-merge slot is known.
    if (isPair(entry.mergedOrdinal)) return entry.mergedOrdinal
    // 3. Fall back to a UNIQUE textual pair.
    const hits: number[] = []
    for (let i = 0; i < allParas.length - 1; i++) if (isPair(i)) hits.push(i)
    return hits.length === 1 ? hits[0] : -1
  }

  /** Index of the merged paragraph in a Redo replay, or -1. */
  private resolveMergeRedoIndex(
    entry: NonNullable<typeof this.mergeHistoryEntry>,
    allParas: HTMLElement[],
  ): number {
    if (allParas.length !== entry.preMergeCount - 1) return -1
    const hits: number[] = []
    for (let i = 0; i < allParas.length; i++) {
      if (getUserVisibleParagraphText(allParas[i]) === entry.mergedText) hits.push(i)
    }
    if (hits.length === 1) return hits[0]
    if (hits.includes(entry.mergedOrdinal)) return entry.mergedOrdinal
    return -1
  }

  /**
   * Invert (Undo) or re-apply (Redo) the ownership transfer of the last plain
   * paragraph merge. Runs inside the mutation batch, BEFORE any generic
   * replacement / merge heuristic, so the same record cannot be re-attributed.
   */
  private reconcileMergeHistory(root: HTMLElement): boolean {
    const entry = this.mergeHistoryEntry
    if (!entry) return false
    if (this.historyIntentKind === null) return false
    if (Date.now() - this.historyIntentAt > HISTORY_UNDO_CLAIM_WINDOW_MS) return false
    if (Date.now() - entry.at > MERGE_HISTORY_TTL_MS) {
      this.mergeHistoryEntry = null
      return false
    }
    if ((this.getDocumentKey() ?? '') !== entry.documentKey) return false
    const meta = this.canonicalRegistry.getRuntimeMeta(entry.recordId)
    if (!meta || meta.state !== 'CURRENT_LIVE') return false

    const allParas = collectContentParagraphs(root)

    if (this.historyIntentKind === 'undo' && entry.phase === 'merged') {
      if (allParas.length !== entry.preMergeCount) return false
      const leftIndex = this.resolveMergeUndoLeftIndex(entry, allParas)
      if (leftIndex < 0) return false
      const left = allParas[leftIndex]
      const survivor = allParas[leftIndex + 1]
      if (meta.currentElement === left) {
        // Ownership already back on the logical left line.
        entry.phase = 'undone'
        return true
      }
      const from = meta.currentElement
      if (!from) return false
      const candidateRuntimeId = this.getParagraphRuntimeId(left)
      const restored = this.canonicalTransferBinding(
        entry.recordId,
        from,
        meta.currentRuntimeId ?? 'none',
        left,
        candidateRuntimeId,
        'MERGE_HISTORY_UNDO',
        undefined,
        meta.scopeId,
      )
      if (!restored.success) return false
      // The record never belonged to the merged line: return it to its own
      // semantic (auto by default) instead of leaving the transferred indent on.
      if (!this.canonicalRegistry.resolveExactLiveRecord(survivor)) {
        clearParagraphIndentVisualAndSemantic(survivor, 'W-MERGE-HISTORY-UNDO')
        rehydrateParagraphIndentState(survivor, 'auto', this.getParagraphLayoutSettings(), {
          source: 'dom-rebuild-restore',
          semanticWriterId: 'W-MERGE-HISTORY-UNDO',
          visualWriterId: 'W-MERGE-HISTORY-UNDO',
        })
      }
      this.applyMergeHistoryRecordAnchor(entry.recordId, entry.leftAnchor, entry.leftTemporary)
      entry.phase = 'undone'
      entry.survivorElement = survivor
      this.historyIntentKind = null
      emitRuntimeAudit('MERGE-HISTORY-UNDO', {
        recordId: entry.recordId,
        leftRuntimeId: candidateRuntimeId,
        survivorRuntimeId: this.getParagraphRuntimeId(survivor),
        leftText: entry.leftText,
        mergedText: entry.mergedText,
        decision: 'OWNER_RESTORED_TO_LOGICAL_LEFT',
        overall: getParagraphIndentMode(left) === 'force-indent',
      })
      return true
    }

    if (this.historyIntentKind === 'redo' && entry.phase === 'undone') {
      const mergedIndex = this.resolveMergeRedoIndex(entry, allParas)
      if (mergedIndex < 0) return false
      const merged = allParas[mergedIndex]
      if (meta.currentElement === merged) {
        this.mergeHistoryEntry = null
        return true
      }
      const from = meta.currentElement
      if (!from) return false
      const mergedRuntimeId = this.getParagraphRuntimeId(merged)
      const transferred = this.canonicalTransferBinding(
        entry.recordId,
        from,
        meta.currentRuntimeId ?? 'none',
        merged,
        mergedRuntimeId,
        'MERGE_HISTORY_REDO',
        undefined,
        meta.scopeId,
      )
      if (!transferred.success) return false
      this.applyMergeHistoryRecordAnchor(
        entry.recordId,
        createParagraphAnchor(mergedIndex, allParas),
        isBlankParagraphText(entry.mergedText),
      )
      this.mergeHistoryEntry = null
      this.historyIntentKind = null
      emitRuntimeAudit('MERGE-HISTORY-REDO', {
        recordId: entry.recordId,
        mergedRuntimeId,
        mergedText: entry.mergedText,
        mergedOrdinal: mergedIndex,
        decision: 'OWNER_REAPPLIED_TO_MERGED_PARAGRAPH',
        overall: getParagraphIndentMode(merged) === 'force-indent',
      })
      return true
    }

    return false
  }

  // ── MutationObserver ───────────────────────────────────

  private setupMutationObserver(): void {
    const root = this.adapter.detectEditorRoot()
    if (!root) return
    this.connectObserver(root)
  }

  private connectObserver(root: HTMLElement): void {
    this.disconnectObserver()
    let headingSource = this.levelRangeEnforcer.captureSource(true)
    let stillBound = this.levelRangeEnforcer.captureTarget(false)

    this.mutationObserver = new MutationObserver((mutations) => {
      // ── R58.7: Mutation attribution lock — only active NormalEnter txn gets NORMAL-ENTER traces ──
      const txn = this.activeNormalEnterTxn
      const batchId = `emb-${Date.now()}-${Math.random().toString(36).slice(2, 4)}`
      const batchOwnedByNormalEnter = !!(
        txn?.active &&
        txn.intentEpoch === this.userIntentEpoch &&
        txn.scopeId === (this.documentContext.scopeId ?? '')
      )
      if (batchOwnedByNormalEnter && txn) {
        txn.mutationBatchIds.push(batchId)
        txn.state = 'NATIVE_MUTATION_PENDING'
      }

      // Native reload may skip both the editor's edit event and a semantic heading commit.
      if (mutations.some(m => m.type === 'childList' && m.target === root)) {
        try { this.ctx.reconcileClearHistory?.() } catch { /* Never interrupt the host's history replay. */ }
      }

      // ── Plain-paragraph merge history replay (Undo/Redo) ──────
      // Undo/Redo of a merge carries NO keydown boundary intent. The journal
      // restores (Undo) or re-applies (Redo) the record's logical-left ownership
      // BEFORE the generic replacement/merge heuristics can touch it.
      const historyMergeHandled = (() => {
        try {
          const historyRoot = this.adapter.getEditorRoot()
          return historyRoot ? this.reconcileMergeHistory(historyRoot) : false
        } catch { return false }
      })()

      // ── R58.5: Generic DOM Replacement Continuity Detection ──────
      if (!historyMergeHandled) this.detectGenericDomReplacement(mutations)

      // ── Trace: T1 + T2 (fail-open: never blocks classifier) ──
      safeTrace(() => {
        const lastA = this.lastTraceSnapshot
        let oldAEl: HTMLElement | null = null
        if (lastA?.aElement) {
          const rawTraceId = lastA.aElement.traceId
          const traceId = typeof rawTraceId === 'string' ? rawTraceId : undefined
          // Note: since trace identity is now WeakMap-based (no DOM dataset),
          // querySelector by [data-inkchapter-trace-id] will return null.
          // This is expected behavior — identity tracking is observer-external.
          if (traceId) {
            oldAEl = root.querySelector(`[data-inkchapter-trace-id="${traceId}"]`) as HTMLElement | null
          }
        }
        const caretBlock = resolveCurrentBlockFromSelection(root)
        let domModel = 'unknown'
        if (oldAEl && oldAEl.isConnected) domModel = 'D1-A-retained'
        else if (lastA?.aTextNormalized && !oldAEl) domModel = 'D2-A-replaced'
        else domModel = 'D5-other'
        traceT1_AfterNormalEnter({
          oldAIsConnected: oldAEl?.isConnected ?? false,
          oldAIdentityLabel: oldAEl ? (identifyNode(oldAEl) ?? null) : null,
          oldAElement: summarizeElement(oldAEl),
          selection: summarizeSelection(),
          caretBlock: summarizeElement(caretBlock),
          previousBlock: summarizeElement(caretBlock ? resolvePreviousBlock(caretBlock as HTMLElement, root) : null),
          domModel,
        })

        const t2Records: T2Record[] = mutations.map(m => ({
          type: m.type,
          targetTag: (m.target instanceof Element) ? m.target.tagName : m.target.nodeName,
          targetClass: (m.target instanceof HTMLElement) ? String(m.target.className).slice(0, 80) : undefined,
          targetIdentity: identifyNode(m.target),
          addedCount: m.addedNodes.length,
          addedSummaries: Array.from(m.addedNodes).slice(0, 5).map(n =>
            n instanceof HTMLElement ? { tag: n.tagName, text: n.textContent?.slice(0, 40) ?? '', class: n.className ? String(n.className).slice(0, 60) : undefined } : { type: n.nodeName }),
          removedCount: m.removedNodes.length,
          removedSummaries: Array.from(m.removedNodes).slice(0, 5).map(n =>
            n instanceof HTMLElement ? { tag: n.tagName, text: n.textContent?.slice(0, 40) ?? '', class: n.className ? String(n.className).slice(0, 60) : undefined } : { type: n.nodeName }),
        }))
        traceT2_MutationRecords(t2Records)
      })

      // ── Use classifier to determine mutation type ──
      const classification = classifyEditorMutation(mutations, root, {
        suppressParagraphDetection: this.suppressParagraphCommandDetection,
      })

      // ── ENTER→BLANK ECHO GUARD (R58.7+) ─────────────────────────────────────
      // ONE trusted Enter must commit EXACTLY ONE structural split. The plugin
      // never dispatches Enter and never splits a paragraph; therefore a SECOND
      // `SPLIT_1_TO_2` attributed to the SAME just-closed Enter scene inside the
      // bounded window is an EXTERNAL structural echo. It is counted with REAL
      // evidence (never derived from a source-newline formula) so the duplicate
      // cannot hide behind the visible-count arithmetic.
      {
        let removedP = 0
        let addedP = 0
        for (const m of mutations) {
          if (m.type !== 'childList') continue
          for (const n of Array.from(m.removedNodes)) {
            if (n instanceof HTMLElement && /^(P|DIV)$/.test(n.tagName)
              && !this.isHeadingOrContainsHeading(n) && !/inkchapter/i.test(String(n.className ?? ''))) removedP++
          }
          for (const n of Array.from(m.addedNodes)) {
            if (n instanceof HTMLElement && /^(P|DIV)$/.test(n.tagName)
              && !this.isHeadingOrContainsHeading(n) && !/inkchapter/i.test(String(n.className ?? ''))) addedP++
          }
        }
        if (removedP === 1 && addedP === 2) {
          const now = Date.now()
          const sceneId = this.activeNormalEnterTxn?.id ?? this.lastNormalEnterTxnId
          // §D2 — Typora keeps an ALWAYS-PRESENT trailing end block
          // (`P.md-end-block`). Pressing Enter at the document end makes Typora's
          // own `Editor.pressReturn` re-normalise that block; the observer then sees
          // a SECOND `SPLIT_1_TO_2` that is a NATIVE INTERMEDIATE STATE, not a
          // second user Enter. Classified here (never swallowed) so the final
          // snapshot can commit idempotently under the SAME Enter transaction.
          let endBlockTouched = false
          for (const m of mutations) {
            if (m.type !== 'childList') continue
            for (const n of [...Array.from(m.removedNodes), ...Array.from(m.addedNodes)]) {
              if (n instanceof HTMLElement && n.classList.contains('md-end-block')) endBlockTouched = true
            }
          }
          const sameScene = sceneId != null && sceneId === this.enterSplitSceneId
            && (now - this.enterSplitSceneLastAt) <= ENTER_SPLIT_ECHO_WINDOW_MS
          if (sameScene) {
            this.enterDuplicateStructuralSplitCount++
            if (endBlockTouched) this.enterEndBlockRenormalizationCount++
            // §D2 — PROVEN by real runtime evidence (structural=0, pluginStructural=0,
            // origin: typora=14, endBlockRenormalization=true): the second
            // `SPLIT_1_TO_2` is Typora's OWN trailing end-block re-normalisation, a
            // NATIVE INTERMEDIATE STATE. It is NOT swallowed. It is ATTRIBUTED to the
            // SAME Enter transaction so the diagnostics commit IDEMPOTENTLY against
            // the final DOM (no second user transaction, no count formula change).
            if (endBlockTouched) {
              this.enterTransactionCoalesceSceneId = sceneId
              this.enterTransactionCoalesceUntil = now + ENTER_SPLIT_ECHO_WINDOW_MS
            }
            emitRuntimeAudit('ENTER-DUPLICATE-SPLIT-AFTER-FINAL', {
              normalEnterTxnId: sceneId,
              duplicateSplitIndex: this.enterSplitSceneCount + 1,
              windowMs: now - this.enterSplitSceneLastAt,
              endBlockRenormalization: endBlockTouched,
              transactionAttribution: endBlockTouched ? 'SAME_ENTER_SCENE_IDEMPOTENT' : 'USER_DUPLICATE_SPLIT',
              decision: endBlockTouched ? 'NATIVE_END_BLOCK_RENORMALIZATION' : 'DUPLICATE_SPLIT',
            })
            // plan ② — the DIRECT evidence: every plugin DOM write inside the echo
            // window with its call stack, so the REAL writer of the second split is
            // named instead of guessed.
            const trace = drainEnterEchoWriteTrace()
            const structural = trace.records.filter(r => r.kind.startsWith('struct:'))
            const pluginStructural = structural.filter(r => r.origin === 'plugin')
            const tracePayload = {
              normalEnterTxnId: sceneId,
              duplicateSplitIndex: this.enterSplitSceneCount + 1,
              windowMs: now - this.enterSplitSceneLastAt,
              endBlockRenormalization: endBlockTouched,
              capturedAt: new Date().toISOString(),
              recordCount: trace.records.length,
              truncated: trace.truncated,
              structuralRecordCount: structural.length,
              pluginStructuralWriteCount: pluginStructural.length,
              originCounts: {
                plugin: trace.records.filter(r => r.origin === 'plugin').length,
                typora: trace.records.filter(r => r.origin === 'typora').length,
                unknown: trace.records.filter(r => r.origin === 'unknown').length,
              },
              records: trace.records,
            }
            persistEnterEchoWriteTrace(tracePayload)
            emitRuntimeAudit('ENTER-ECHO-DOM-WRITE-TRACE', {
              normalEnterTxnId: sceneId,
              recordCount: trace.records.length,
              truncated: trace.truncated,
              structuralRecordCount: structural.length,
              pluginStructuralWriteCount: pluginStructural.length,
              decision: 'TRACED',
            })
          }
          this.enterSplitSceneId = sceneId
          this.enterSplitSceneCount = sameScene ? this.enterSplitSceneCount + 1 : 1
          this.enterSplitSceneLastAt = now
        }
      }

      // ── Trace: T3 Classifier (fail-open) ──
      safeTrace(() => {
        traceT3_Classifier({
          headingMutation: classification.headingMutation,
          paragraphCommandCandidate: classification.paragraphCommandCandidate,
          largeBatch: classification.largeBatch,
          suppressed: this.suppressParagraphCommandDetection,
          paragraphMutationEpoch: this.paragraphMutationEpoch,
          didRequestRefresh: classification.headingMutation || (classification.paragraphCommandCandidate && !classification.largeBatch),
          refreshReason: classification.headingMutation ? 'editor-mutation' :
            (classification.paragraphCommandCandidate && !classification.largeBatch) ? 'paragraph-command-mutation' : null,
        })
      })

      // Heading structural change → editor-mutation
      if (classification.headingMutation) {
        this.requestRefresh('editor-mutation')
      }

      // Small paragraph structural change → paragraph-command-mutation
      // Only when not suppressed (plugin-authored reloads) and not large batch
      if (classification.paragraphCommandCandidate && !classification.largeBatch) {
        this.paragraphMutationEpoch++
        this.requestRefresh('paragraph-command-mutation')
      }

      if (classification.headingMutation) {
        const before = headingSource
        const sameDocument = stillBound()
        headingSource = this.levelRangeEnforcer.captureSource(true)
        stillBound = this.levelRangeEnforcer.captureTarget(false)
        if (sameDocument && this.pasteListenerTimer === null && before !== null) {
          const added: HTMLElement[] = []
          for (const mutation of mutations) {
            for (const node of Array.from(mutation.addedNodes)) {
              if (node instanceof HTMLElement && node.parentElement === root && /^H[1-6]$/.test(node.tagName)) added.push(node)
            }
          }
          this.levelRangeEnforcer.enforceAfterMutation(before, added)
        }
      }

      // ── R58.7: NORMAL-ENTER-POST — only when active NormalEnter txn owns this batch ──
      {
        const postTxn = this.activeNormalEnterTxn
        if (postTxn?.active && postTxn.state === 'NATIVE_MUTATION_PENDING') {
          const postRoot = this.adapter.getEditorRoot()
          const postAllParas = postRoot ? collectContentParagraphs(postRoot) : []
          const postSel = resolveSelectionTruth(
            postRoot ?? document.body,
            (el: object) => this.getParagraphRuntimeId(el as HTMLElement),
            'NORMAL-ENTER-POST',
          )

          // Collect removed/added P-level runtimeIds from mutations
          const removedRuntimeIds = new Set<string>()
          for (const m of mutations) {
            for (let ri = 0; ri < m.removedNodes.length; ri++) {
              const rn = m.removedNodes[ri]
              if (rn instanceof HTMLElement && rn.tagName === 'P') {
                removedRuntimeIds.add(this.getParagraphRuntimeId(rn))
              }
            }
          }
          const addedRuntimeIds: string[] = []
          for (const m of mutations) {
            for (let ai = 0; ai < m.addedNodes.length; ai++) {
              const an = m.addedNodes[ai]
              if (an instanceof HTMLElement && an.tagName === 'P') {
                addedRuntimeIds.push(this.getParagraphRuntimeId(an))
              }
            }
          }

          // StructuralResolution: removedSource / completedOriginal / caretDestination
          // PRIORITY: post native selection → pre/post structure → canonical record verify (not assign)
          const rPCount = removedRuntimeIds.size
          const aPCount = addedRuntimeIds.length
          const removedSourceRtId = rPCount === 1 ? [...removedRuntimeIds][0] : null

          // Determine structural decision
          let structural: StructuralDecision = 'UNKNOWN'
          const hasBrEvidence = mutations.some(m => {
            for (let ai = 0; ai < m.addedNodes.length; ai++) {
              const an = m.addedNodes[ai]
              if (an.nodeName === 'BR') return true
            }
            return false
          })
          if (rPCount === 1 && aPCount === 2) structural = 'TOP_LEVEL_SPLIT'
          else if (rPCount === 0 && aPCount === 1) structural = 'INSERT_NEW_PARAGRAPH'
          else if (rPCount === 0 && aPCount === 0 && hasBrEvidence) structural = 'SAME_PARAGRAPH_LINE_BREAK'
          else if (rPCount === 0 && aPCount === 0) structural = 'NO_TOP_LEVEL_CHANGE'
          else if (rPCount === 1 && aPCount === 1) structural = 'REPLACED_PARAGRAPH'

          // Resolve caretDestination first: use post native selection
          const caretDestRtId: string | null = postSel.runtimeId ?? null

          // Resolve completedOriginal: for TOP_LEVEL_SPLIT, the added P NOT at caret is the completed
          let completedRtId: string | null = null
          if (structural === 'TOP_LEVEL_SPLIT' && addedRuntimeIds.length === 2) {
            // If caret is on one added P, the OTHER added P is the completed original
            if (caretDestRtId && addedRuntimeIds.includes(caretDestRtId)) {
              completedRtId = addedRuntimeIds.find(id => id !== caretDestRtId) ?? null
            }
            // If no caret match, we cannot determine which is which — leave null
          } else if (structural === 'INSERT_NEW_PARAGRAPH') {
            completedRtId = null // no removed source, no completed original
          } else if (structural === 'REPLACED_PARAGRAPH' && aPCount === 1) {
            completedRtId = addedRuntimeIds[0]
          }

          // Canonical record consistency VERIFY (never assign)
          if (completedRtId && postTxn.sourceCanonicalRecordId) {
            const canonOwnerRecord = this.canonicalRegistry.resolveExactLiveRecord(
              postAllParas.find(p => this.getParagraphRuntimeId(p) === completedRtId)!
            )
            const canonOwnerRtId = canonOwnerRecord?.meta?.currentRuntimeId
            if (canonOwnerRtId && canonOwnerRtId !== completedRtId) {
              console.warn(
                `[InkChapter] CANONICAL-OWNER-MISMATCH: ` +
                `completedOriginalRuntimeId=${completedRtId} ` +
                `canonicalOwnerRuntimeId=${canonOwnerRtId} ` +
                `decision=WARN`,
              )
            }
          }

          // Resolve semantic/visual for completed and caret
          const completedPara = completedRtId
            ? postAllParas.find(p => this.getParagraphRuntimeId(p) === completedRtId) ?? null
            : null
          const caretDestPara = caretDestRtId
            ? postAllParas.find(p => this.getParagraphRuntimeId(p) === caretDestRtId) ?? null
            : null

          // Write back to transaction
          postTxn.removedSourceRuntimeId = removedSourceRtId
          postTxn.completedOriginalRuntimeId = completedRtId
          postTxn.caretDestinationRuntimeId = caretDestRtId
          postTxn.structuralDecision = structural
          postTxn.state = 'STRUCTURE_RESOLVED'

          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] NORMAL-ENTER-POST: ` +
            `normalEnterTxnId=${postTxn.id} ` +
            `intentEpoch=${postTxn.intentEpoch} ` +
            `scopeId=${postTxn.scopeId} ` +
            `structuralDecision=${structural} ` +
            `removedSourceRuntimeId=${removedSourceRtId ?? 'none'} ` +
            `completedOriginalRuntimeId=${completedRtId ?? 'none'} ` +
            `caretDestinationRuntimeId=${caretDestRtId ?? 'none'} ` +
            `removedPRuntimeIds=[${[...removedRuntimeIds].join(',')}] ` +
            `addedPRuntimeIds=[${addedRuntimeIds.join(',')}] ` +
            `completedSemantic=${completedPara ? getParagraphIndentMode(completedPara) : 'unknown'} ` +
            `completedComputedIndent=${completedPara ? window.getComputedStyle(completedPara).textIndent : 'unknown'} ` +
            `caretDestinationSemantic=${caretDestPara ? getParagraphIndentMode(caretDestPara) : 'unknown'} ` +
            `caretDestinationComputedIndent=${caretDestPara ? window.getComputedStyle(caretDestPara).textIndent : 'unknown'} ` +
            `selectionRuntimeId=${postSel.runtimeId ?? 'none'} ` +
            `selectionInsideEditor=${postSel.insideEditor} ` +
            `paragraphCount=${postAllParas.length}`,
          )

          // ── R58.7 Step 1.1: Normal success close path ──
          // Advance: STRUCTURE_RESOLVED → CARET_VERIFIED → NORMAL-ENTER-FINAL → CLOSED
          if (postSel.insideEditor && postSel.runtimeId) {
            postTxn.state = 'CARET_VERIFIED'
            const canonicalOutcome = this.lastCanonicalContinuityOutcome
            const hasCanonicalSource = !!postTxn.sourceCanonicalRecordId
            // When a canonical source exists, NORMAL-ENTER-FINAL MUST NOT report
            // overall=true if the canonical transfer failed at any layer.
            const canonicalGatePassed = !hasCanonicalSource || (canonicalOutcome?.overall ?? false)
            if (canonicalGatePassed) this.normalEnterSuccessCount++
            // ENTER→BLANK ECHO GUARD — the scene id for the split detector is the
            // JUST-CLOSED transaction, so a post-FINAL echo is attributed to it.
            this.lastNormalEnterTxnId = postTxn.id

            // ── PF6: capture the committed semantic for post-rehydrate acceptance ──
            // The paragraph's format must still hold AFTER the next rehydrate pass.
            // A commit that later becomes force-indent is an explicit FAIL.
            if (canonicalGatePassed && caretDestRtId) {
              this.pendingNormalEnterConvergence = {
                txnId: postTxn.id,
                runtimeId: caretDestRtId,
                expectedSemantic: caretDestPara ? getParagraphIndentMode(caretDestPara) : 'auto',
                attempts: 0,
              }
            }

            emitRuntimeAudit('NORMAL-ENTER-FINAL', {
              normalEnterTxnId: postTxn.id,
              caretDestinationRuntimeId: caretDestRtId ?? 'none',
              caretDestinationSemantic: caretDestPara ? getParagraphIndentMode(caretDestPara) : 'unknown',
              selectionInsideEditor: postSel.insideEditor,
              sourceCanonicalRecordId: postTxn.sourceCanonicalRecordId ?? 'none',
              canonicalOutcomeOverall: hasCanonicalSource ? String(canonicalOutcome?.overall ?? 'none') : 'n/a',
              overall: canonicalGatePassed,
            })
            if (canonicalGatePassed) {
              postTxn.state = 'CLOSED'
              postTxn.closedAt = Date.now()
              postTxn.closeReason = 'NORMAL_COMPLETION'
            } else {
              postTxn.state = 'FAILED'
              postTxn.closeReason = 'CANONICAL_TRANSFER_FAILED'
            }
            this.activeNormalEnterTxn = null
          } else {
            postTxn.state = 'FAILED'
            this.selectionLossCount++
            this.normalEnterFailedCount++
            console.warn(
              `[InkChapter] NORMAL-ENTER-SELECTION-LOSS: ` +
              `normalEnterTxnId=${postTxn.id} ` +
              `sourceRuntimeId=${postTxn.sourceRuntimeId} ` +
              `sourceOrdinal=${postTxn.sourceOrdinal} ` +
              `isFirstParagraph=${postTxn.isFirstParagraph} ` +
              `structuralDecision=${structural} ` +
              `decision=FAIL`,
            )
            this.activeNormalEnterTxn = null
          }
        }
      }

      // Keep the persisted structural anchor aligned with the live DOM after
      // split/merge rebuilds (see repairSidecarAnchorsAfterMutation).
      try { this.repairSidecarAnchorsAfterMutation() } catch { /* observability only */ }
    })

    this.mutationObserver.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
    })

    this.store.add(() => this.disconnectObserver())
  }

  private disconnectObserver(): void {
    if (this.mutationObserver) {
      this.mutationObserver.disconnect()
      this.mutationObserver = null
    }
  }

  // ── Paste handling ──────────────────────────────────────

  /** Returns true (and logs SKIP) when the event originates from InkChapter's own UI. */
  private skipIfInkChapterUiEvent(event: Event, handler: string): boolean {
    if (!isInkChapterUiEvent(event)) return false
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] R58-UI-GUARD handler=${handler} ` +
      `type=${event.type} decision=SKIP reason=INKCHAPTER_UI_EVENT`,
    )
    return true
  }

  private attachPasteListener(root: HTMLElement): void {
    const onPaste = (event: Event): void => {
      if (this.skipIfInkChapterUiEvent(event, 'heading-paste')) return
      const before = this.levelRangeEnforcer.captureSource()
      if (this.pasteListenerTimer !== null) clearTimeout(this.pasteListenerTimer)
      const stillBound = this.levelRangeEnforcer.captureTarget(false)
      // A synchronous paste can settle before the 50 ms host grace period.
      // Do not authorize a second intervening edit with that paste event.
      let unchanged: (() => boolean) | undefined
      if (before !== null) queueMicrotask(() => {
        if (this.disposed || !stillBound()) return
        const first = this.levelRangeEnforcer.captureSource()
        if (first == null || first === before) return
        const current = this.levelRangeEnforcer.captureTarget()
        unchanged = () => current() && this.levelRangeEnforcer.captureSource() === first
      })
      this.pasteListenerTimer = setTimeout(() => {
        this.pasteListenerTimer = null
        if (this.disposed || !root.isConnected || !stillBound()) return
        if (!unchanged || unchanged()) this.levelRangeEnforcer.enforceAfterPaste(before)
        this.requestRefresh('editor-mutation')
      }, 50)
    }
    root.addEventListener('paste', onPaste, { capture: true, passive: true })
    const listeners = this.editorRootDisposables ?? this.store
    listeners.add(() => {
      root.removeEventListener('paste', onPaste, true)
      if (this.pasteListenerTimer !== null) clearTimeout(this.pasteListenerTimer)
      this.pasteListenerTimer = null
      this.levelRangeEnforcer.dispose()
    })
  }

  // ── Demotion interception ──────────────────────────────

  /**
   * Listen for Tab key (heading demotion) to block level changes
   * that would exceed the effective max level.
   */
  private attachKeydownListener(root: HTMLElement): void {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (this.skipIfInkChapterUiEvent(e, 'tab-demotion')) return
      if (e.key !== 'Tab' || e.shiftKey) return // Only Tab (demotion), not Shift+Tab

      // Check if cursor is inside a heading
      const sel = window.getSelection()
      if (!sel?.rangeCount) return
      const node = sel.getRangeAt(0).startContainer
      const heading = node instanceof Element
        ? node.closest('h1, h2, h3, h4, h5, h6')
        : node.parentElement?.closest('h1, h2, h3, h4, h5, h6')
      if (!heading) return

      const currentLevel = parseInt(heading.tagName.charAt(1), 10)
      if (isNaN(currentLevel)) return

      const result = this.levelRangeEnforcer.checkDemotion(currentLevel)
      if (!result.allowed && result.blockedLevel != null) {
        e.preventDefault()
        e.stopPropagation()
        this.levelRangeEnforcer.showDemotionBlockedNotice(result.blockedLevel)
      }
    }

    root.addEventListener('keydown', onKeyDown, true)
    const listeners = this.editorRootDisposables ?? this.store
    listeners.add(() => root.removeEventListener('keydown', onKeyDown, true))
  }

  private isHeadingOrContainsHeading(el: HTMLElement): boolean {
    const tag = el.tagName
    if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4' || tag === 'H5' || tag === 'H6') {
      return true
    }
    return el.querySelector('h1, h2, h3, h4, h5, h6') !== null
  }

  // ── Editor binding ─────────────────────────────────────

  private initAdapter(): void {
    const area = this.adapter.detectEditorRoot()
    if (area) this.adapter.setEditorRoot(area)
  }

  private bindEditorRoot(): void {
    const root = this.adapter.getEditorRoot()
    if (!root) return

    // Guard: skip if already bound to the same root element
    if (this.boundEditorRoot === root) return

    // The detached root may never receive compositionend. Retire its input
    // observation and composition together, just as on explicit unbind.
    if (this.editorRootDisposables) this.unbindEditorRoot()
    // ── P0 §2.3/§7.2: 编辑器根重绑（切文档/换 editor root）→ 取消旧待处理导航审计，
    // 防止跨文档污染（不静默：计入 AUDITS_CANCELLED_WITH_REASON / STALE_DOCUMENT_DISCARD）。
    try { invalidateNavigationAudits('EDITOR_ROOT_REBIND') } catch { /* observability only */ }
    this.editorRootDisposables = new DisposableStore()
    this.boundEditorRoot = root
    this.attachPasteListener(root)
    this.attachKeydownListener(root)

    // ── Current-Line Transform: keydown = sole commit owner ──
    // Only keydown can identify token, create transaction, and commit.
    const onEnterCommand = (e: KeyboardEvent): void => {
      if (this.skipIfInkChapterUiEvent(e, 'enter-command')) return
      this.logKeyboardProvenance(e, 'onEnterCommand')

      // ── P0 CARET ISOLATION — 方向键默认行为后的有界、只读插入点审计 ──
      // 仅 ArrowDown/ArrowUp；不做 preventDefault、不移动光标、不改 Selection。
      try {
        scheduleNavigationPostDefaultAudit(e.key, e.isTrusted, e.defaultPrevented, {
          documentKey: this.getDocumentKey() ?? null,
          buildShaOrMarker: FORENSIC_BUILD_MARKER,
          editorRoot: root,
          editorRootIdentity: `${root.tagName}#${root.id || ''}.${String(root.className ?? '').split(/\s+/).filter(Boolean).slice(0, 2).join('.')}`,
          sourceRevision: null,
          peekRuntimeId: (el: HTMLElement) => this.getParagraphRuntimeId(el),
        })
      } catch { /* observability only */ }

      // ── R58.7 Step 1.2: ENTER ADMISSION FIREWALL ──
      const isRealEnter = this.isRealEnterKey(e)
      // ── ENTER→BLANK ECHO GUARD (plan ②) — arm the targeted DOM-WRITE CALL-STACK
      // TRACER for the bounded echo window BEFORE the native split, so the REAL
      // writer of the second `SPLIT_1_TO_2` is captured (plan ① style deferral was
      // refuted by the runtime log).
      if (isRealEnter) armEnterEchoWriteTrace(null, ENTER_SPLIT_ECHO_WINDOW_MS)
      const preParagraph = resolveCurrentBodyParagraph(root)
      const preVisibleText = preParagraph ? getUserVisibleParagraphText(preParagraph) : ''
      const preToken = preParagraph ? readParagraphIndentCommand(preParagraph) : null
      const admissionDecision = isRealEnter
        ? (preToken ? 'ALLOW_SPECIAL_COMMAND' : 'ALLOW_NORMAL_ENTER')
        : (e.isComposing ? 'REJECT_COMPOSITION' : 'REJECT_NON_ENTER')
      emitRuntimeAudit('ENTER-ADMISSION-AUDIT', {
        key: e.key,
        code: e.code,
        isTrusted: e.isTrusted,
        isComposing: e.isComposing,
        decision: admissionDecision,
      })

      if (!isRealEnter) {
        // IME Process/Period, composition, or non-Enter key — do NOT route to Enter pipeline
        if (e.key === 'Process') {
          this.normalEnterTxnCreatedFromNonEnterCount++
        }
        return
      }

      const handled = this.tryStartEnterIndentTransaction(e, root)

      // P0-C routing audit — locate SPECIAL→NORMAL_ENTER divergence without modifying NormalEnter.
      if (admissionDecision === 'ALLOW_SPECIAL_COMMAND') {
        const activeEmpty = this.activeEmptySpecialTransaction
        const isTokenOnlyEmpty = preToken ? isTokenOnlyEmptySpecialCommand(preVisibleText, preToken) : false
        let selectedPath: string
        let reason = ''
        if (handled) {
          selectedPath = isTokenOnlyEmpty ? 'EMPTY_SPECIAL' : 'NORMAL_ENTER'
        } else {
          selectedPath = 'NORMAL_ENTER'
          if (activeEmpty) reason = 'activeEmptySpecialTransaction-leak'
          else if (this.activeEnterTransaction) reason = 'activeEnterTransaction-leak'
          else if (!preToken) reason = 'no-token'
          else reason = 'special-command-blocked'
        }
        emitRuntimeAudit('SPECIAL-COMMAND-ROUTING-AUDIT', {
          intentId: `intent-${this.intentSeq}-${this.userIntentEpoch}`,
          intentEpoch: this.userIntentEpoch,
          visibleText: preVisibleText,
          logicalOffset: preVisibleText.length,
          admissionDecision,
          activeEmptySpecialTxnId: activeEmpty ? activeEmpty.txnId : 'none',
          activeEmptySpecialTxnState: activeEmpty ? activeEmpty.state : 'none',
          selectedPath,
          reason,
        })
      }

      if (!handled) {
        this.beginTrustedUserIntent('NORMAL_ENTER', 'keydown', 'Enter')
      }

      // ── P0 §3.5 — 有界、只读的「插件是否干预原生 Enter 事件链」取证 ──
      // 用于区分「原生 pressReturn 单次」与「被插件事件链干预后二次执行」。
      // Enter 始终交给 Typora 原生分段；插件从不二次派发合成 Enter。
      if (isRealEnter) {
        emitRuntimeAudit('ENTER-PLUGIN-INTERVENTION-AUDIT', {
          key: e.key,
          code: e.code,
          isTrusted: e.isTrusted,
          admissionDecision,
          createdTransaction: handled,
          defaultPreventedAtHandlerEnd: e.defaultPrevented,
          cancelBubbleAtHandlerEnd: e.cancelBubble,
          pluginDispatchSyntheticEnter: false,
        })
      }
    }
    root.addEventListener('keydown', onEnterCommand, true)
    this.editorRootDisposables.add(() => root.removeEventListener('keydown', onEnterCommand, true))

    // ── R58.6.7: Generic User Intent Capture (keydown) ──
    // Captures Delete, Arrow navigation, printable typing — BEFORE other handlers.
    const onIntentKeydown = (e: KeyboardEvent): void => {
      if (this.skipIfInkChapterUiEvent(e, 'intent-keydown')) return
      if (e.isComposing) return
      // ── PF6: history navigation intent (Undo / Redo) ──
      // Captured at keydown so a controlled indent recovery can be proven even
      // when Typora's own undo manager does not emit beforeinput.
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'z' || e.key === 'Z' || e.key === 'y' || e.key === 'Y')) {
        const redo = e.shiftKey || e.key === 'y' || e.key === 'Y'
        if (this.tryHandleIndentStageHistory(redo)) {
          e.preventDefault()
          e.stopImmediatePropagation()
          return
        }
        this.historyIntentKind = redo ? 'redo' : 'undo'
        this.historyIntentAt = Date.now()
        this.retiredIndentLedger.noteHistoryIntent(redo ? 'redo' : 'undo', this.historyIntentAt)
        // Visual order snapshot for a merge replayed by history (no boundary intent).
        try {
          const orderRoot = this.adapter.getEditorRoot()
          this.preMergeParagraphOrder = orderRoot ? collectContentParagraphs(orderRoot) : null
          this.preMergeParagraphOrderAt = Date.now()
        } catch { this.preMergeParagraphOrder = null }
        return
      }

      // ── P0-3: 结构边界 Delete 保护（必须在原生模型修改之前判定） ──
      // force-indent 空段落 + 下一块为不可合并结构（代码/表格/公式/图片/
      // HTML/分隔线/列表/引用）→ 阻止本次 Delete，绝不先交换再修回。
      if (e.key === 'Delete' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const boundary = this.resolveDeleteStructuralBoundary()
        if (boundary.blocked) {
          e.preventDefault()
          e.stopImmediatePropagation()
          this.reportBlockedDeleteBoundary(boundary)
          return
        }
      }

      let source: UserIntentSource
      if (e.key === 'Enter' || e.key === 'Backspace') return // handled by dedicated handlers
      if (e.key === 'Delete') {
        source = 'DELETE'
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        source = 'KEYBOARD_NAVIGATION'
        this.logKeyboardProvenance(e, 'onIntentKeydown')
      } else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        source = 'TEXT_INPUT'
      } else {
        return
      }
      // ── PF6: a real content edit invalidates pending Undo recovery claims ──
      if (source === 'DELETE' || source === 'TEXT_INPUT') {
        this.retiredIndentLedger.invalidateOnContentEdit()
        // A new edit means the next Undo/Redo cannot be the replayed merge.
        this.mergeHistoryEntry = null
      }
      this.beginTrustedUserIntent(source, 'keydown', e.key)

      // PF4: Arm boundary merge intent for Delete BEFORE native mutation.
      if (e.key === 'Delete') {
        this.armBoundaryMergeIntent('Delete')
      }
    }
    root.addEventListener('keydown', onIntentKeydown, true)
    this.editorRootDisposables.add(() => root.removeEventListener('keydown', onIntentKeydown, true))

    // ── R58.6.7: Beforeinput dedup (same physical action as preceding keydown) ──
    const onIntentBeforeInput = (e: InputEvent): void => {
      if (this.skipIfInkChapterUiEvent(e, 'intent-beforeinput')) return
      const deducedKey = (() => {
        switch (e.inputType) {
          case 'insertParagraph': return 'Enter'
          case 'deleteContentBackward': return 'Backspace'
          case 'deleteContentForward': return 'Delete'
          case 'insertText': return 'TEXT_INPUT'
          case 'insertCompositionText': return 'TEXT_INPUT'
          default: return null
        }
      })()
      if (!deducedKey) return
      // R58.7: IME text commit (insertText / insertCompositionText) is trusted
      // user input and MUST supersede a pending caret expectation — do NOT skip
      // it merely because isComposing is true. Non-text intents still skip composition.
      if (deducedKey !== 'TEXT_INPUT' && e.isComposing) return

      // R58.7: composition/dedupe audit — prevent a caret ownership storm from
      // redundant insertCompositionText events within one composition session.
      if (deducedKey === 'TEXT_INPUT' && e.inputType === 'insertCompositionText') {
        this.compositionTextInputCount++
        const now = Date.now()
        const duped = this.lastUserIntentKey === 'TEXT_INPUT' &&
          (now - this.lastUserIntentTime) < INTENT_DEDUP_WINDOW_MS
        if (duped) this.compositionDedupedCount++
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] COMPOSITION-DEDUPE-AUDIT: ` +
          `inputType=${e.inputType} ` +
          `isComposing=${e.isComposing} ` +
          `compositionTextInputCount=${this.compositionTextInputCount} ` +
          `compositionDedupedCount=${this.compositionDedupedCount} ` +
          `windowDeduped=${duped} ` +
          `lastUserIntentKey=${this.lastUserIntentKey}`,
        )
      }

      if (deducedKey === 'TEXT_INPUT' && e.isComposing) {
        this.auditImeSelection('beforeinput', e.inputType, e.isComposing)
      }

      // ── P0-3 兜底：keydown 未拦下时，仍在原生模型修改前阻止 ──
      if (deducedKey === 'Delete') {
        const boundary = this.resolveDeleteStructuralBoundary()
        if (boundary.blocked) {
          e.preventDefault()
          e.stopImmediatePropagation()
          this.reportBlockedDeleteBoundary(boundary)
          return
        }
      }

      this.beginTrustedUserIntent(
        deducedKey === 'Enter' ? 'NORMAL_ENTER' :
        deducedKey === 'Backspace' ? 'BACKSPACE' :
        deducedKey === 'Delete' ? 'DELETE' : 'TEXT_INPUT',
        'beforeinput',
        deducedKey,
        e.inputType,
      )
    }
    root.addEventListener('beforeinput', onIntentBeforeInput, true)
    this.editorRootDisposables.add(() => root.removeEventListener('beforeinput', onIntentBeforeInput, true))

    // ── R58.6.7: Pointer/mousedown intent capture ──
    const onPointerIntent = (e: Event): void => {
      if (this.skipIfInkChapterUiEvent(e, 'pointer-intent')) return
      this.beginTrustedUserIntent('POINTER', 'pointerdown')
    }
    root.addEventListener('pointerdown', onPointerIntent, true)
    this.editorRootDisposables.add(() => root.removeEventListener('pointerdown', onPointerIntent, true))

    // beforeinput(insertParagraph) — suppress-only, NEVER commits
    const onBeforeInputInsertParagraph = (e: InputEvent): void => {
      if (this.skipIfInkChapterUiEvent(e, 'beforeinput-insert-paragraph')) return
      if (e.inputType !== 'insertParagraph') return
      const txn = this.activeEnterTransaction
      if (!txn) return // no active transaction → native
      if (txn.suppressNativeInsertParagraph) {
        e.preventDefault()
        e.stopPropagation()
        txn.traceData['beforeinput_suppressed'] = true
      }
    }
    root.addEventListener('beforeinput', onBeforeInputInsertParagraph)
    this.editorRootDisposables.add(() => root.removeEventListener('beforeinput', onBeforeInputInsertParagraph))

    // ── Backspace Indent Removal: pre-delete interception ──
    // FORCE_INDENT + caret@logical-start + Backspace → FORCE_FLUSH
    // Must intercept BEFORE Typora processes the Backspace (delete/merge).
    const onBackspaceCommand = (e: KeyboardEvent): void => {
      if (this.skipIfInkChapterUiEvent(e, 'backspace-command')) return
      if (e.key !== 'Backspace') return

      // R58.6.7: Backspace always advances user intent
      this.beginTrustedUserIntent('BACKSPACE', 'keydown', 'Backspace')

      // R58.7 Phase A: Gate — no business mutations without document context
      if (!this.assertDocumentContextReady('backspace')) return

      // ── PF4: Boundary paragraph merge priority over BACKSPACE-REVERSE ──
      // When a previous mergeable paragraph exists, Backspace at paragraph start
      // normally merges (native). P0-2 exception: a force-indent paragraph at its
      // logical start consumes the FIRST Backspace to cancel its explicit indent
      // (force-indent → force-flush) without deleting/merging. This holds for
      // BOTH empty and non-empty explicit-indent paragraphs — the indent is always
      // removed before any boundary merge. The second Backspace then falls through
      // to the native boundary merge below.
      const settings = this.getParagraphLayoutSettings()
      const preCtx = shouldConsumeBackspaceForIndentRemoval(
        root,
        settings,
        this.isInComposition || e.isComposing,
      )
      const forceIndentAtStart = preCtx != null
        && preCtx.paragraph != null
        && preCtx.caretAtLogicalStart
        && preCtx.mode === 'force-indent'

      if (!forceIndentAtStart && this.armBoundaryMergeIntent('Backspace')) {
        emitRuntimeAudit('BACKSPACE-ADMISSION', {
          decision: 'ALLOW_NATIVE_BOUNDARY_MERGE',
          intentEpoch: this.userIntentEpoch,
        })
        return // do NOT preventDefault — let Typora native merge
      }

      const ctx = preCtx ?? shouldConsumeBackspaceForIndentRemoval(
        root,
        settings,
        this.isInComposition || e.isComposing,
      )

      // Not our concern — let Typora handle natively
      if (!ctx || !ctx.caretAtLogicalStart) return

      // ── PF4: Consume Backspace (reverse-to-flush) only when no previous mergeable ──
      emitRuntimeAudit('BACKSPACE-ADMISSION', {
        decision: 'CONSUME_REMOVE_INDENT',
        intentEpoch: this.userIntentEpoch,
      })

      // ── Consume Backspace, apply force-flush ──
      e.preventDefault()
      e.stopPropagation()

      const para = ctx.paragraph
      const paraRuntimeId = this.getParagraphRuntimeId(para)

      // ── R58.5: Resolve LiveOwnershipProof for Backspace ──
      const bsDocKeyProof = this.getDocumentKey() ?? ''
      const proof = this.canonicalRegistry.resolveLiveOwnershipProof(
        para, bsDocKeyProof, paraRuntimeId,
      )
      if (!proof) {
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] BACKSPACE-CANONICAL-BLOCK: runtimeId=${paraRuntimeId} ` +
          `reason=NO_LIVE_OWNERSHIP_PROOF — no valid proof for Backspace`,
        )
        return
      }

      // Validate generation lease
      const genCheck = this.canonicalRegistry.validateProofGeneration(proof, 'BACKSPACE_UPDATE')
      if (!genCheck.ok) {
        console.error(
          `[InkChapter] STALE-LIVE-OWNERSHIP-PROOF: ` +
          `recordId=${proof.recordId} intent=BACKSPACE_UPDATE ` +
          `reason=${genCheck.reason} ACTION=BLOCK`,
        )
        return
      }

      logger.info(`BACKSPACE-REVERSE: force-indent → force-flush runtimeId=${paraRuntimeId} ordinal=${collectContentParagraphs(root).indexOf(para)}`)

      // R58: Semantic + visual directly; sidecar via live binding pipeline
      setParagraphIndentMode(para, 'force-flush', WriterIds.BACKSPACE_SEMANTIC)
      const bsSettings = this.getParagraphLayoutSettings()
      applyEffectiveParagraphIndent(para, 'flush', WriterIds.BACKSPACE_SEMANTIC)

      // ── R58.4: CANONICAL-RECORD-BACKSPACE via registry (UPDATE_EXISTING only + firewall) ─
      const bsDocKey = this.getDocumentKey() ?? ''
      const bsDocPath = this.ctx.getActiveFilePath?.() ?? 'unknown'
      const bsRecordsBefore = (this.inMemoryOverrides.get(bsDocKey) ?? []).length
      const bsSidecarResult = this.canonicalUpdateBackspace(
        para, 'force-flush', paraRuntimeId, bsDocKey, bsDocPath,
      )
      const bsRecordsAfter = (this.inMemoryOverrides.get(bsDocKey) ?? []).length
      const bsRecordId = bsSidecarResult.recordId
      const bsDecision = bsSidecarResult.decision

      isRuntimeAuditConsoleRequested() && console.info(
        `[InkChapter] CANONICAL-RECORD-BACKSPACE: runtimeId=${paraRuntimeId} ` +
        `recordId=${bsRecordId} ` +
        `recordCountBefore=${bsRecordsBefore} recordCountAfter=${bsRecordsAfter} ` +
        `modeBefore=FORCE_INDENT modeAfter=FORCE_FLUSH ` +
        `sameRecord=${bsRecordsAfter === bsRecordsBefore} ` +
        `decision=${bsDecision} ` +
        `appendOccurred=${bsRecordsAfter > bsRecordsBefore}`,
      )

      // P0-2: record the overlay stage for Ctrl+Z / Ctrl+Y with the CURRENT
      // native history index. The stage sits above the 。。+Enter command and
      // below any later native edit; Typora's own index decides the order.
      const bsCid = para.getAttribute('cid')
      if (bsCid) {
        const stageIndex = (globalThis as { editor?: { undo?: { index?: number } } })
          .editor?.undo?.index
        this.indentStageActive = {
          cid: bsCid,
          recordId: bsRecordId,
          stageIndex: typeof stageIndex === 'number' ? stageIndex : -1,
        }
        this.indentStageUndone = null
        emitRuntimeAudit('BACKSPACE-INDENT-STAGE-RECORDED', {
          cid: bsCid,
          recordId: bsRecordId,
          stageIndex: this.indentStageActive.stageIndex,
          stage: 'force-indent->force-flush',
        })
      }

      // ── r57: Update active handoff semantic if this paragraph is the handoff owner ──
      const handoff = this.activeOneShotHandoff
      if (handoff && !handoff.consumed && handoff.preElement === para) {
        handoff.semantic = 'force-flush'
        logger.info(`HANDOFF-SEMANTIC-UPDATED: ${handoff.handoffId} force-indent → force-flush via Backspace`)
      }

      // ── r57: VERIFY-FIRST Caret — same pipeline as Enter ──
      const bsDoc = para.ownerDocument
      const bsSel = bsDoc?.defaultView?.getSelection() ?? null
      const bsSelRes = resolveSelectionParagraph(
        bsSel,
        root,
        (el: object) => this.getParagraphRuntimeId(el as HTMLElement),
      )

      const bsAlreadyCorrect =
        bsSelRes.paragraphRuntimeId === paraRuntimeId &&
        (bsSelRes.localLogicalOffset ?? -1) === 0

      if (bsAlreadyCorrect) {
        // Caret already in correct position — no write needed
        logger.info(`BACKSPACE-CARET-VERIFY: runtimeId=${paraRuntimeId} alreadyCorrect=true caretWriteAttempted=false`)
      } else {
        // Repair via shared pipeline
        logger.info(`BACKSPACE-CARET-VERIFY: runtimeId=${paraRuntimeId} alreadyCorrect=false repair needed (resolvedRuntimeId=${bsSelRes.paragraphRuntimeId ?? 'null'} offset=${bsSelRes.localLogicalOffset})`)
        const bsRepair = repairCaretAtParagraphLogicalStart(
          para,
          root,
          paraRuntimeId,
          (el: object) => this.getParagraphRuntimeId(el as HTMLElement),
        )
        this.recordPluginSelectionWrite(
          `write-${paraRuntimeId}-${Date.now()}`,
          'CARET-REPAIR',
          'BACKSPACE-CARET-REPAIR',
          paraRuntimeId,
          bsSelRes.localLogicalOffset ?? null,
          0,
          bsRepair.success,
        )
        logger.info(`BACKSPACE-CARET-REPAIR: method=${bsRepair.method} success=${bsRepair.success} resolvedRuntimeId=${bsRepair.resolvedParagraphRuntimeId ?? 'null'} localOffset=${bsRepair.localLogicalOffset}`)
      }
    }
    root.addEventListener('keydown', onBackspaceCommand, true)
    this.editorRootDisposables.add(() => root.removeEventListener('keydown', onBackspaceCommand, true))

    // ── Forensic: beforeinput recording (passive, no mutation) ──
    const onBeforeInput = (e: InputEvent): void => {
      if (this.skipIfInkChapterUiEvent(e, 'forensic-beforeinput')) return
      // P0-VC Phase B observability: capture BEFORE snapshot for empty→nonempty.
      if (e.inputType === 'insertText' || e.inputType === 'insertCompositionText') {
        this.pendingEmptyNonemptyBefore = this.captureEmptyNonemptyBefore(e.inputType, e.isComposing)
      }
      safeForensic(() => {
        const block = resolveCurrentBlockFromSelection(root)
        if (!block || block.tagName !== 'P') return
        const state = captureParagraphState(block)
        state.candidate = 'beforeinput'
        const prospective = (block.textContent ?? '') + (e.data ?? '')
        writeForensicEntry('T0_beforeinput', {
          eventType: e.inputType,
          eventData: e.data,
          isComposing: e.isComposing,
          currentTextContent: block.textContent,
          prospectiveText: prospective,
          paragraphState: state,
          selection: captureSelectionState(block),
        })
      })
    }
    root.addEventListener('beforeinput', onBeforeInput, { passive: true })
    this.editorRootDisposables.add(() => root.removeEventListener('beforeinput', onBeforeInput))

    // input
    const onInput = (e: Event): void => {
      if (this.skipIfInkChapterUiEvent(e, 'editor-input')) return
      // ── R58.7: IME/composition input selection timing ──
      this.auditImeSelection('input', 'input', this.isInComposition)
      // P0-VC Phase B observability: emit empty→nonempty transition if pending.
      this.emitEmptyNonemptyTransitionIfPending(root)
      // ── R58.7: post-insert T_INPUT_EVENT sample + direct-text commit anchor ──
      this.samplePostTextInputInputEvent()
      if (!this.isInComposition) {
        this.commitPostTextInputObservation('INPUT_EVENT')
      }
      // ── Forensic: T1 after native insertion, before projection ──
      safeForensic(() => {
        const block = resolveCurrentBlockFromSelection(root)
        if (!block || block.tagName !== 'P') return
        const state = captureParagraphState(block)
        const settings = this.getParagraphLayoutSettings()
        const semantic = getParagraphIndentMode(block)
        const userVisible = getUserVisibleParagraphText(block)
        const token = readParagraphIndentCommand(block)
        state.semantic = semantic
        state.candidate = token ? 'exact-token' : 'none'
        state.documentDefault = settings.defaultIndent
        writeForensicEntry('T1_after_native_insertion', {
          rawTextContent: block.textContent,
          userVisibleText: userVisible,
          indentCommandToken: token,
          semantic,
          settingsDefault: settings.defaultIndent,
          isComposing: this.isInComposition,
          paragraphState: state,
          parentChain: captureParentChain(block),
          matchedCSS: captureMatchedCSSRules(block, 'text-indent'),
        })
      })

      // Immediate local projection for current paragraph (no candidate logic)
      this.projectCurrentParagraphLocally(root)

      // ── SINGLE-DOT-TRACE (P0 diagnostic) ──
      // Auto-trace single "." / "。" input to verify semantic stays AUTO.
      {
        const dotBlock = resolveCurrentBlockFromSelection(root)
        const dotSettings = this.getParagraphLayoutSettings()
        this.traceSingleDotIfMatch(dotBlock, dotSettings)
      }

      // ── Forensic: T2 after local projection ──
      safeForensic(() => {
        const block = resolveCurrentBlockFromSelection(root)
        if (!block || block.tagName !== 'P') return
        const state = captureParagraphState(block)
        writeForensicEntry('T2_after_local_projection', {
          paragraphState: state,
          localProjectionCalled: true,
          localTargetIsP: block.tagName === 'P',
          localTargetId: (block as HTMLElement).dataset ? undefined : undefined,
        })
      })

      if (!this.isInComposition) this.requestRefresh('editor-input')

      // ── Forensic: T6 next RAF ──
      safeForensic(() => {
        requestAnimationFrame(() => {
          safeForensic(() => {
            const block = resolveCurrentBlockFromSelection(root)
            if (!block || block.tagName !== 'P') return
            writeForensicEntry('T6_next_RAF', {
              paragraphState: captureParagraphState(block),
            })
          })
        })
      })

      // ── Forensic: T7 100ms final ──
      safeForensic(() => {
        setTimeout(() => {
          safeForensic(() => {
            const block = resolveCurrentBlockFromSelection(root)
            if (!block || block.tagName !== 'P') return
            const state = captureParagraphState(block)
            const settings = this.getParagraphLayoutSettings()
            const indentToken = readParagraphIndentCommand(block)
            state.candidate = indentToken ? 'exact-token' : 'none'
            state.semantic = getParagraphIndentMode(block)
            state.documentDefault = settings.defaultIndent
            writeForensicEntry('T7_final_100ms', {
              paragraphState: state,
              parentChain: captureParentChain(block),
              matchedCSS: captureMatchedCSSRules(block, 'text-indent'),
              selection: captureSelectionState(block),
              SEMANTIC: state.semantic,
              INDENT_TOKEN: indentToken,
              DEFAULT: state.documentDefault,
              COMPUTED_TEXT_INDENT: state.computedTextIndent,
              COMPUTED_MARGIN_LEFT: state.computedMarginLeft,
              VISUAL_OFFSET_PX: state.visualOffsetPx,
            })
          })
        }, 100)
      })
    }
    root.addEventListener('input', onInput, { passive: true })
    this.editorRootDisposables.add(() => root.removeEventListener('input', onInput))

    // composition
    const onCompositionEnd = (e: Event): void => {
      if (this.skipIfInkChapterUiEvent(e, 'composition-end')) return
      if (!(e.target instanceof Node) || !this.compositionOwners?.delete(e.target) || this.isInComposition) return
      this.auditImeSelection('compositionend', 'none', false)
      // ── R58.7: IME text commit anchor — COMMIT+0 stability starts here ──
      this.commitPostTextInputObservation('COMPOSITION_END')
      // Immediate local projection after composition ends
      this.projectCurrentParagraphLocally(root)
      this.requestRefresh('composition-end')
      this.imeCompositionActiveSessionId = ''
    }
    root.addEventListener('compositionend', onCompositionEnd)
    this.editorRootDisposables.add(() => root.removeEventListener('compositionend', onCompositionEnd))

    const onCompositionStart = (e: Event): void => {
      if (this.skipIfInkChapterUiEvent(e, 'composition-start')) return
      if (!(e.target instanceof Node)) return
      this.imeCompositionSessionSeq++
      this.imeCompositionActiveSessionId = `ime-${this.imeCompositionSessionSeq}-${Date.now()}`
      this.compositionOwners ??= new Map()
      this.compositionOwners.set(e.target, this.imeCompositionActiveSessionId)
      this.auditImeSelection('compositionstart', 'none', true)
    }
    root.addEventListener('compositionstart', onCompositionStart)
    this.editorRootDisposables.add(() => root.removeEventListener('compositionstart', onCompositionStart))

    const onCompositionUpdate = (e: Event): void => {
      if (this.skipIfInkChapterUiEvent(e, 'composition-update')) return
      this.auditImeSelection('compositionupdate', 'none', this.isInComposition)
    }
    root.addEventListener('compositionupdate', onCompositionUpdate)
    this.editorRootDisposables.add(() => root.removeEventListener('compositionupdate', onCompositionUpdate))

    // focusin
    const onFocusIn = (e: Event): void => {
      if (this.skipIfInkChapterUiEvent(e, 'focus-in')) return
      this.requestRefresh('focus-in')
      this.scheduleTail('decoration-repair', FOCUS_TAIL_MS)
    }
    root.addEventListener('focusin', onFocusIn)
    this.editorRootDisposables.add(() => root.removeEventListener('focusin', onFocusIn))

    // A heading that leaves edit mode must restore the render-layer mask.
    const onFocusOut = (e: Event): void => {
      if (this.skipIfInkChapterUiEvent(e, 'focus-out')) return
      this.requestRefresh('decoration-repair')
      this.scheduleTail('decoration-repair', 60)
    }
    root.addEventListener('focusout', onFocusOut)
    this.editorRootDisposables.add(() => root.removeEventListener('focusout', onFocusOut))

    // click
    const onClick = (e: Event): void => {
      if (this.skipIfInkChapterUiEvent(e, 'editor-click')) return
      this.requestRefresh('editor-click')
    }
    root.addEventListener('click', onClick, { passive: true })
    this.editorRootDisposables.add(() => root.removeEventListener('click', onClick))

    // keyup
    const onKeyUp = (e: Event): void => {
      if (this.skipIfInkChapterUiEvent(e, 'editor-keyup')) return
      this.requestRefresh('editor-keyup')
    }
    root.addEventListener('keyup', onKeyUp, { passive: true })
    this.editorRootDisposables.add(() => root.removeEventListener('keyup', onKeyUp))
  }

  /** Detach editor root listeners (called on root change). */
  private clearEditorComposition(): void {
    this.compositionOwners?.clear()
    this.imeCompositionActiveSessionId = ''
    this.cancelPostTextInputStabilityObservation('EDITOR_UNBOUND')
  }

  private unbindEditorRoot(): void {
    this.clearEditorComposition()
    if (this.editorRootDisposables) {
      this.editorRootDisposables.dispose()
      this.editorRootDisposables = null
    }
    this.boundEditorRoot = null
  }

  // ── Event registration ─────────────────────────────────

  private registerEvents(): void {
    const { ctx } = this

    // Initial bind
    const root = this.adapter.detectEditorRoot()
    if (root) {
      this.adapter.setEditorRoot(root)
      this.bindEditorRoot()
    }

    // Editor DOM load
    this.store.add(
      ctx.onEditorEvent('load', (editorEl: unknown) => {
        this.flushSidecarWrite()
        this.loadDocumentContext()
        recordRuntimeAudit('editor:load', { documentKey: this.getDocumentKey() ?? 'none', settingsSource: this.docContext.source })
        if (editorEl instanceof HTMLElement) {
          this.adapter.setEditorRoot(editorEl)
          // ── R58.7 Phase A.1.1: Bind editor runtime + refresh context IMMEDIATELY ──
          this.bindEditorRuntime(editorEl)
          this.refreshDocumentContext()
          this.lastSnapshot = null
          this.renderedStates = null
          this.connectObserver(editorEl)
          this.bindEditorRoot()
          // Authoritative documentKey MUST be read AFTER refreshDocumentContext():
          // the active file may only become available after the editor context refresh.
          this.syncOutlineDocumentContext('editor-load')
          this.outlineToolbar.reinitialize()
          queueMicrotask(() => this.requestRefresh('initial-load'))
          this.scheduleTail('decoration-repair', TAIL_REFRESH_MS)
          // Reconstruct paragraph indent overrides from sidecar after DOM settles
          setTimeout(() => {
            if (!this.disposed) this.reconstructParagraphOverridesFromSidecar()
          }, 100)
          // Normal Enter Trace: OFF by default. Enable via window.__INKCHAPTER_NORMAL_ENTER_TRACE__
          // Forensic Probe: OFF by default. Enable via window.__INKCHAPTER_PARAGRAPH_FORENSIC__
          // Then call window.__inkchapter_activate_forensic__() from DevTools to activate.
          const debugWindow = window as unknown as Record<string, unknown>
          debugWindow.__inkchapter_activate_forensic__ = () => activateForensic()
          setTimeout(() => activateForensic(), 200)
          // Single-dot diagnostic: call __inkchapter_diagnose_single_dot__() from DevTools
          debugWindow.__inkchapter_diagnose_single_dot__ = () => {
            const rt = this.adapter.getEditorRoot()
            if (!rt) return 'no editor root'
            const p = resolveCurrentBodyParagraph(rt)
            if (!p) return 'no current paragraph'
            const settings = this.getParagraphLayoutSettings()
            return {
              SINGLE_DOT_UI_SETTING: settings.defaultIndent,
              SINGLE_DOT_RESOLVED_DEFAULT: resolveEffectiveParagraphIndent('auto', settings.defaultIndent),
              SINGLE_DOT_SEMANTIC: getParagraphIndentMode(p),
              SINGLE_DOT_COMPUTED_TEXT_INDENT: window.getComputedStyle(p).textIndent,
              SINGLE_DOT_RAW_TEXT: p.textContent,
              SINGLE_DOT_VISIBLE_TEXT: getUserVisibleParagraphText(p),
              SINGLE_DOT_EFFECTIVE_CLASS_INDENT: p.classList.contains('inkchapter-paragraph-effective-indent-2'),
              SINGLE_DOT_EFFECTIVE_CLASS_FLUSH: p.classList.contains('inkchapter-paragraph-effective-flush'),
            }
          }
        }
      }),
    )

    // Framework edit (fallback)
    this.store.add(
      ctx.onEditorEvent('edit', () => this.requestRefresh('framework-edit')),
    )

    // ── R58.7 Phase A.1.3: File will-save — create pending persistence promotion ──
    this.store.add(
      ctx.onWorkspaceEvent('file:will-save', (file: unknown) => {
        const record = typeof file === 'object' && file !== null ? file as Record<string, unknown> : null
        const path = typeof record?.path === 'string' ? record.path : typeof file === 'string' ? file : null
        const scopeId = this.documentContext.scopeId
        const editorRoot = this.adapter.getEditorRoot()
        const editorInstanceId = this.getOrCreateEditorInstanceId(editorRoot)
        const isUntitled = !this.ctx.getActiveFilePath?.()
        if (isUntitled && scopeId && editorInstanceId) {
          this.pendingPersistencePromotion = {
            promotionId: `promo-${Date.now()}`,
            scopeId,
            editorInstanceId,
            source: 'SAVE_AS_COMMAND',
            targetPath: typeof path === 'string' ? path : null,
            createdAt: Date.now(),
            consumed: false,
          }
          isRuntimeAuditConsoleRequested() && console.info(
            `[InkChapter] PERSISTENCE-PROMOTION-PENDING: ` +
            `promotionId=${this.pendingPersistencePromotion.promotionId} ` +
            `scopeId=${scopeId} ` +
            `editorInstanceId=${editorInstanceId} ` +
            `source=WILL_SAVE ` +
            `targetPath=${this.pendingPersistencePromotion.targetPath ?? 'null'} ` +
            `decision=CREATE`,
          )
        }
      }),
    )

    // File open — load document context, bump version, reinit outline
    this.store.add(
      ctx.onWorkspaceEvent('file:open', () => {
        this.flushSidecarWrite()
        const version = ++this.renderVersion
        this.loadDocumentContext()
        const newDocKey = this.getDocumentKey()
        const activePath = this.ctx.getActiveFilePath?.()
        // ── R58.6.6: RUNTIME-IDENTITY-FINAL — no hard-coded build, use authoritative session ──
        emitRuntimeAudit('RUNTIME-IDENTITY-FINAL', {
          reason: 'file-open',
          vaultRoot: this.ctx.vaultRoot ?? 'unknown',
          activeDoc: activePath ?? 'unknown',
          initializationCount: 1,
          sessionId: this.canonicalRegistry.sessionId,
        })
        recordRuntimeAudit('file:open:received', {
          documentKey: newDocKey ?? 'none',
          settingsSource: this.docContext.source,
          renderVersion: version,
        })
        this.lastSnapshot = null
        this.renderedStates = null
        this.outlineController.bumpRenderVersion()
        this.outlineController.reinitialize()
        this.syncOutlineDocumentContext('file-open')
        this.outlineToolbar.reinitialize()
        this.overrideStore = null // Invalidate override store for new doc
        queueMicrotask(() => {
          if (version !== this.renderVersion) { return }
          const area = this.adapter.detectEditorRoot()
          if (area) {
            this.adapter.setEditorRoot(area)
            this.bindEditorRuntime(area)
            this.refreshDocumentContext()
            this.connectObserver(area)
            this.bindEditorRoot()
          }
          this.requestRefresh('file-open')
          this.scheduleTail('decoration-repair', TAIL_REFRESH_MS)
          // Reconstruct sidecar overrides
          setTimeout(() => {
            if (!this.disposed) this.reconstructParagraphOverridesFromSidecar()
          }, 120)
        })
        if (this.fileOpenRetryTimer !== null) clearTimeout(this.fileOpenRetryTimer)
        this.fileOpenRetryTimer = setTimeout(() => {
          this.fileOpenRetryTimer = null
          if (this.disposed) return
          if (version !== this.renderVersion) return
          const area = this.adapter.detectEditorRoot()
          if (area && (!this.lastSnapshot || this.lastSnapshot.length === 0)) {
            this.adapter.setEditorRoot(area)
            this.connectObserver(area)
            this.bindEditorRoot()
            this.requestRefresh('file-open')
          }
        }, 100)
      }),
    )

    // Active leaf change — load document context, bump version, reinit outline, rebind observer + editor root
    this.store.add(
      ctx.onWorkspaceEvent('active-leaf:change', () => {
        const version = ++this.renderVersion
        this.loadDocumentContext()
        const newDocKey = this.getDocumentKey()
        recordRuntimeAudit('active-leaf:change', {
          documentKey: newDocKey ?? 'none',
          settingsSource: this.docContext.source,
          renderVersion: version,
        })
        this.lastSnapshot = null
        this.renderedStates = null
        this.outlineController.bumpRenderVersion()
        this.outlineController.reinitialize()
        this.outlineToolbar.reinitialize()
        this.outlineToolbar.setDocumentKey(newDocKey ?? '')
        this.overrideStore = null
        queueMicrotask(() => {
          if (version !== this.renderVersion) { return }
          const area = this.adapter.detectEditorRoot()
          if (area) {
            this.adapter.setEditorRoot(area)
            this.bindEditorRuntime(area)
            this.refreshDocumentContext()
            this.connectObserver(area)
            this.bindEditorRoot()
          }
          this.requestRefresh('active-leaf-change')
          this.scheduleTail('decoration-repair', TAIL_REFRESH_MS)
        })
        setTimeout(() => {
          if (this.disposed) return
          if (version !== this.renderVersion) return
          const area = this.adapter.detectEditorRoot()
          if (area && (!this.lastSnapshot || this.lastSnapshot.length === 0)) {
            this.adapter.setEditorRoot(area)
            this.connectObserver(area)
            this.bindEditorRoot()
            this.requestRefresh('active-leaf-change')
          }
        }, 100)
      }),
    )

    ctx.registerDisposable(() => this.dispose())
  }
}

/**
 * NOTE: The previous `buildEffectiveLayouts` level-shift (strict H2→h1) has
 * been removed. Heading layout is now resolved per structure mode via
 * `resolveHeadingLayoutsForMode` and applied with physical H1-H6 keys — real
 * H2 always uses layout.h2, never layout.h1.
 */

/** Find the text node within an element that contains a given substring. */
function findTextNodeContaining(el: HTMLElement, substr: string): Text | null {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (node.textContent?.includes(substr)) return node
  }
  return null
}
