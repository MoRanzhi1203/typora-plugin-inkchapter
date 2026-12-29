import { reconcileNativeHeadings } from './infrastructure/native-heading-history'
import { documentPropertyActions } from './modules/document-property-actions'
import { documentPropertiesDialog } from './modules/document-properties-dialog'
import { DocumentPropertiesSession } from './modules/document-properties-session'
import { resolveHeadingChecks } from './settings/independent-controls'
import { bindFileListSummaries } from './infrastructure/file-tree-node'
import { bindHostGuides } from './infrastructure/host-guides'
import { codeLanguageOf } from './document-utilities/diagnostic-resources'
import { readDocumentStructure } from './document-utilities/document-structure-reader'
import { bindForeground, dismissDialog, installHints } from './utils/ui-interaction'
import { isRuntimeAuditConsoleRequested } from './core/audit-console'
import { beginImageEdit, bindPairedNames } from './modules/image-selection'
import { bindTableCaptionGap } from './heading-numbering/caption-dom-adapter'
import './style.scss'
import { writeNumberedCopy } from './infrastructure/exclusive-export'
import type { SourceLease, SourcePatch } from './infrastructure/document-source-transaction'
import { SourceSession, inkchapterRendererId } from './modules/source-session'
import { migrateLegacyIndentMarkers } from './heading-numbering/paragraph-layout-store'
import { imagePlacementCandidate } from './image-management/image-placement-candidate'
import { appendGalleryImage, inlineDocumentIssue, insertImageTokens } from './image-management/image-source-insertion'
import { transferMessage } from './image-management/image-batch'
import { libraryImageDirectory } from './image-management/local-library'
import { prepareInsertedImages, recordPublicCopy, saveImageCopies, type ImageProof } from './image-management/gallery-transfer'
import { migrationPathExists } from './image-management/migration-path-exists'
import { readLocal, bindInlineFiles, imageObjectName, imageInsertionPoint, inlineFileTokens, convertImageReferences, verifyImageTargets, MissingLocalImage, RemoteImageReadError, insertedLocalImages, inspectImageBytes, validateImageData, type InlineOperation } from './image-management/image-inline'
import { figureBindings, firstFigureName } from './image-management/managed-figure'
import type { FirstFigureName } from './image-management/image-caption'
import { editImage, imageAt } from './image-management/image-properties'
import { buildImageReferencePanel, type ImagePanelPreferences, type ImageSelection } from './image-management/document-image-list'
import { DocumentTabState } from './infrastructure/document-binding'
import { isPathInside, parseMarkdownImageReferences } from './image-management/image-asset-model'
import { legacyTag } from './heading-numbering/object-number-persistence'
import { bindNumberedSelection } from './heading-numbering/numbered-selection'
import { numberedCopy, numberedCopyAction } from './modules/numbered-copy'
import { failure } from './core/feedback-issue'
import { Plugin } from '@typora-community-plugin/core'
import { InkChapterPluginSettings } from './settings/inkchapter-plugin-settings'
import type { InkChapterSettings, InkChapterUiSettings } from './settings/settings-model'
import type { HeadingLevelRangeSettings, SpecialHeadingNumberingSettings, FormatLibrary } from './heading-numbering/heading-types'
import type { CaptionSettings } from './heading-numbering/caption-system'
import { DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS, resolveUiSettings } from './settings/default-settings'
import { planAgentFixes } from './document-utilities/agent-fix-plan'
import { Libraries, githubConnection } from './resources/libraries'
import { attachDocuments } from './settings/document-actions'
import { describe } from './infrastructure/document-version-io'
import { fileKey } from './infrastructure/document-file-watch'
import { managedStatus } from './resources/documents'
import { LibraryCenter } from './settings/document-library'
import { resourceSummary } from './resources/actions'
import { galleryResource } from './resources/model'
import type { Resource } from './resources/model'
import { CapabilityRegistry } from './core/capability-registry'
import { headingRules } from './modules/heading-rules'
import { liveHeadingFrame } from './modules/heading-exceptions'
import { objectPolicies } from './modules/object-policies'
import { objectRules } from './modules/object-rules'
import { UiConfiguration } from './settings/ui-configuration'
import { ModuleManager } from './core/module-manager'
import { bindModuleQueries } from './core/module-actions'
import * as bundledCatalog from './modules/catalog.json'
import { bindBuiltins, type ModuleSpec } from './core/module-runtime'
import { selectionAction } from './modules/document-selection'
import { imageListActions } from './modules/image-list-actions'
import { imageEditAction } from './modules/image-actions'
import { outlineActions } from './modules/outline-actions'
import { headingActions } from './modules/heading-source-actions'
import { diagnosticLocate, diagnosticPanel } from './modules/diagnostic-actions'
import { captionActions, objectConflict } from './modules/numbering-actions'
import { formulaAction } from './modules/formula-action'
import { foldActions, foldCommand } from './modules/code-fold-actions'
import { addAgentPage } from './agent-bridge/page'
import { assetServices } from './agent-bridge/assets'
import { remoteServices } from './agent-bridge/remote'
import { InkChapterSettingsHome } from './settings/inkchapter-settings-home'
import { registerHostCompatibility } from './settings/host-compatibility'
import { InkChapterUiSettingTab } from './settings/inkchapter-ui-setting-tab'
import type { GalleryHost } from './settings/gallery-browser'
import { ImageManagementSettingTab } from './settings/image-management-setting-tab'
import { applyImagePolicy, imagePolicy, resolveImageSettings, type ImageRemoteProfile, type ImageSettings, type ImageSaveLocation, type ImageShareMode } from './image-management/image-settings'
import { ImageScopeStore } from './image-management/image-scope-store'
import { ImageDocumentScopeService } from './image-management/image-document-scope-service'
import { ImageInsertionController } from './image-management/image-insertion-controller'
import {
  WindowsDpapiCredentialStore,
  migrateLegacyPicGoToken,
  resolveCredentialReferenceId,
  type ImageCredentialStatus,
  type ImageCredentialStore,
} from './image-management/image-credential-store'
import {
  githubErrorMessage, testGitHubConnection,
  type GitHubConnectionTestResult,
} from './image-management/github-connection-test'
import { initializeImageLibrary, inspectImageLibraryTarget } from './image-management/image-library-inspection'
import { pickFolderNative } from './infrastructure/folder-picker'
import { pickImageFileNative } from './image-management/image-file-picker'
import { createImageCacheService } from './image-management/image-cache-service'
import { ImageOfflineService } from './image-management/image-offline-service'
import { bindImageHostDataDirectory, resolveImageDataPaths } from './image-management/image-data-paths'
import { ImageAssetService } from './image-management/image-asset-service'
import { ImageTransferTaskStore } from './image-management/image-transfer-task-store'
import { GallerySelection } from './image-management/gallery-selection'
import { GitHubImageSession } from './image-management/github-image-session'
import { ImageUploadService } from './image-management/image-upload-service'
import { ImageDownloadService } from './image-management/image-download-service'
import { downloadDocumentRemoteImages } from './image-management/document-remote-download'
import { ImageContextMenuDownload } from './image-management/image-context-menu-download'
import {
  applyReferenceDestination, encodeImageFilePath,
  inlineImageMarkdown,
  relativeMarkdownImagePath,
  selectMarkdownImageReference,
} from './image-management/image-reference-rewrite'
import {
  TYPORA_CUSTOM_UPLOADER,
  applyTyporaUploaderRuntime,
  findNodeExecutable,
  restoreTyporaUploaderFromLatestBackup,
  switchTyporaUploaderToInkChapter,
} from './image-management/typora-uploader-switch'
import { repositoryPreferences } from './image-management/repository-preferences'
import { repositoryAccess } from './image-management/repository-access'
import { globalPolicy } from './image-management/global-image-policy'
import { policyEditor } from './image-management/image-policy-edit'
import { storageReader } from './image-management/library-overview'
import { buildImageLibraryCenter, type ImageLibraryView } from './image-management/image-library-center'
import { findImagePathConflicts, inspectDirectoryUsage, resolveImagePlacement } from './image-management/image-path-policy'
import { deliverImageDocument, exportSharePackage } from './image-management/image-share-package'
import { findShareDocument, importSharePackage } from './image-management/image-share-import'
import { installedUploader } from './image-management/uploader-access'
import { projectAccess } from './image-management/project-access'
import { ImageProjectMigrationController, collectOpenDocumentSnapshot } from './image-management/image-project-migration-controller'
import { DocumentImageBatchService, verifiedBatchLocations } from './image-management/document-image-batch-service'
import type { BatchReferenceKnowledge } from './image-management/document-image-batch'
import type { DocumentHubImageSummary } from './document-utilities/document-hub-model'
import type { parseImageSourceOccurrences } from './document-utilities/document-resource-scanner'
import {
  FRAMEWORK_RIBBON_ENABLE_CLASS,
  INKCHAPTER_RIBBON_HIDDEN_CLASS,
  applyRibbonHiddenClass,
  resolveRibbonHidden,
} from './settings/ribbon-visibility'
import { managedHeadingPrefix, protectHeadingNumbers, protectSourceHeadings } from './heading-numbering/managed-heading-edit'
import { HeadingNumberingService } from './heading-numbering/heading-numbering-service'
import { transferStatus, treeRoot } from './modules/file-actions'
import { navigationActions } from './modules/navigation-actions'
import { activateNativeToc, activateOutlineFolding, insertTocCommand } from './modules/navigation'
import type { ServiceContext } from './heading-numbering/heading-numbering-service'
import { HeadingDomAdapter } from './infrastructure/heading-dom-adapter'
import {
  markdownOpener,
  guardReloadRedo,
  invokeEditorUndo,
  invokeEditorRedo,
  readEditorUndoStackLength,
  type TyporaUndoApi,
} from './infrastructure/typora-adapter'
import { HeadingNumberingSettingTab } from './settings/heading-numbering-setting-tab'
import {
  NumberingPersistenceService,
  type NumberingSyncResult,
} from './heading-numbering/numbering-persistence-service'
import {
  ObjectNumberPersistenceService,
  type ObjectNumberSyncResult,
} from './heading-numbering/object-number-persistence-service'
import { selectObjectPreset } from './heading-numbering/object-numbering-presets'
import { migrateObjectNumberingConfig } from './heading-numbering/object-numbering-settings'
import {
  adaptObjectNumberingConfigsFromSource,
  type ObjectNumberingFormatExplicit,
} from './heading-numbering/object-numbering-format-adaptation'
import type { ObjectNumberingConfigs } from './heading-numbering/object-number-persistence'
import { renderNumberedDocx } from './infrastructure/numbered-docx'
import { formatNumberingConflictSummary } from './heading-numbering/heading-number-conflict-check'

import { CaptionService } from './heading-numbering/caption-service'
import { bindFormulaImageExport } from './heading-numbering/formula-native-export'
import { bindFormulaDocxExport } from './heading-numbering/formula-native-docx'
import { bindNumberedHtml, exportNumbers } from './heading-numbering/numbered-native-export'
import { ExportLayout } from './heading-numbering/export-layout'
import { openObjectManager, type ObjectSelection } from './heading-numbering/object-manager-dialog'
import { writePlainText, readClipboardHost } from './infrastructure/text-clipboard'
import { copyObjectMarkdown, planObjectChange, type ObjectCopy } from './heading-numbering/object-management'
import type { DocumentObject } from './heading-numbering/document-object-registry'
import { bindReferenceNavigation, objectContextTarget, objectLinkLocations, openReferenceDialog, referenceCaret } from './heading-numbering/object-reference-dialog'
import { bindReferenceTarget, planReferenceInsertion } from './heading-numbering/object-reference-edit'
import { professionalExport } from './heading-numbering/document-typography'
import { TypographyControl, isDocumentTitle, documentTypography, exportTypography } from './heading-numbering/typography-control'
import { localImageResolver, wordImageSelection } from './infrastructure/export-local-image'
import { bindPngCapture } from './infrastructure/png-capture'
import { bindWordLayout, wordImagePlan } from './infrastructure/word-layout'
import type { CaptionServiceContext } from './heading-numbering/caption-service'
import { getMathJaxHookCallStats } from './heading-numbering/mathjax-render-input-hook'
import { DocumentNumberingCoordinator } from './heading-numbering/document-numbering-coordinator'
import { CaptionPopover, captionTitles } from './heading-numbering/caption-popover'
import { CaptionContextMenu, type CaptionMenuItem } from './heading-numbering/caption-context-menu'
import { generateDocumentKey } from './infrastructure/document-key'
import { readEditorBoundFilePath, resolveActiveDocumentPath } from './infrastructure/typora-document-path'
import { editor, File } from 'typora'
import { getAuditEventsJSON, clearRuntimeAudit, copyAuditEventsToClipboard } from './heading-numbering/runtime-audit'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import * as crypto from 'crypto'
import { INKCHAPTER_BUILD_ID } from './core/build-identity'
import { RUNTIME_GATE_REVISION } from './heading-numbering/paragraph-indent-forensic'
import { initializeForensicSink, isRuntimeAuditSinkRequested, shutdownForensicSink, emitRuntimeAudit } from './core/forensic-log-sink'
import { pruneWindowReceipts } from './runtime/window-receipt-retention'
import {
  INKCHAPTER_PLUGIN_ID,
  buildInkChapterGlobalLoadAudit,
  resolveInkChapterPathAuthority,
  resolveInkChapterStorageRoot,
  toInkChapterDocumentContext,
  type InkChapterDocumentContext,
} from './runtime/inkchapter-path-authority'
import { recordInkChapterBootstrap } from './runtime/inkchapter-bootstrap-audit'
// Unified Diagnostics Domain V1 §6/§37 — the plugin's OWN runtime integrity is
// the `runtime` domain; it is adapted here and never enters the user Drawer.
import { refreshRuntimeIntegrity, runtimeIntegrityFindingsFromIdentity } from './document-utilities/diagnostic-domain-v1'
import { createDocumentUtilities, extractFormulaVisibleTagTokens, type DocumentUtilities } from './document-utilities/document-utilities'
import type { NumberingAcceptanceDeps } from './runtime/numbering-acceptance-runner'
import type { OutlineFoldFacts } from './runtime/format-fold-acceptance-runner'
import type { BadgeAcceptanceDomFacts } from './runtime/diagnostic-badge-acceptance-runner'
import { createImageEvidenceRuntime } from './image-management/image-evidence-runtime'
import { createNodeImageEvidenceProvider } from './image-management/image-evidence-provider'
import { resolveDiagnosticProfile, type ResolvedDiagnosticProfile } from './document-utilities/document-diagnostic-profile-v1'
import { resolveAcademicWidthModel } from './document-utilities/document-diagnostic-academic-width-v1'
// Heading Auto-Number Conflict V1.2 §21/§22 — dev/test-only bridge IO (report sink).
import { writeHeadingConflictBridgeReport, readHeadingConflictBridgeFile, consumeHeadingConflictBridgeFile } from './heading-numbering/heading-conflict-test-bridge'
import { DocumentViewContextMenu, type DocViewPlatform } from './document-utilities/document-view-context-menu'
import { TabCloseVisibilityEnhancer, measureTabCloseVisibility, evaluateTabCloseVisibility, measureTabCloseCentering, evaluateTabCloseCentering } from './document-utilities/document-utility-tab-close-visibility'
import { navigationFiles } from './modules/navigation-files'
import { FileCopyService } from './file-transfer/file-copy-service'
import { readTyporaNativeMathSettings } from './infrastructure/typora-native-settings'
import { normalizeNumberingPersistenceConfig } from './heading-numbering/numbering-persistence-settings'
import { resolvePandocExecutable } from './infrastructure/pandoc-executable'
import { resolveModifiedState } from './file-transfer/file-transfer-policy'
import { FileTreeDragAdapter } from './file-transfer/file-tree-drag-adapter'
import { NativeDragBridge, type ElectronRendererLike } from './file-transfer/native-drag-bridge'
import { imageCopyFailureText } from './document-utilities/content-block-toolbar-controller'
import { imageClipboard } from './modules/image-clipboard'
import { createExclusiveMarkdown } from './infrastructure/markdown-file'
import type { EmptyWorkspaceSurfaceFacts } from './document-utilities/document-empty-workspace-controller'
import { describeFixCapability } from './document-utilities/document-diagnostic-fix-v2'

// esbuild folds NODE_ENV at the import and each registration. A null check alone
// leaves the large fixture callbacks in the production bundle.
const testVault = process.env.NODE_ENV === 'production' ? null : await import('./runtime/test-vault-drivers')

console.log('[InkChapter] INKCHAPTER-BOOT-MODULE-LOAD')

// ── V1 §A — GLOBAL BOOTSTRAP PROVENANCE (earliest possible evidence) ────────
// Runs at MODULE EVALUATION time — before the forensic sink, DocumentContext,
// Document Utilities and Heading Numbering bootstrap — and writes to a
// USER-LEVEL path, so it never depends on vaultRoot / workspaceRoot / activeFile
// / a local `.typora`. If the InkChapter bundle executes AT ALL, this fires.
recordInkChapterBootstrap(INKCHAPTER_PLUGIN_ID, INKCHAPTER_BUILD_ID)

/**
 * R157 — per-renderer initialization counter. Every Typora window evaluates the
 * bundle again, so this proves how many plugin instances this renderer created.
 */
let inkchapterRendererInitializationCount = 0

/**
 * R181/R182 — find the nearest ancestor folder of the ACTIVE document that owns
 * a `.typora` directory. This is used ONLY by the read-only acceptance channel
 * when Typora was started by opening a lone file (no vault service): without it
 * the probe cannot locate the request/report files and would silently never run.
 * It never changes business persistence or configuration resolution.
 */


function findDotTyporaAncestor(filePath: string | null): string | null {
  if (!filePath) return null
  let dir = path.dirname(filePath)
  for (let i = 0; i < 12; i++) {
    try {
      if (fs.existsSync(path.join(dir, '.typora'))) return dir
    } catch { /* keep walking */ }
    const parent = path.dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
  return null
}

/** R218 — the native outline root (host owns it; we only read/write our attrs). */
function findNativeOutlineRoot(): HTMLElement | null {
  for (const selector of [
    '#outline-content',
    '.outline-content',
    '.outline-panel',
    '.sidebar-outline',
    '.ty-outline',
    '[data-outline]',
  ]) {
    const found = document.querySelector(selector) as HTMLElement | null
    if (found) return found
  }
  return null
}

/** R209/R218 — read the native outline's folding state without mutating it. */
function readNativeOutlineFoldFacts(): OutlineFoldFacts | null {
  const root = findNativeOutlineRoot()
  if (!root) return null
  const items = Array.from(root.querySelectorAll<HTMLElement>('.outline-item-wrapper, .outline-item'))
  return {
    rootFound: true,
    itemCount: items.length,
    decoratedCount: root.querySelectorAll('[data-inkchapter-number]').length,
    items: items.slice(0, 200).map(item => ({
      className: item.className,
      ariaExpanded: item.getAttribute('aria-expanded'),
      childCount: item.querySelectorAll('.outline-item-wrapper, .outline-item').length,
      text: (item.querySelector('.outline-item-content')?.textContent ?? item.textContent ?? '').slice(0, 80),
    })),
  }
}

/**
 * R213/R214 — click the REAL native expander (never a synthetic CSS toggle).
 * Returns found=false when this Typora build exposes no expander; the caller
 * must then mark the toggle sub-step NOT_VERIFIED.
 */
function clickNativeOutlineExpander(): { found: boolean; toggled: boolean; detail: string } {
  const root = findNativeOutlineRoot()
  if (!root) return { found: false, toggled: false, detail: 'NO_OUTLINE_ROOT' }
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(
    '.outline-expander, .outline-item-wrapper[aria-expanded], .outline-item-close, .outline-item-open',
  ))
  const target = candidates.find(el => el.classList.contains('outline-expander'))
    ?? candidates.find(el => el.hasAttribute('aria-expanded'))
    ?? candidates.find(el => /outline-item-(open|close)/.test(el.className))
    ?? null
  if (!target) return { found: false, toggled: false, detail: 'NO_NATIVE_EXPANDER' }
  const wrapper = target.closest('.outline-item-wrapper') as HTMLElement | null
  const before = wrapper?.className ?? target.className
  try {
    const opts = { bubbles: true, cancelable: true, view: window }
    target.dispatchEvent(new MouseEvent('mousedown', opts))
    target.dispatchEvent(new MouseEvent('mouseup', opts))
    target.dispatchEvent(new MouseEvent('click', opts))
  } catch {
    return { found: true, toggled: false, detail: 'CLICK_THREW' }
  }
  const after = wrapper?.className ?? target.className
  return { found: true, toggled: before !== after, detail: `${before} -> ${after}` }
}

// ── V3 — ACTIVE workspace leaf document-facts helpers ──────────────────────
// The current workspace leaf (`activeLeaf.state.path`) is the highest-priority
// ACTIVE DOCUMENT PRESENCE authority. `''` means the active leaf holds NO real
// Markdown document (New tab / empty view / untitled) and HARD-VETOES any stale
// `workspace.activeFile` / `documentKey`. Only an unreadable leaf yields
// known=false → UNKNOWN → legacy fallback.
function normalizeLeafPathForPresence(raw: unknown): string | null {
  if (raw === undefined || raw === null) return ''
  const s = String(raw)
  if (s === '') return ''
  if (s.startsWith('typ://')) return '' // framework New-tab / empty view
  return s
}

interface ActiveLeafWorkspaceShape {
  activeLeaf?: { state?: { path?: unknown } } | null
  activeFile?: unknown
}

/**
 * Read the ACTIVE workspace leaf document facts.
 *  - leaf present          → leafStateKnown=true (path normalized; '' = empty).
 *  - leaf absent but NO file identity → leafStateKnown=true, path='' (provably empty).
 *  - leaf absent AND a file identity still exists → leafStateKnown=false (UNKNOWN) so
 *    the legacy fallback decides during framework-startup transients.
 */
function readWorkspaceActiveLeafState(workspace: ActiveLeafWorkspaceShape): { leafStateKnown: boolean; leafPath: string | null } {
  try {
    const leaf = workspace.activeLeaf ?? null
    const file = workspace.activeFile ?? null
    if (!leaf) {
      const filePresent = file != null && String(file) !== ''
      if (!filePresent) return { leafStateKnown: true, leafPath: '' }
      return { leafStateKnown: false, leafPath: null }
    }
    return { leafStateKnown: true, leafPath: normalizeLeafPathForPresence(leaf.state?.path) }
  } catch {
    return { leafStateKnown: false, leafPath: null }
  }
}

/**
 * V2 — EMPTY Workspace SURFACE AUTHORITY. The surface is resolved from the
 * CURRENT active workspace leaf's own view container (`leaf.view.containerEl`),
 * never from the stale Markdown `#write` business root. Ownership is inherent
 * because the element comes straight off `workspace.activeLeaf.view`. The view
 * type is NOT assumed — in real Typora the empty placeholder leaf can be a
 * `core.empty` EmptyView or a `core.markdown` leaf with an empty path.
 */
function readActiveEmptyWorkspaceSurface(workspace: {
  activeLeaf?: { viewType?: string; view?: { containerEl?: unknown } } | null
}): EmptyWorkspaceSurfaceFacts | null {
  try {
    const leaf = workspace?.activeLeaf ?? null
    if (!leaf) {
      return { surface: null, source: 'NO_ACTIVE_LEAF', activeLeafExists: false, activeLeafViewType: null }
    }
    const viewType = leaf.viewType ?? null
    const container = leaf.view?.containerEl instanceof HTMLElement ? leaf.view.containerEl : null
    if (!container) {
      return { surface: null, source: 'VIEW_CONTAINER_MISSING', activeLeafExists: true, activeLeafViewType: viewType }
    }
    // The stale Markdown business root itself must NEVER become the surface.
    if (container === document.getElementById('write')) {
      return { surface: null, source: 'NOT_EMPTY_VIEW', activeLeafExists: true, activeLeafViewType: viewType }
    }
    return { surface: container, source: 'ACTIVE_EMPTY_LEAF_VIEW', activeLeafExists: true, activeLeafViewType: viewType }
  } catch {
    return { surface: null, source: 'NO_ACTIVE_LEAF', activeLeafExists: false, activeLeafViewType: null }
  }
}

interface ActiveLeafTabsNodeShape {
  type?: string
  on?: (event: string, listener: (leaf: unknown) => void) => () => void
}

interface ActiveLeafWorkspaceLifecycleShape {
  activeLeaf?: { state?: { path?: unknown }; parent?: ActiveLeafTabsNodeShape } | null
  activeFile?: unknown
  on?: (event: string, listener: () => void) => () => void
}

/**
 * Subscribe to the REAL workspace-tabs `tab:toggle` of the CURRENT active tabs
 * node. Workspace-tabs events do NOT bubble, and the active tabs node can change
 * (split layout / close-last re-root), so the subscription re-arms itself on
 * every workspace `active-leaf:change`. Returns a single dispose.
 */
function subscribeActiveTabsTabToggle(
  workspace: ActiveLeafWorkspaceLifecycleShape,
  onTogglePath: (path: string | null) => void,
): () => void {
  let currentTabs: ActiveLeafTabsNodeShape | null = null
  let disposeTabs: (() => void) | null = null
  let disposed = false

  const readToggleLeaf = (leaf: unknown): void => {
    if (disposed) return
    const state = (leaf as { state?: { path?: unknown } } | null)?.state
    onTogglePath(normalizeLeafPathForPresence(state?.path))
  }

  const attach = (): void => {
    if (disposed) return
    const parent = workspace.activeLeaf?.parent ?? null
    if (!parent || parent.type !== 'tabs' || parent === currentTabs) return
    disposeTabs?.()
    currentTabs = parent
    disposeTabs = parent.on?.('tab:toggle', readToggleLeaf) ?? null
  }

  attach()
  const disposeReArm = workspace.on?.('active-leaf:change', () => attach()) ?? (() => undefined)
  return () => {
    disposed = true
    disposeTabs?.()
    disposeReArm()
  }
}

export default class extends Plugin<InkChapterSettings> {

  private exportLayout?: ExportLayout
  private typographyControl?: TypographyControl
  private numberingService?: HeadingNumberingService
  private numberingPersistence?: NumberingPersistenceService
  private objectNumberingPersistence?: ObjectNumberPersistenceService
  private readonly captionPopover = new CaptionPopover()
  private objectMenu?: (el:Element) => CaptionMenuItem[]
  private mountDocumentObjects?: (container: HTMLElement, close: () => void) => (() => boolean) | undefined
  private settingsHome?: InkChapterSettingsHome
  private captionService?: CaptionService
  /** R61 — per-markdown cache of source caption names (table/code). */
  private sourceCaptionNameCache: {
    markdown: string
    rows: Array<{ type: 'figure' | 'table' | 'code'; ordinal: number; title: string; hasCaptionLine: boolean; fixedNumber?: string; explicit?: boolean; fallback?: string }>
  } | null = null
  /**
   * R11 acceptance-only Formula config override. It is applied to the runtime
   * service WITHOUT persisting to the user's saved settings, so an acceptance
   * run can never leak its temporary preset/mode into the user configuration.
   */
  private formulaAcceptanceOverride: Record<string, unknown> | null = null
  private captionContextMenu?: CaptionContextMenu
  private numberingCoordinator?: DocumentNumberingCoordinator
  private documentUtilities?: DocumentUtilities
  /** B2d — async image bytes → sync diagnostics evidence. */
  private imageEvidenceRuntime = createImageEvidenceRuntime(createNodeImageEvidenceProvider())
  private imageEvidenceDocKey: string | null = null
  private imageEvidenceWarmSeq = 0
  private vaultRootPath: string | null = null
  /**
   * Heading Auto-Number Conflict V1.2 §21/§22 — the last dev/test bridge command.
   * The bridge never writes a report itself: it arms the ONE post-commit capture,
   * which stamps this command onto the report.
   */
  private headingConflictBridgeLastCommand: { command: string; arg: string | null; result: string } | null = null
  /** §24 V1.2 — the last consumed bridge nonce (idempotent, one command in flight). */
  private headingConflictBridgeLastNonce: string | null = null
  private docViewMenu?: DocumentViewContextMenu
  private tabCloseVisibility?: TabCloseVisibilityEnhancer
  private navigationFiles?:ReturnType<typeof navigationFiles>
  private fileCopyService?: FileCopyService
  private nativeDragBridge?: NativeDragBridge
  private fileTreeDragAdapter?: FileTreeDragAdapter
  /** 图片资产索引服务：延迟加载，损坏索引不阻断插件启动。 */
  private imageAssetService?: ImageAssetService
  /** 传输任务持久化（上传队列与诊断）。 */
  private imageTransferTaskStore?: ImageTransferTaskStore
  /** 墨章侧上传适配器（PicGo 编程 API + 插件私有配置）。 */
  private imageUploadService?: ImageUploadService
  private readonly gallerySelection = new GallerySelection()
  private imageGitHubSession?: GitHubImageSession
  private imageUploadController = new AbortController()
  /** 远程图片下载（复用缓存/图库；默认不改写 Markdown）。 */
  private imageDownloadService?: ImageDownloadService
  private imageDownloadController?: AbortController
  /** 在 Typora 原生图片右键菜单中追加下载项。 */
  private imageContextMenuDownload?: ImageContextMenuDownload
  /** 系统安全凭据存储；只在插件内部持有，不挂到 window。 */
  private imageCredentialStore?: ImageCredentialStore
  /** V5.0 — 文件夹 / 文档级图片配置覆盖（插件私有数据目录）。 */
  private imageSettingsTab?: ImageManagementSettingTab
  private imageScopeStore?: ImageScopeStore
  /** V5.0 — 当前文档的生效图片配置解析服务。 */
  private imageDocumentScopeService?: ImageDocumentScopeService
  /** V5.0 — 原生插入后的逐文档策略执行器（默认不干预原生语义）。 */
  private imageInsertionController?: ImageInsertionController
  /** 当前文档已解析的图片配置（供同步回调如 readSettings 使用）。 */
  private activeImageSettings: ImageSettings | null = null
  /** V5.1 — 当前文档批量操作（预览 → 确认 → 执行）。 */
  private documentImageBatchService?: DocumentImageBatchService
  /** V5.1 — 已验证资产知识（rawDestination → 本地/远程状态）；异步刷新。 */
  private documentHubAssetKnowledge = new Map<string, BatchReferenceKnowledge>()
  /** V5.1 — 首次启用 / 变更提示的去重集合（本会话）。 */
  private documentHubNoticeSeen = new Set<string>()

  /**
   * V5.0 — 当前文档的生效图片配置（global → folder → document）。
   * 所有插件自有的图片动作（下载 / 上传 / 批量 / 图库中心）都必须走这里，
   * 而不是直接读全局 `image` 设置。
   */
  private exportImageOptions(file: string, markdown: string) {
    const settings = this.imageSettingsForEditor()
    const roots = [resolveImagePlacement(file, settings) ?? '']
    if (settings.globalLibrary.mode !== 'off') roots.push(settings.globalLibrary.root)
    const generation = this.source.generation, revision = this.source.revision
    return { roots,
      selected: (src: string) => this.gallerySelection.active && generation === this.source.generation && revision === this.source.revision &&
        readEditorBoundFilePath() === file ? this.gallerySelection.lookup(src) : undefined,
      approve: (target: string) =>
      window.confirm(`本次导出需要读取图库外图片，是否允许？\n${target}`) &&
      !this.source.disposed && generation === this.source.generation && revision === this.source.revision &&
      !this.source.binding().mismatch && readEditorBoundFilePath() === file && editor.getMarkdown() === markdown &&
      JSON.stringify(settings) === JSON.stringify(this.imageSettingsForEditor()) }
  }

  private imageScopeRequest = 0
  private imageSettingsForEditor(): ImageSettings {
    const global = resolveImageSettings(this.settings.get('image' as keyof InkChapterSettings) as never)
    const local = this.imageScopeStore?.resolveCached(this.source.binding().editorPath, global).settings ?? global
    return applyImagePolicy(local,this.properties.current().images)
  }

  private async resolveActiveImageSettings(): Promise<ImageSettings> {
    const file = this.app.workspace.activeFile ?? null
    const generation = this.source.generation
    const request = ++this.imageScopeRequest
    const current = () => !this.source.disposed && request === this.imageScopeRequest &&
      generation === this.source.generation && file === (this.app.workspace.activeFile ?? null)
    const globalSettings = resolveImageSettings(this.settings.get('image' as keyof InkChapterSettings) as never)
    let settings = globalSettings
    if (this.imageDocumentScopeService) {
      try { settings = (await this.imageDocumentScopeService.resolveFor(file)).settings }
      catch { /* Transfers still require the local scope store to be ready. */ }
    }
    if (!current()) return settings
    return this.activeImageSettings = applyImagePolicy(settings,this.properties.current().images)
  }

  /** V5.1 — 当前文档图片摘要（文档管理中心面板；只读，不创建目录）。 */
  private buildDocumentHubImageSummary(clipboard: ReturnType<typeof imageClipboard>): DocumentHubImageSummary | null {
    const settings = this.imageSettingsForEditor()
    if (!settings.enabled || this.source.binding().mismatch) return null
    const old = this.imageList
    const lease = old && this.source.isCurrent(old.lease) ? old.lease : this.source.lease()
    if (!path.isAbsolute(lease.key) || (lease !== old?.lease && !this.source.isCurrent(lease))) return null
    const refs = old && lease === old.lease ? old.refs : parseMarkdownImageReferences(lease.markdown, lease.key)
    if (old?.lease !== lease) {
      this.documentHubAssetKnowledge.clear()
      void this.refreshDocumentHubAssetKnowledge(lease, refs)
    }
    const preview = this.getDocumentImageBatchService().preview('dual-link', refs, old?.lease === lease ? old.missing : undefined)
    return {
      enabled: true,
      receive: () => { if (this.source.isCurrent(lease)) void this.receivePortableImages() },
      transferBlocked: !this.canTransferDocumentImages(),
      blockedReasons: preview.blockedReasons,
      referenceCount: preview.totalReferences,
      referencePanel: () => this.documentImageList(clipboard, lease, refs, settings, preview.distinctDestinations),
      localCount: preview.localReferences,
      remoteCount: preview.remoteReferences,
      reuseLocalCount: preview.reuseLocalCount,
      reuseRemoteCount: preview.reuseRemoteCount,
      pendingUploadCount: preview.pendingUploadCount,
      pendingDownloadCount: preview.pendingDownloadCount,
      missingLocalCount: preview.missingLocalCount,
    }
  }

  // Check only the current panel lease; never attach a previous tab's result.
  private async refreshDocumentHubAssetKnowledge(lease: SourceLease, refs: ReturnType<typeof parseMarkdownImageReferences>): Promise<void> {
    const urls = new Set(refs.map(ref => ref.resolved.remoteUrl).filter((url): url is string => !!url))
    if (!urls.size) return
    const current = () => this.imageList?.lease === lease && this.source.isCurrent(lease)
    const knowledge = await this.verifyBatchLocations(urls, current)
    if (!knowledge.size || !current()) return
    this.documentHubAssetKnowledge = knowledge
    this.documentUtilities?.host.refreshImagePage()
  }

  private canTransferDocumentImages(): boolean {
    return !!this.imageScopeStore?.isReadyForTransfer() && !this.source.disposed && !this.source.composing &&
      !this.isSourceWriteBlocked() && !this.source.binding().mismatch
  }

  private async verifyBatchLocations(urls: ReadonlySet<string>, current: () => boolean) {
    try {
      if (urls.size && this.imageAssetService) return await verifiedBatchLocations(await this.imageAssetService.list(), urls, current)
    } catch { /* An unreadable index cannot establish reuse. */ }
    return new Map<string, BatchReferenceKnowledge>()
  }

  /** V5.1 — 批量图片服务（预览只读；确认后才执行；默认不改写 Markdown）。 */
  private getDocumentImageBatchService(): DocumentImageBatchService {
    if (this.documentImageBatchService) return this.documentImageBatchService
    const service = new DocumentImageBatchService({
      getUploadSignal: () => this.imageUploadController.signal,
      getGeneration: () => this.source.generation,
      getRevision: () => this.source.revision,
      canTransfer: () => this.canTransferDocumentImages(),
      getMarkdown: () => {
        try { return editor.getMarkdown() } catch { return null }
      },
      getDocumentPath: () => this.app.workspace.activeFile ?? null,
      getSettings: () => this.imageSettingsForEditor(),
      resolveProjectDirectory: (settings) => {
        const documentPath = this.app.workspace.activeFile
        if (!documentPath) return null
        return resolveImagePlacement(documentPath, settings)
      },
      getAssetKnowledge: () => this.documentHubAssetKnowledge,
      verifyLocations: (urls, current) => this.verifyBatchLocations(urls, current),
      upload: async (filePath, context) => {
        const uploader = this.imageUploadService
        if (!uploader) return { ok: false, message: 'UPLOAD_SERVICE_UNAVAILABLE' }
        const resolved = path.isAbsolute(filePath)
          ? filePath
          : this.resolveImageDestinationPath(filePath, context.documentPath)
        if (!resolved) return { ok: false, message: 'INVALID_LOCAL_REFERENCE' }
        const signal = this.imageUploadController.signal
        const revalidatePolicy = () => this.refreshImageTransfer(context.current)
        if (!await revalidatePolicy()) return { ok: false, message: '上传任务已失效' }
        const result = await uploader.uploadLocalFile({ filePath: resolved, current: context.current,
          settings: context.settings, signal, revalidatePolicy })
        return result.ok ? { ok: true, resultKind: result.resultKind } : { ok: false, message: result.message }
      },
      download: async (url, context) => {
        const downloader = this.imageDownloadService
        const { documentPath, projectDirectory } = context
        if (!downloader || !documentPath) return { ok: false, message: 'DOWNLOAD_SERVICE_UNAVAILABLE' }
        if (!projectDirectory) return { ok: false, message: '未指定可用图库目录' }
        const result = await downloader.download({ url, documentPath, projectDirectory, placement: 'project', current: context.current,
          revalidatePolicy: () => this.refreshImageTransfer(context.current) })
        return result.ok ? { ok: true, resultKind: result.resultKind } : { ok: false, message: result.message }
      },
      confirm: (message) => window.confirm(message),
      notify: (message, kind) => this.tasks.report(message, kind),
    })
    this.documentImageBatchService = service
    return service
  }

  /** V5.1 — 面板提示：首次启用只提示一次；不改变任何配置。 */
  private documentHubHint(): string | null {
    const settings = this.activeImageSettings
    if (!settings?.enabled) return null
    const key = `image-hub:${settings.initialized ? 1 : 0}:${settings.uploadService}:${settings.referenceMode}`
    if (this.documentHubNoticeSeen.has(key)) return null
    this.documentHubNoticeSeen.add(key)
    return '首次启用：批量操作会先显示预览，确认后才会上传/下载；默认不改写 Markdown。'
  }

  private async revealImage(file: string, current: () => boolean) {
    try {
      if (!await migrationPathExists(file) || !current()) return '图片或文档已变化。'
      const shell = (globalThis as { reqnode?: (name: string) => { shell?: { showItemInFolder(file: string): void } } }).reqnode?.('electron').shell
      if (!shell?.showItemInFolder) throw Error('当前宿主不支持定位文件。')
      shell.showItemInFolder(file)
      return '已请求定位图片。'
    } catch { return '无法定位，请检查本地图片及所在目录。' }
  }

  private openGalleryEntry() {
    this.openImageSettingsEntry()
    queueMicrotask(() => this.imageSettingsTab?.openLibrary())
  }

  private galleryHost(): GalleryHost | undefined {
    const settings = this.imageSettingsForEditor(), assets = this.imageAssetService
    const policy = JSON.stringify(settings), generation = this.source.generation
    const current = () => !this.source.disposed && generation === this.source.generation && assets === this.imageAssetService &&
      policy === JSON.stringify(this.imageSettingsForEditor())
    return {
      settings, current, assets, index: assets?.getIndexPath() ?? '', session: this.imageGitHubSession,
      readLocalConfiguration: async () => {
        if (!assets || !await this.imageScopeStore?.refreshForTransfer()) throw Error('LIBRARY_CONFIG_READ_FAILED')
        const paths = resolveImageDataPaths(this.imageDataBaseDir, { settings })
        if (path.relative(assets.getIndexPath(), paths.assetIndexFile) || !current()) throw Error('SOURCE_CHANGED')
      },
      confirm: text => window.confirm(text),
      act: async (action, item, cloud, valid) => {
        const transfer = this.captureImageTransfer()
        const image = await item.read()
        if (!valid()) throw Error('图库或图片已变化，请刷新。')
        if (action === '打开所在目录') {
          if (cloud || !path.isAbsolute(item.address)) throw Error('无法定位本地图片。')
          return this.revealImage(item.address, valid)
        }
        const clipboard = imageClipboard(() => this.app.workspace.activeFile ?? null)
        if (action === '复制图片') {
          const img = document.createElement('img')
          img.src = 'data:image/' + image.format + ';base64,' + image.bytes.toString('base64')
          img.hidden = true
          document.body.append(img)
          try {
            await img.decode()
            if (!valid()) throw Error('图库已变化。')
            const result = await clipboard.copyImage(img)
            return result.ok ? result.verified ? '已复制图片' : '已请求复制，请粘贴检查。' : imageCopyFailureText(result.reason)
          } finally { img.remove(); img.removeAttribute('src') }
        }
        const file = transfer?.documentPath
        const dest = cloud ? item.address.replace(/[(]/g, '%28').replace(/[)]/g, '%29') :
          file ? relativeMarkdownImagePath(file, item.address) : encodeImageFilePath(item.address)
        const token = '![](' + dest + ')'
        if (action === '复制引用') {
          const result = await clipboard.copyText(token)
          return result.ok ? result.verified ? '已复制引用' : '已请求复制，请粘贴检查。' : '复制引用失败。'
        }
        if (!file || !transfer || !await this.refreshImageTransfer(transfer.current) || !valid()) throw Error('请确认文稿已保存、未锁定且版本未变化。')
        const { lease } = transfer
        const { markdown, start } = appendGalleryImage(lease.markdown, token)
        const parsed = parseMarkdownImageReferences(markdown, file).at(-1)
        if (parsed?.tokenStart !== start || parsed.rawDestination !== dest || !this.source.disk.allows(file, lease.markdown) || inlineDocumentIssue(markdown, []))
          throw Error('无法在当前文末安全插入图片，请检查文稿和磁盘版本。')
        this.source.commit(markdown, 'image', lease)
        return '图片引用已插入文末，尚未保存。'
      },
    }
  }

  private openImageSettingsEntry(): void {
    this.openWorkbenchSettings('images')
  }

  private openWorkbenchSettings(section?: 'images'): void {
    this.app.commands.run('settings:open')
    this.settingsHome?.selectSection(section)
  }

  /**
   * F2 — resolve a caption target by the diagnostics' OWN canonical identity
   * (`block:<kind>:<ordinal>`). The caption service decides the authoritative
   * target order; the raw DOM order is only a bounded fallback.
   */
  private resolveCaptionElementByCanonicalOrdinal(
    kind: 'code' | 'table',
    identity: string,
  ): HTMLElement | null {
    const match = new RegExp(`^block:${kind}:(\\d+)$`).exec(identity)
    if (!match) return null
    const ordinal = Number.parseInt(match[1], 10)
    const root = document.getElementById('write')
    if (!root) return null
    const selector = kind === 'code' ? 'pre.md-fences' : 'table'
    const all = Array.from(root.querySelectorAll<HTMLElement>(selector))
    const service = this.captionService
    if (!service) return all[ordinal] ?? null
    let index = 0
    for (const element of all) {
      const naming = service.resolveCaptionNamingTarget(element)
      if (!naming || naming.type !== kind) continue
      if (index === ordinal) return element
      index++
    }
    return all[ordinal] ?? null
  }

  private imageScopeTimer?: ReturnType<typeof setTimeout>

  /** Coalesce typing only. Tab changes, explicit settings and transfer checks stay immediate. */
  private refreshActiveImageScope(afterEdit = false): void {
    if (this.imageScopeTimer !== undefined) clearTimeout(this.imageScopeTimer)
    this.imageScopeTimer = undefined
    if (this.source.disposed) return
    if (afterEdit) {
      this.imageScopeTimer = setTimeout(() => this.refreshActiveImageScope(), 250)
      return
    }
    void this.resolveActiveImageSettings().catch(() => undefined)
  }

  /**
   * 图片数据根目录。
   *
   * 框架的 `dataPath` 指向**设置文件**（`<dataDir>/<pluginId>.json`），
   * 不能直接当作目录传给 `resolveImageDataPaths`，否则会生成
   * `.../ranzhi.inkchapter.json/image` 这种把文件当目录的非法路径。
   */
  private readonly readImageDataBaseDir = bindImageHostDataDirectory(() => path.dirname(this.dataPath))
  private get imageDataBaseDir(): string { return this.readImageDataBaseDir() }

  /** 懒创建系统安全凭据存储；失败时返回 null（上传将被阻止）。 */
  private async revokeImageCredential(ref: string) {
    const session = this.imageGitHubSession
    if (!session) return true
    for (const profile of resolveImageSettings(this.settings.get('image')).remoteProfiles) {
      if (resolveCredentialReferenceId(profile) === ref && !await session.disconnect(profile)) return false
    }
    return true
  }

  private getOrCreateCredentialStore(): ImageCredentialStore | null {
    if (this.imageCredentialStore) return this.imageCredentialStore
    try {
      const settings = resolveImageSettings(this.settings.get('image' as keyof InkChapterSettings) as never)
      const paths = resolveImageDataPaths(this.imageDataBaseDir, { settings })
      this.imageCredentialStore = new WindowsDpapiCredentialStore({
        rootDir: path.join(paths.dataRoot, 'secrets'),
      })
      return this.imageCredentialStore
    } catch {
      return null
    }
  }

  /** 只读连接测试；Token 只在本方法内短期持有，不写入日志或设置。 */
  private async testImageRemoteConnection(
    profile: ImageRemoteProfile,
  ): Promise<GitHubConnectionTestResult> {
    const store = this.getOrCreateCredentialStore()
    if (!store || store.backend === 'unavailable') {
      return {
        ok: false,
        summary: '系统安全存储不可用，无法读取 Token；上传保持禁用。',
        checks: [],
        resolvedBranch: null,
        repoPrivate: null,
      }
    }
    const credential = await store.read(resolveCredentialReferenceId(profile))
    if (!credential.ok) {
      return {
        ok: false,
        summary: credential.code === 'CREDENTIAL_NOT_FOUND'
          ? '尚未保存 GitHub Token，请先保存后再测试连接。'
          : '无法读取已保存的 GitHub Token，请重新保存。',
        checks: [],
        resolvedBranch: null,
        repoPrivate: null,
      }
    }
    return testGitHubConnection({ profile, token: credential.secret })
  }

  /** 下载目标按当前文档与图库配置动态计算（不需要用户理解资产模型）。 */
  private imageDownloadTargets(): Array<'project' | 'library' | 'offline' | 'custom'> {
    const targets: Array<'project' | 'library' | 'offline' | 'custom'> = []
    if (this.app.workspace.activeFile) targets.push('project')
    try {
      const settings = this.activeImageSettings
        ?? resolveImageSettings(this.settings.get('image' as keyof InkChapterSettings) as never)
      const paths = resolveImageDataPaths(this.imageDataBaseDir, { settings })
      if (settings.globalLibrary.mode === 'archive' && paths.libraryImagesDir) targets.push('library')
    } catch { /* ignore */ }
    targets.push('offline', 'custom')
    return targets
  }

  private beginImageDownload(): AbortController | null {
    if (this.imageDownloadController) return null
    const controller = new AbortController()
    this.imageDownloadController = controller
    return controller
  }

  private finishImageDownload(controller: AbortController): void {
    if (this.imageDownloadController === controller) this.imageDownloadController = undefined
  }

  private stopImageUpload() {
    const previous = this.imageUploadController
    this.imageUploadController = new AbortController()
    previous.abort()
  }

  private cancelImageDownload(): void {
    if (!this.imageDownloadController) {
      this.tasks.info('墨章：当前没有正在运行的图片下载')
      return
    }
    this.imageDownloadController.abort()
  }

  /** A picker or network wait may outlive the tab, source revision or destination policy. */
  private async refreshImageTransfer(current: () => boolean): Promise<boolean> {
    try {
      return current() && !!await this.imageScopeStore?.refreshForTransfer() && current()
    } catch { return false }
  }

  private captureImageTransfer() {
    try {
      const lease = this.source.lease()
      const documentPath = this.app.workspace.activeFile ?? null
      const settings = this.imageSettingsForEditor()
      const policy = JSON.stringify(settings)
      const current = () => {
        try {
          return !!this.imageScopeStore?.isReadyForTransfer() && !this.source.composing && !this.isSourceWriteBlocked() &&
            documentPath === (this.app.workspace.activeFile ?? null) && this.source.isCurrent(lease) &&
            policy === JSON.stringify(this.imageSettingsForEditor())
        } catch { return false }
      }
      return current() ? { lease, documentPath, settings, current } : null
    } catch { return null }
  }

  /** 工具栏“下载图片”入口：下载到指定位置，可选替换当前引用。 */
  private async downloadImageFromToolbar(input: {
    img: HTMLImageElement
    url: string
    destination: 'project' | 'library' | 'offline' | 'custom'
    replaceReference: boolean
  }): Promise<{ ok: boolean; message: string }> {
    const service = this.imageDownloadService
    if (!service) return { ok: false, message: '图片下载服务未就绪，请重启 Typora 后重试' }
    const transfer = this.captureImageTransfer()
    if (!transfer) return { ok: false, message: '文档未绑定、已锁定或图片配置不可用' }
    const { documentPath, settings, current, lease } = transfer
    if (!documentPath && input.destination === 'project') {
      return { ok: false, message: '当前文档尚未保存，无法下载到文档图片目录' }
    }
    let target: { lease: SourceLease; occurrence: number } | undefined
    if (input.replaceReference) {
      try { target = { lease, occurrence: this.remoteImageOccurrenceIndex(input.img) } }
      catch { return { ok: false, message: '当前文档未绑定，无法改写图片引用' } }
    }
    let customDirectory: string | null = null
    if (input.destination === 'custom') {
      customDirectory = await pickFolderNative({ description: '选择图片下载目录' })
      if (!customDirectory) return { ok: false, message: '已取消下载' }
    }
    if (!await this.refreshImageTransfer(current)) return { ok: false, message: '文档或设置已变化，已取消下载' }
    let projectDirectory: string | null = null
    if (documentPath) {
      projectDirectory = resolveImagePlacement(documentPath, settings)
      if (input.destination === 'project' && !projectDirectory) return { ok: false, message: '未指定可用图库目录' }
    }
    const controller = this.beginImageDownload()
    if (!controller) return { ok: false, message: '已有图片下载任务正在运行' }
    let result: Awaited<ReturnType<ImageDownloadService['download']>>
    try {
      result = await service.download({
        url: input.url,
        documentPath,
        projectDirectory,
        placement: input.destination,
        customDirectory, current, revalidatePolicy: () => this.refreshImageTransfer(current),
        signal: controller.signal,
      })
    } finally {
      this.finishImageDownload(controller)
    }
    if (!result.ok || !result.filePath) {
      return { ok: false, message: result.message }
    }
    let alreadyLinked = false
    if (target && documentPath) {
      if (!await this.refreshImageTransfer(current)) return { ok: false, message: '图片已下载，文档或设置已变化，未改写引用' }
      if (!input.img.isConnected || this.remoteImageOccurrenceIndex(input.img) !== target.occurrence)
        return {ok:false,message:'图片已变化，未改写引用'}
      const rewrite = this.rewriteImageReferenceToLocal(input.url, result.filePath, target, documentPath)
      if (!rewrite.ok) {
        return { ok: false, message: `图片已下载，但 Markdown 引用替换失败：${rewrite.reason}` }
      }
      alreadyLinked = rewrite.resultKind === 'ALREADY_LINKED'
    }
    const action = result.resultKind === 'REUSED_LOCAL'
      ? '本地已有相同图片，已直接复用，无需重复下载'
      : result.resultKind === 'COPIED_EXISTING_LOCAL'
        ? '已复用本地已有图片并复制到目标目录，无需联网下载'
        : '已下载新图片'
    const referenceNote = !input.replaceReference
      ? ''
      : alreadyLinked
        ? '，当前引用已正确，无需修改'
        : '，并已更新当前图片引用'
    return {
      ok: true,
      message: `${action}${referenceNote}${input.replaceReference ? '' : `：${path.basename(result.filePath)}`}`,
    }
  }

  /** 原生图片右键菜单「下载并转为本地引用（墨章）」：复用/下载后只改当前引用。 */
  private imagePanelTask?: AbortController
  private readonly imagePanelPreferences = new DocumentTabState<ImagePanelPreferences>(() => ({}))
  private imageConversion?: AbortController
  private imageList?: { policy: string; lease: SourceLease; refs: ReturnType<typeof parseMarkdownImageReferences>; panel: HTMLElement; lifetime: AbortController; locked: boolean; library: string | null; project: string | null; view: ReturnType<ObjectNumberPersistenceService['getObjectRegistry']> | undefined; missing?: ReadonlySet<string> }
  private releaseImageList() {
    const old = this.imageList
    this.imageList = undefined
    old?.lifetime.abort()
  }
  private uploaderPort?:ReturnType<typeof installedUploader>
  private projectPort?: ReturnType<typeof projectAccess>
  private imageProjectMigration?: ImageProjectMigrationController

  private resourceSnapshot?: readonly Resource[]
  private readonly actions = new CapabilityRegistry()
  private readonly source:SourceSession = new SourceSession({
    app: () => this.app,
    register: dispose => this.register(dispose),
    recoveryCommand: open => this.registerCommand({ id: 'inkchapter.document.recovery', title: '墨章：文档版本与恢复', scope: 'global', callback: open }),
    locked: () => this.userSourceLocked(),
    clearHints: () => this.hints?.clear(),
    changed: () => {
      this.properties.clear()
      this.effectiveObjectNumberingCache = null
      dismissDialog()
      this.cancelDiagnosticRefresh()
      this.imagePanelTask?.abort()
      this.releaseImageList()
      this.documentHubAssetKnowledge.clear()
      this.gallerySelection.clear()
      this.imageSettingsTab?.documentChanged()
      this.imageInsertionController?.notifyEdit()
    },
    headings: () => this.numberingPersistence,
    objects: () => this.objectNumberingPersistence,
    reconcile: () => this.numberingService?.reconcileAfterSourceWrite(),
    diagnostics: reason => this.documentUtilities?.requestDiagnosticsRefresh?.(reason),
    allowProperties: (before,after) => this.properties.allows(before,after),
    allowIndentMigration: (before, after) => {
      const plan = migrateLegacyIndentMarkers(before)
      return plan.migrated && plan.overrides.length > 0 && plan.cleanMarkdown === after
    },
    allowTagRemoval: (before, after) => {
      if (!before.trimStart().startsWith('$$')) return false
      const tag = legacyTag(before)
      return !!tag && before.slice(0, tag.start) + before.slice(tag.end) === after
    },
  })
  private readonly properties = new DocumentPropertiesSession(this.source)
  private propertyLayers?: Parameters<typeof documentPropertiesDialog>[1]
  private get tasks() { return this.source.tasks }

  /** A missing or failing lock authority cannot authorize file or source writes. */
  private isSourceWriteBlocked(): boolean { return this.source.delegated || this.userSourceLocked() }
  private userSourceLocked(): boolean {
    const utilities = this.documentUtilities
    if (!utilities) return true
    try { return utilities.host.isSourceLocked() } catch { return true }
  }

  private imageReaders(file: string, settings: ImageSettings, signal: AbortSignal, current: () => boolean) {
    const session = this.imageGitHubSession
    const paths = resolveImageDataPaths(this.imageDataBaseDir, { settings })
    const pins = !findImagePathConflicts(paths).some(pair => pair.a === 'offline' || pair.b === 'offline')
      ? new ImageOfflineService({ paths, maxDownloadBytes:settings.limits.downloadMaxBytes }) : undefined
    return {
      readFallback: this.imageAssetService?.localRecovery(file, readLocal, pins),
      privateSource: (url: string) => !!session?.privateSource(url),
      readRemote: session ? (url: string) => session.readSelected(url, signal, current) : undefined,
    }
  }

  private async copyImageResources(locations: ImageSaveLocation[], rows: ReturnType<typeof parseMarkdownImageReferences>,
    lease: SourceLease, report: (text: string) => void, retry?: ReadonlyMap<string,ImageProof>) {
    const transfer = this.captureImageTransfer(), ctx = this.galleryHost()
    if (!transfer || !ctx || this.imageConversion || !this.source.isCurrent(lease)) {
      report('请检查文档版本、图片设置和运行中的任务。'); return
    }
    const cloud = !locations.length || locations.includes('cloud') ? ctx.session?.destination(transfer.settings) : undefined
    const task = this.imageConversion = new AbortController()
    this.imagePanelTask = task
    const current = () => !task.signal.aborted && this.imageList?.lease === lease && transfer.current() && ctx.current() &&
      (!cloud || ctx.session?.selected(cloud.profile) === cloud)
    try {
      const result = await saveImageCopies(rows, {
        ...this.imageReaders(lease.key, transfer.settings, task.signal, current),
        locations, retry, assets:this.imageAssetService, current, report, cloud, session:ctx.session, signal:task.signal,
        project:resolveImagePlacement(lease.key,transfer.settings,'project'),
        gallery:resolveImagePlacement(lease.key,transfer.settings,'library'),
        validate:validateImageData, confirm:message => current() && window.confirm(message),
        refresh:async () => await this.refreshImageTransfer(current) && this.source.disk.allows(lease.key,lease.markdown),
        progress:(n,total) => report('核验图片 ' + n + ' / ' + total),
      })
      if (current()) return result
      report('操作已取消或文档已变化，请核对已保存的副本。')
    } catch (error) {
      report(task.signal.aborted ? '已取消，请核对已保存的副本。' : transferMessage(error))
    } finally {
      if (this.imageConversion === task) this.imageConversion = undefined
      if (this.imagePanelTask === task) this.imagePanelTask = undefined
    }
  }

  private documentImageList(clipboard: ReturnType<typeof imageClipboard>, lease: SourceLease,
    refs: ReturnType<typeof parseMarkdownImageReferences>, settings: ImageSettings, resources: number): HTMLElement | undefined {
    try {
      const old = this.imageList
      const locked = this.isSourceWriteBlocked()
      const library = resolveImagePlacement(lease.key, settings, 'library')
      const project = resolveImagePlacement(lease.key, settings, 'project')
      const view = this.objectNumberingPersistence?.getObjectRegistry(lease.markdown)
      const defaults = imagePolicy(settings), policy = JSON.stringify(defaults)
      if (old && old.policy === policy && old.locked === locked && old.lease === lease && old.library === library && old.project === project && old.view === view) return old.panel
      const lifetime = new AbortController()
      const panel = buildImageReferencePanel({
        signal: lifetime.signal,
        lease, refs, locked, view, resources, library, project, policy:defaults,
        preferences: this.imagePanelPreferences.forActiveEditor(this.app.workspace.activeLeaf, lease.key),
        remote: !!this.imageGitHubSession, recoverLocal: !!this.imageAssetService,
        privateSource: url => !!this.imageGitHubSession?.privateSource(url),
        privateCloud: () => !!this.imageGitHubSession?.privateCloud(this.imageSettingsForEditor()),
        copyResources: (action, rows, report, retry) => this.copyImageResources(action, rows, lease, report, retry),
        reveal: file => this.revealImage(file, () => this.imageList?.panel === panel && this.source.isCurrent(lease)),
        loadGallery: async (items, report) => {
          const session = this.imageGitHubSession
          if (!session || this.imageConversion || !this.source.isCurrent(lease)) return report('请检查图库连接、任务和文档版本。')
          if (items.some(item => !session.match(item.url))) return report('请先连接图片对应的图库，核对分支和路径。')
          if (!window.confirm('加载选中的 ' + items.length + ' 处图库图片供本稿显示和导出？切稿、编辑或断开后需重新加载。')) return
          const task = this.imagePanelTask = this.imageConversion = new AbortController()
          const current = () => !this.source.disposed && this.source.isCurrent(lease) && this.imageSettingsForEditor().enabled
          try {
            report('正在读取选中的图库图片…')
            const count = await this.gallerySelection.load(session,items,task.signal,current)
            report('已加载 ' + count + ' 张图库图片，可随本稿导出。')
          } catch (e) { report(task.signal.aborted ? '已取消加载。' : githubErrorMessage(e) ?? '未能加载，请核对文稿、图片格式及图库权限。') }
          finally {
            if (task === this.imageConversion) this.imageConversion = undefined
            if (task === this.imagePanelTask) this.imagePanelTask = undefined
          }
        },
        cloud: () => !!this.imageGitHubSession?.destination(this.imageSettingsForEditor())?.writable,
        cloudTarget: () => {
          const session = this.imageGitHubSession, target = session?.destination(this.imageSettingsForEditor())
          return session && target?.writable ? url => url.startsWith('https://raw.githubusercontent.com/') && session.match(url)?.repo === target : undefined
        },
        current: () => this.imageList?.panel === panel && this.source.isCurrent(lease),
        onMissingFiles: missing => {
          if (this.imageList?.panel !== panel || !this.source.isCurrent(lease)) return
          this.imageList.missing = missing
          this.documentUtilities?.host.refreshImagePage()
        },
        copyImage: async img => {
          const result = await clipboard.copyImage(img)
          return result.ok ? result.verified ? '已复制图片' : '已请求复制，无法核验剪贴板' : `复制失败：${imageCopyFailureText(result.reason)}`
        },
        copyText: async (text, label) => {
          const result = await clipboard.copyText(text)
          return result.ok ? result.verified ? '已复制' + label : '已请求复制，无法核验剪贴板' : `复制失败：${imageCopyFailureText(result.reason)}`
        },
        convert: (operation, selection) => this.convertImages(operation, undefined, selection),
        cancel: () => this.imageConversion?.abort(),
        share: (mode, disk, report) => this.shareImages(lease,mode,disk,report),
        package: () => this.app.commands.run('ranzhi.inkchapter:inkchapter.image.export-portable-copy'),
        receive: () => this.receivePortableImages(),
        offline: () => this.exportOfflineImages(),
        pin: () => this.exportOfflineImages(true),
        gallery: () => this.openGalleryEntry(),
        projectMigration: () => this.imageProjectMigration?.migrate().then(() => undefined) ?? Promise.resolve(),
      })
      this.releaseImageList()
      this.imageList = { lease, refs, panel, lifetime, locked, library, project, view, policy }
      return panel
    } catch { return }
  }

  private async exportOfflineImages(pin = false): Promise<void> {
    if (this.imageConversion) { this.tasks.info('墨章：已有图片任务正在运行'); return }
    const task = this.imageConversion = new AbortController()
    const feedback = this.tasks.begin(pin ? '核验离线图片' : '生成离线工作副本')
    try {
      const lease = this.source.lease()
      // The lease key is case-folded; preserve the bound filename for scans and copies.
      const documentPath = readEditorBoundFilePath()
      if (!documentPath || !path.isAbsolute(documentPath) || !this.source.isCurrent(lease)) {
        feedback.info('墨章：请先保存文档'); return
      }
      const settings = await this.resolveActiveImageSettings()
      const policy = JSON.stringify(settings)
      const current = () => !task.signal.aborted && !this.source.disposed && !this.source.composing &&
        this.source.isCurrent(lease) && readEditorBoundFilePath() === documentPath && !!this.imageScopeStore?.isReadyForTransfer() &&
        policy === JSON.stringify(this.imageSettingsForEditor()) && this.source.disk.allows(lease.key, lease.markdown)
      if (!current()) { feedback.info('墨章：请先保存当前文档并确认图库设置'); return }
      const refs = parseMarkdownImageReferences(lease.markdown, documentPath)
      if (!refs.length) { feedback.info('墨章：当前文档没有图片'); return }
      const remote = refs.filter(ref => ref.resolved.kind === 'remote').length
      const paths = resolveImageDataPaths(this.imageDataBaseDir, { settings })
      if (findImagePathConflicts(paths).some(pair => pair.a === 'offline' || pair.b === 'offline')) {
        feedback.error('墨章：离线目录与其他图片目录重叠，请先调整设置'); return
      }
      const service = new ImageOfflineService({
        paths, maxDownloadBytes: settings.limits.downloadMaxBytes,
        fetchImpl: (url, init) => fetch(url, { ...init, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' }),
      })
      const snapshot = {
        markdown: lease.markdown, documentPath, assetRoot: resolveImagePlacement(documentPath, settings),
        current, signal: task.signal, revalidatePolicy: () => this.refreshImageTransfer(current),
        inspect: (bytes: Buffer) => {
          const { format } = inspectImageBytes(bytes)
          return format === 'svg+xml' ? 'svg' : format === 'jpeg' ? 'jpg' : format
        },
      }
      if (pin) {
        if (!remote) { feedback.info('墨章：当前文档没有需要固定的远程图片'); return }
        if (!window.confirm('将 ' + remote + ' 处远程图片固定到 ' + paths.offlineRoot + '？\n将复用缓存或联网下载，供生成离线工作副本使用。原文档的远程链接保持不变。') || !current()) return
        const prepared = await service.prepareDocumentOffline({ ...snapshot, cache: createImageCacheService({ paths, settings }) })
        if (!current()) return
        const verified = prepared.ok && await service.verifyDocumentOffline(documentPath)
        if (!current()) return
        if (verified && verified.ok && verified.verified === remote) feedback.success('墨章：已核验 ' + remote + ' 处远程图片，可生成离线工作副本')
        else feedback.error('墨章：未能固定全部图片，请检查网络、图片和离线目录')
        return
      }
      const parent = await pickFolderNative({ description: '选择离线副本的父目录（将新建文件夹）' })
      if (!parent) return
      if (!await this.refreshImageTransfer(current)) { feedback.info('墨章：文档或图库设置已变化，已停止生成副本'); return }
      const outDir = path.join(parent, path.parse(documentPath).name + '-Offline')
      const detail = remote ? '含 ' + remote + ' 处远程引用，将优先使用已固定的图片，其余需联网下载。' : '仅使用本地和内嵌图片。'
      if (!window.confirm('保存离线工作副本到 ' + outDir + '？\n' + detail + '不修改原文档。') || !current()) return
      const result = await service.createOfflineWorkingCopy({ ...snapshot, outDir })
      if (this.source.disposed || task.signal.aborted) return
      if (result.ok) feedback.success('墨章：已保存离线工作副本：' + result.outputPath)
      else if (result.failed.includes('DIRECTORY_EXISTS')) feedback.info('墨章：离线目录已存在，请选择其他父目录')
      else if (result.failed.includes('CANCELLED')) feedback.info('墨章：文档或设置已变化，已停止生成副本')
      else feedback.error('墨章：未生成完整副本，请检查图片格式、文档及图库范围、网络和目标目录')
    } catch { if (!task.signal.aborted && !this.source.disposed) feedback.error('墨章：无法生成离线工作副本') }
    finally {
      if (task.signal.aborted) feedback.cancel()
      feedback.close()
      if (this.imageConversion === task) this.imageConversion = undefined
    }
  }

  private async shareImages(lease: SourceLease, mode: ImageShareMode, disk: boolean, report: (message: string) => void) {
    if (this.imageConversion) return report('已有图片任务正在运行。')
    const task = this.imagePanelTask = this.imageConversion = new AbortController()
    try {
      const file = readEditorBoundFilePath()
      if (!file || !path.isAbsolute(file) || !this.source.isCurrent(lease)) return report('请先打开有文件路径的文档。')
      const settings = await this.resolveActiveImageSettings(), policy = JSON.stringify(settings)
      const current = () => !task.signal.aborted && !this.source.disposed && !this.source.composing && this.source.isCurrent(lease) &&
        readEditorBoundFilePath() === file && policy === JSON.stringify(this.imageSettingsForEditor()) && !!this.imageScopeStore?.isReadyForTransfer()
      if (!current()) return report('文档或设置已变化，请重新操作。')
      const readDisk = async () => {
        if (!await migrationPathExists(file) || (await fs.promises.stat(file)).size > 32 * 1024 * 1024) throw Error('已保存的文件不可读或过大。')
        return new TextDecoder('utf-8',{ fatal:true, ignoreBOM:true }).decode(new Uint8Array(await fs.promises.readFile(file)))
      }
      const markdown = disk ? await readDisk() : lease.markdown
      const refresh = async () => await this.refreshImageTransfer(current) && (!disk || await readDisk() === markdown) && current()
      const directory = await pickFolderNative({ description:'选择独立分享副本的输出目录', initialDirectory:path.dirname(file) })
      if (!directory) return report('已取消分享。')
      if (!await refresh()) return report('文档或设置已变化，请重新操作。')
      const session = this.imageGitHubSession
      const result = await deliverImageDocument({
        ...this.imageReaders(file,settings,task.signal,current), file, markdown, source:disk ? '已保存版本' : '当前编辑内容', mode, directory,
        assets:this.imageAssetService, session, cloud:mode === 'cloud' ? session?.destination(settings) : undefined,
        current, signal:task.signal, refresh, validate:validateImageData, confirm:text => current() && window.confirm(text),
        progress:(n,total) => report('核验分享图片 ' + n + ' / ' + total),
      })
      report(result ? '已生成 ' + path.basename(result.target) + ' · ' + result.references + ' 处引用 · ' + result.resources + ' 个资源' : '已取消分享。')
    } catch (error) { report(task.signal.aborted ? '已取消分享。' : transferMessage(error)) }
    finally {
      if (this.imageConversion === task) this.imageConversion = undefined
      if (this.imagePanelTask === task) this.imagePanelTask = undefined
    }
  }

  private async receivePortableImages(): Promise<void> {
    if (this.imageConversion) { this.tasks.info('墨章：已有图片任务正在运行'); return }
    const task = this.imageConversion = new AbortController()
    const feedback = this.tasks.begin('接收图片资源包')
    try {
      const lease = this.source.lease()
      const current = () => !this.source.disposed && !task.signal.aborted && this.source.isCurrent(lease)
      if (!current()) { feedback.info('墨章：请先打开已保存的文档'); return }
      const packageDir = await pickFolderNative({ description: '选择已解压的资源包目录（包含一篇 Markdown 文档）' })
      if (!packageDir || !current()) return
      const source = await findShareDocument(packageDir)
      if (!current()) return
      if (!source) { feedback.info('墨章：请选择只含一篇 Markdown 文档的资源包目录'); return }
      const parent = await pickFolderNative({ description: '选择接收副本的父目录（将新建文件夹）' })
      if (!parent || !current()) return
      const targetProjectRoot = path.join(parent, path.parse(source).name + '-Received')
      const result = await importSharePackage({
        packageDir, targetProjectRoot, targetAssetRoot: path.join(targetProjectRoot, 'assets'),
        current, signal: task.signal,
        confirmNewProject: (file, count, manifest) => file === source && window.confirm(
          `接收 ${path.basename(file)}（${count} 处图片引用）？\n保存到：${targetProjectRoot}\n${manifest ? '按清单核对本地图片。' : '没有清单，将按包内文件名接收。'}远程链接保持原样，不联网，不修改当前文档。`,
        ),
      })
      if (this.source.disposed) return
      if (result.ok) feedback.success(`墨章：已接收 ${result.copied} 张本地图片，副本位于 ${targetProjectRoot}`)
      else if (result.problems.includes('IMPORT_CANCELLED') || task.signal.aborted) return
      else if (result.problems.includes('DOCUMENT_ENCODING_UNSUPPORTED')) feedback.error('墨章：无法无损读取文档，请将副本另存为 UTF-8 后再接收')
      else if (result.problems.includes('TARGET_PROJECT_EXISTS') || result.problems.includes('TARGET_DOCUMENT_EXISTS')) {
        feedback.info('墨章：接收目录已存在，请选择其他父目录')
      } else feedback.error('墨章：未接收文档，请检查资源包清单、图片完整性及接收目录')
    } catch { if (!this.source.disposed) feedback.error('墨章：无法读取资源包或写入副本，请检查目录') }
    finally {
      if (task.signal.aborted) feedback.cancel()
      feedback.close()
      if (this.imageConversion === task) this.imageConversion = undefined
    }
  }

  private imageRedo?: ReturnType<typeof guardReloadRedo>
  private commitImageConversion(next:string, lease:SourceLease, targets:ReadonlyMap<string,string>) {
    const write = () => this.source.commit(next,'image',lease)
    if (!targets.size) return write()
    if (!this.imageRedo) {
      this.imageRedo = guardReloadRedo(editor as unknown as TyporaUndoApi,
        () => this.tasks.warning('墨章：无法核验目标图片或文档已变化，未重做。请恢复图片后重试。'))
      this.register(() => { this.imageRedo?.dispose(); this.imageRedo = undefined })
    }
    this.imageRedo.commit(write,this.imageRedoCheck(lease.key,lease.generation,targets))
  }

  private imageRedoCheck(file:string, generation:number, targets:ReadonlyMap<string,string>) {
    return async (active:()=>boolean) => {
      if (this.imageConversion || !active()) return false
      const lease = this.source.lease()
      const task = this.imageConversion = new AbortController()
      const current = () => active() && !task.signal.aborted && !this.source.disposed && !this.source.composing &&
        !this.isSourceWriteBlocked() && lease.key === file && lease.generation === generation && this.source.isCurrent(lease) &&
        this.source.disk.allows(file,lease.markdown)
      try {
        return await verifyImageTargets(targets,current,url => this.imageGitHubSession!.readSelected(url,task.signal,current))
      } finally { if (this.imageConversion === task) this.imageConversion = undefined }
    }
  }

  private async convertImages(action: InlineOperation | 'copy' | 'cloud', image?: HTMLImageElement, selection?: ImageSelection): Promise<void> {
    if (this.imageConversion) { this.tasks.info('墨章：已有图片任务正在运行'); return }
    const task = this.imageConversion = new AbortController()
    const feedback = this.tasks.begin('处理图片引用')
    task.signal.addEventListener('abort',() => feedback.progress('正在取消图片转换'),{once:true})
    try {
      const lease = selection?.lease ?? this.source.lease()
      const file = this.source.binding().editorPath
      if (!file || !path.isAbsolute(file)) throw Error('请先保存当前文档')
      const writing = action !== 'share' && action !== 'copy'
      const current = () => {
        if (task.signal.aborted || this.source.disposed || (writing && (this.source.composing || this.isSourceWriteBlocked()))) return false
        return this.source.isCurrent(lease)
      }
      if (!current()) throw Error('文档已锁定或发生变化')
      const source = action === 'share'
        ? this.objectNumberingPersistence?.materializeNumberedMarkdown(lease.markdown).objectPlan.nextMarkdown
        : lease.markdown
      if (source == null) throw Error('编号服务尚未就绪')
      let target: string | undefined
      if (image) {
        target = imageAt(image,source,file).referenceId
      }
      const settings = await this.resolveActiveImageSettings()
      const copying = action === 'extract' || action === 'migrate'
      const policy = JSON.stringify(settings)
      const beforeCopy = async () => await this.refreshImageTransfer(current) &&
        policy === JSON.stringify(this.imageSettingsForEditor()) && this.source.disk.allows(file, lease.markdown)
      const store = (selection ? action === 'migrate' : settings.placement === 'global') ? 'library' : 'project'
      const root = copying ? resolveImagePlacement(file, settings, store) : undefined
      const directory = root && store === 'library' ? await libraryImageDirectory(root) : root ?? undefined
      if (copying && selection && !directory) {
        const message = store === 'library' ? '请先配置可写的集中图库' : '请先核对本地项目目录'
        selection.report(message)
        feedback.info(message)
        return
      }
      if (copying && !directory) throw Error('请先配置有效图库')
      if (copying && !this.imageAssetService) throw Error('图库索引暂不可用')
      if (!current() || (writing && !this.source.disk.allows(file, lease.markdown))) throw Error('文档或磁盘版本发生变化')
      const session = this.imageGitHubSession
      if (action === 'cloud' && session?.privateCloud(settings)) throw Error('PRIVATE_DESTINATION')
      const cloud = action === 'cloud' && session?.destination(settings)
      if (action === 'cloud' && !cloud) throw Error('请先连接默认云端图库并启用 GitHub 上传')
      const result = await convertImageReferences({
        ...(selection && this.imageReaders(file, settings, task.signal, current)),
        upload: cloud && session ? async (image, beforeWrite) => {
          const key = (cloud.profile.remoteDirectory ? cloud.profile.remoteDirectory + '/' : '') + imageObjectName(image)
          await beforeWrite()
          const saved = await session.upload(cloud, key, image.bytes, beforeWrite, task.signal, current)
          await recordPublicCopy(this.imageAssetService,cloud,key,image,saved,() => current() && session.selected(cloud.profile) === cloud)
          feedback.progress(saved.reused ? '已核验并复用云端图片' : '已上传并读回图片，等待更新引用')
          return saved.link
        } : undefined,
        markdown: source, file, current, target, action: action === 'copy' ? 'embed' : action, directory,
        targets: selection?.targets, beforeCopy:async()=>await beforeCopy() &&
          (store !== 'library' || !root || await libraryImageDirectory(root) === directory && current()),
        progress: (done, total) => {
          const text = `已检查 ${done} / ${total} 处引用`
          selection?.report(text)
          feedback.progress(text)
        },
        approveExtraction: (count, unique, bytes) => {
          if (!current() || !this.source.disk.allows(file, lease.markdown)) throw Error('文档或磁盘版本发生变化')
          const approved = window.confirm(
            cloud ? '将 ' + unique + ' 张图片（' + bytes + ' 字节）写入 ' + cloud.profile.owner + '/' + cloud.profile.repository +
              ' · ' + cloud.branch + ' · ' + (cloud.profile.remoteDirectory || '/') + ' 并更新 ' + count + ' 处引用。' +
              '图片将公开可见。继续？' :
            `将${action === 'migrate' || selection ? '复制' : '提取'} ${unique} 张图片（${bytes} 字节）至 ${directory}，更新 ${count} 处引用。保留原文件。继续？`)
          if (!approved) task.abort()
          return approved
        },
        validate: validateImageData,
      })
      if (!current()) throw Error('文档已变化，操作已停止')
      if (action === 'share') {
        await result.verifyAssets()
        if (!this.source.disk.allows(file, lease.markdown)) throw Error('磁盘版本发生变化')
        const name = writeNumberedCopy(path.dirname(file), path.parse(file).name + '.inline.numbered.md', result.markdown)
        if (fs.readFileSync(path.join(path.dirname(file), name), 'utf8') !== result.markdown) throw Error('文件回读不一致')
        feedback.success(`墨章：已生成 ${name}，含 ${result.count} 张图片`)
        return
      }
      if (action === 'copy') {
        await result.verifyAssets()
        if (!current() || !image || imageAt(image,source,file).referenceId !== target) throw Error('图片已变化')
        const ref = parseMarkdownImageReferences(result.markdown, file)[parseMarkdownImageReferences(source,file).findIndex(r => r.referenceId === target)]
        if (ref?.resolved.kind !== 'data') throw Error('未能生成内嵌图片')
        await navigator.clipboard.writeText(inlineImageMarkdown(ref.altText,ref.resolved.decoded))
        feedback.success('墨章：已复制内嵌 Markdown')
        return
      }
      if (copying) {
        for (const filePath of result.files) {
          if (!await beforeCopy()) throw Error('文档或图库配置已变化，已保留复制的文件')
          const {asset} = await this.imageAssetService!.upsertLocalFile({filePath, expectedSha256: path.parse(filePath).name,
            locationType: store})
          if (asset.sha256.toLowerCase() !== path.parse(filePath).name) throw Error('索引与目标文件不一致')
        }
      }
      if (!result.changed) { selection?.report('引用已是目标状态'); feedback.info('墨章：没有符合条件的图片'); return }
      if (!copying && !cloud && !image && !window.confirm(`将更新 ${result.changed} 处图片引用，涉及 ${result.unique} 张图片，文档变化 ${result.delta} 字节。继续？`)) {
        selection?.report('已取消，原引用未变')
        feedback.cancel('已取消，原引用未变')
        return
      }
      if (!current() || (copying && !await beforeCopy())) throw Error('文档或图库配置已变化，操作已停止')
      await result.verifyAssets(copying || cloud || selection ? beforeCopy : undefined)
      if (!current() || (image && imageAt(image,source,file).referenceId !== target)) throw Error('图片已变化，未修改引用')
      this.commitImageConversion(result.markdown,lease,result.redoTargets)
      selection?.report(`已更新 ${result.changed} 处引用，请保存`)
      this.documentUtilities?.requestDiagnosticsRefresh?.('IMAGE_REFERENCE_CONVERTED')
      feedback.success(`墨章：已更新 ${result.changed} 处图片引用，请保存文档`)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      const detail = e instanceof RemoteImageReadError || e instanceof MissingLocalImage ? e.message : code === 'ASSET_CHANGED' ? '图片已变化，未更新引用'
        : githubErrorMessage(e) ?? '图片引用转换未完成，请核对当前文档和图库。'
      if (task.signal.aborted) {
        selection?.report('已取消，原引用未变')
        feedback.cancel('图片转换已取消')
        return
      }
      selection?.report(detail)
      const blocked = e instanceof RemoteImageReadError ? e.privateSource : e instanceof Error && e.message === 'PRIVATE_DESTINATION'
      feedback.issue(failure('IMG','convert',detail,e,blocked ? '原引用未更改。' : '请重新检查图片引用后再试。'))
    } finally {
      feedback.close()
      if (this.imageConversion === task) this.imageConversion = undefined
    }
  }

  private readonly figureLookup = (text:string) => figureBindings(text,text.includes('ic:figure') ? this.resolveEffectiveObjectNumberingConfigs() : undefined)

  private readonly firstFigureName: FirstFigureName = (text,ref,name) => firstFigureName(this.objectNumberingPersistence,text,ref,name)

  private beginImageEdit(img: HTMLImageElement) {
    return beginImageEdit(this.source, img, {
      bindings:this.figureLookup, firstName:this.firstFigureName,
      active: () => !this.source.disposed,
      libraryRoot: () => {
        const library = this.imageSettingsForEditor().globalLibrary
        return library.mode !== 'off' && path.isAbsolute(library.root) ? library.root : undefined
      },
      conversions: ({ inline, local, absolute, file }) => {
        const choices: { label: string; run(): void }[] = []
        const offer = (label: string, action: InlineOperation | 'copy') => choices.push({ label, run: () => { void this.convertImages(action, img) } })
        if (inline) offer('提取至图库…','extract')
        if (local) {
          offer('内嵌至 Markdown','embed')
          offer('复制内嵌 Markdown','copy')
          if (absolute) offer('转为相对路径','relative')
          else offer('转为绝对路径','absolute')
          if (resolveImagePlacement(file,this.imageSettingsForEditor())) offer('迁移至当前图库…','migrate')
        }
        return choices
      },
    })
  }

  private async downloadImageFromContextMenu(img: HTMLImageElement): Promise<void> {
    const wrapper = img.closest<HTMLElement>('.md-image')
    const url = wrapper?.getAttribute('data-src')?.trim() || img.getAttribute('src')?.trim() || ''
    if (!url) {
      this.tasks.error('墨章：无法读取当前图片地址')
      return
    }
    const feedback = this.tasks.begin('下载图片')
    try {
      const result = await this.downloadImageFromToolbar({ img, url, destination: 'project', replaceReference: true })
      if (result.ok) feedback.success(result.message)
      else feedback.issue(failure('IMG','download','图片下载未完成',result,'请检查图片地址、网络和图库目录。'))
    } catch { feedback.error('图片下载未完成') }
    finally { feedback.close() }
  }

  /** 批量下载当前文档的全部远程图片；只落盘登记，不改写 Markdown。 */
  private async downloadDocumentRemoteImagesInteractive(): Promise<void> {
    const service = this.imageDownloadService
    if (!service) {
      this.tasks.error('墨章：图片下载服务未就绪，请重启 Typora 后重试')
      return
    }
    const documentPath = this.app.workspace.activeFile ?? null
    if (!documentPath) {
      this.tasks.info('墨章：当前文档尚未保存，无法确定下载目录')
      return
    }
    const transfer = this.captureImageTransfer()
    if (!transfer) { this.tasks.warning('墨章：文档未绑定、已锁定或图片配置不可用'); return }
    const { settings, current, lease: { markdown } } = transfer
    if (!await this.refreshImageTransfer(current)) { this.tasks.warning('墨章：文档或设置已变化，已取消下载'); return }
    const projectDirectory = resolveImagePlacement(documentPath, settings)
    if (!projectDirectory) {
      this.tasks.info('墨章：未指定可用图库目录，请检查图片管理设置')
      return
    }
    const controller = this.beginImageDownload()
    if (!controller) {
      this.tasks.info('墨章：已有图片下载任务正在运行')
      return
    }
    const feedback = this.tasks.begin('下载文档图片')
    controller.signal.addEventListener('abort', () => feedback.progress('正在取消图片下载'), { once: true })
    let summary: Awaited<ReturnType<typeof downloadDocumentRemoteImages>>
    try {
      summary = await downloadDocumentRemoteImages({
        markdown,
        documentPath,
        projectDirectory,
        maxConcurrent: settings.limits.maxConcurrentDownloads,
        signal: controller.signal,
        download: input => service.download({ ...input, current, revalidatePolicy: () => this.refreshImageTransfer(current) }),
      })
    } catch {
      if (controller.signal.aborted) feedback.cancel('图片下载已取消')
      else feedback.error('图片下载未完成，请检查网络和图库目录')
      return
    } finally {
      this.finishImageDownload(controller)
    }
    if (summary.total === 0) {
      feedback.info('墨章：本文档没有远程图片')
      return
    }
    const detail = `复用 ${summary.reused} 张、实际下载 ${summary.downloaded} 张、本地复制 ${summary.copied} 张、`
      + `失败 ${summary.failed} 张、取消 ${summary.cancelled} 张（网络传输 ${summary.networkTransfers} 次）`
    if (summary.failed > 0) {
      feedback.error(`墨章：${detail}；Markdown 未改动，失败项可重试`)
    } else if (summary.cancelled > 0) {
      feedback.cancel(detail + '；Markdown 未改动')
    } else {
      feedback.success(`墨章：${detail}；Markdown 未改动`)
    }
  }

  /** 只替换当前图片的 destination；保留 alt / 图号 / 图名与其他正文。 */
  private rewriteImageReferenceToLocal(
    url: string,
    filePath: string,
    target: { lease: SourceLease; occurrence: number },
    documentPath: string,
  ): { ok: boolean; reason?: string; resultKind?: 'ALREADY_LINKED' | 'REWRITTEN' } {
    const markdown = target.lease.markdown
    const selection = selectMarkdownImageReference({
      markdown,
      documentPath,
      rawDestinations: [url],
      occurrenceIndex: target.occurrence,
    })
    if (!selection.reference) return { ok: false, reason: selection.reason ?? 'NO_REFERENCE' }
    const outcome = applyReferenceDestination(
      markdown,
      selection.reference,
      relativeMarkdownImagePath(documentPath, filePath),
    )
    if (!outcome) return { ok: false, reason: 'INVALID_DESTINATION_RANGE' }
    // 目标引用已经正确：返回 ALREADY_LINKED，不触发重载，避免无意义的正文
    // 写入与撤销栈污染（alt / 图号 / 图名保持不变）。
    if (outcome.kind === 'ALREADY_LINKED') return { ok: true, resultKind: 'ALREADY_LINKED' }
    // 第三参数 false：保留 Typora 撤销历史（与现有安全写回路径一致）。
    try { this.source.commit(outcome.markdown, 'image', target.lease) }
    catch { return { ok: false, reason: '文档已切换、已锁定或内容已变化' } }
    return { ok: true, resultKind: 'REWRITTEN' }
  }

  /** 让 Typora 原生「上传图片」调用墨章 CLI（可逆：写入前自动备份 profile.data）。 */
  private async switchTyporaNativeUploader(): Promise<void> {
    const manifest = (this as unknown as { manifest?: { dir?: string } }).manifest
    const pluginDir = manifest?.dir?.trim() ?? ''
    if (!pluginDir) {
      this.tasks.error('墨章：无法定位插件目录，未修改 Typora 上传器')
      return
    }
    const nodeExecutable = findNodeExecutable()
    if (!nodeExecutable) {
      this.tasks.error('墨章：未找到 Node.js，无法切换 Typora 自定义上传器')
      return
    }
    const result = await switchTyporaUploaderToInkChapter({
      nodeExecutable,
      cliPath: path.join(pluginDir, 'upload-cli.cjs'),
      settingsFile: this.dataPath,
    })
    if (!result.ok) {
      this.tasks.error(`墨章：Typora 上传器切换失败（${result.code ?? 'UNKNOWN'}）— ${result.message}`)
      return
    }
    const applied = result.command
      ? applyTyporaUploaderRuntime({ uploader: TYPORA_CUSTOM_UPLOADER, command: result.command })
      : false
    this.tasks.info(applied
      ? '墨章：Typora 上传图片按钮已切换到墨章适配器；若当前窗口仍提示未设置，请重启 Typora'
      : '墨章：Typora 上传图片按钮已切换到墨章适配器，请重启 Typora 生效')
  }

  /** 恢复 Typora 原生上传器设置（使用最近一次自动备份）。 */
  private async restoreTyporaNativeUploader(): Promise<void> {
    const result = await restoreTyporaUploaderFromLatestBackup()
    if (!result.ok) {
      this.tasks.error(`墨章：${result.message}`)
      return
    }
    const applied = result.state
      ? applyTyporaUploaderRuntime({
        uploader: result.state.imageUploader ?? '',
        command: result.state.customImageUploader ?? '',
      })
      : false
    this.tasks.info(applied
      ? '墨章：已恢复 Typora 原生上传器设置；若当前窗口仍使用墨章适配器，请重启 Typora'
      : '墨章：已恢复 Typora 原生上传器设置，请重启 Typora 生效')
  }

  /** 同一原始远程 URL 的图片序号（不依赖 alt/文件名/图号）。 */
  private remoteImageOccurrenceIndex(img: HTMLImageElement): number {
    const root = img.closest('#write') ?? document.getElementById('write')
    if (!root) return 0
    const keyOf = (el: HTMLImageElement): string => {
      const wrapper = el.closest<HTMLElement>('.md-image')
      return wrapper?.getAttribute('data-src') ?? el.getAttribute('src') ?? ''
    }
    const key = keyOf(img)
    let index = 0
    for (const candidate of Array.from(root.querySelectorAll('img'))) {
      if (keyOf(candidate) !== key) continue
      if (candidate === img) return index
      index++
    }
    return 0
  }

  /** 界面 / 文件夹树 配置（读取侧唯一权威：缺失字段按默认值补齐）。 */
  private readUiSettings() {
    return resolveUiSettings(this.settings.get('ui' as keyof InkChapterSettings) as never)
  }

  /**
   * 手动上传单张本地图片：选择文件 → 走墨章上传器 → 复制真实 URL。
   * 不修改当前 Markdown，也不删除源文件。
   */
  private registerImageUploadCommands(): void {
    if (this.imageUploadController.signal.aborted) this.imageUploadController = new AbortController()
    this.registerCommand({
      id: 'inkchapter.image.pin-offline',
      title: '墨章：固定离线图片…',
      scope: 'editor',
      callback: () => this.exportOfflineImages(true),
    })
    this.registerCommand({
      id: 'inkchapter.image.export-offline-copy',
      title: '墨章：保存离线工作副本…',
      scope: 'editor',
      callback: () => this.exportOfflineImages(),
    })
    this.registerCommand({
      id: 'inkchapter.image.receive-portable-copy',
      title: '墨章：接收图片资源包…',
      scope: 'editor',
      callback: () => this.receivePortableImages(),
    })
    // 手动上传入口：只上传用户显式选择的单张图片，不改写 Markdown。
    this.registerCommand({
      id: 'inkchapter.image.upload-local',
      title: '墨章：上传本地图片…',
      scope: 'global',
      callback: () => this.uploadLocalImageInteractive(),
    })

    this.registerCommand({
      id: 'inkchapter.image.cancel-upload',
      title: '墨章：取消本窗口待上传图片及后续处理',
      scope: 'global',
      callback: () => {
        this.stopImageUpload()
        this.tasks.info('墨章：已请求取消本窗口后续上传。已发给 PicGo 的请求无法撤回，请核对传输记录。')
      },
    })
  }

  private async uploadLocalImageInteractive(): Promise<void> {
    const transfer = this.captureImageTransfer()
    if (!transfer) { this.tasks.warning('墨章：文档未绑定、已锁定或图片配置不可用'); return }
    const { settings, current } = transfer
    if (!settings.enabled) {
      this.tasks.info('墨章：图片管理尚未启用，请先在「设置 → 墨章 InkChapter→ 图片与资源」启用。')
      return
    }
    if (!this.imageUploadService) {
      this.tasks.error('墨章：上传服务未就绪，请重启 Typora 后重试。')
      return
    }
    if (settings.uploadService !== 'github') {
      const conflict = await this.imageUploadService.inspectInsertModeConflict()
      const suffix = conflict.hasConflict
        ? ' 当前 Typora 插入方式为「上传图片」，同样不会自动上传。'
        : ''
      this.tasks.error(`墨章：上传服务为「无」，未发起上传。请在「设置 → 墨章 InkChapter→ 图片与资源」启用 GitHub 上传服务。${suffix}`)
      return
    }

    const { signal } = this.imageUploadController
    const filePath = await pickImageFileNative({ description: '选择要上传到图床的图片' })
    if (!filePath || signal.aborted) return

    const revalidatePolicy = () => this.refreshImageTransfer(current)
    if (!await revalidatePolicy() || signal.aborted) { this.tasks.warning('墨章：文档或设置已变化，已取消上传'); return }
    const feedback = this.tasks.begin('上传图片')
    const cancelling = () => feedback.progress('正在取消后续上传，请等待传输结果')
    signal.addEventListener('abort',cancelling,{once:true})
    try {
      const result = await this.imageUploadService.uploadLocalFile({ filePath, settings, current, signal, revalidatePolicy })
      if (signal.aborted) { feedback.cancel('本地后续处理已停止，请核对已发出的上传请求'); return }
      if (!current()) { feedback.cancel('墨章：文档或设置已变化，请检查传输记录，未复制链接'); return }
      if (!result.ok) {
        feedback.issue(failure(result.errorCode.startsWith('CREDENTIAL_') ? 'AUTH' : 'IMG','upload',result.message,result.errorCode,'请检查图床设置和传输记录，确认远端状态后再试。'))
        return
      }
      let copied = false
      try {
        await navigator.clipboard.writeText(result.url)
        copied = true
      } catch { /* 剪贴板不可用时仍展示 URL */ }
      const action = result.resultKind === 'REUSED_REMOTE'
        ? 'GitHub 已有相同图片，已直接复用云端链接，无需重复上传（0 次上传）'
        : '已上传新图片（1 次上传）'
      feedback.success(`墨章：${action}${copied ? '，URL 已复制' : ''}：${result.url}`)
    } catch (error) { feedback.issue(failure('IMG','upload','上传结果未确认',error,'请核对传输记录和远端文件。')) }
    finally { signal.removeEventListener('abort',cancelling); feedback.close() }
  }

  /**
   * 构建四视图图库中心（只读）。
   * 图片管理未启用或服务未初始化时返回空数组，设置页据此显示「尚未就绪」。
   */
  private async buildImageLibraryCenter(): Promise<ImageLibraryView[]> {
    const documentPath = this.app.workspace.activeFile ?? null
    const generation = this.source.generation
    let lease: SourceLease | undefined
    if (documentPath) {
      try { lease = this.source.lease() } catch { return [] }
    }
    const settings = await this.resolveActiveImageSettings()
    const current = () => !this.source.disposed && generation === this.source.generation &&
      documentPath === (this.app.workspace.activeFile ?? null) && (!lease || this.source.isCurrent(lease)) &&
      JSON.stringify(settings) === JSON.stringify(this.imageSettingsForEditor())
    if (!settings.enabled || !this.imageAssetService || !this.imageUploadService || !current()) return []

    const paths = resolveImageDataPaths(this.imageDataBaseDir, { settings })
    const assets = await this.imageAssetService.list()
    const tasks = this.imageTransferTaskStore ? await this.imageTransferTaskStore.list() : []
    const typoraPreferences = await this.imageUploadService.readTyporaImagePreferences()

    if (!current()) return []

    let cacheUsage: { fileCount: number; totalBytes: number } | null = null
    if (paths.cacheObjectsDir) {
      try {
        const usage = await inspectDirectoryUsage(paths.cacheObjectsDir)
        cacheUsage = { fileCount: usage.fileCount, totalBytes: usage.totalBytes }
      } catch { /* 缓存目录尚未创建 */ }
    }

    if (!await this.refreshImageTransfer(current)) return []
    return buildImageLibraryCenter({
      documentPath,
      markdown: lease?.markdown ?? null,
      assets,
      tasks,
      settings,
      paths,
      typoraPreferences,
      cacheUsage,
    })
  }

  /** 界面配置应用次数（有界取证 A3，仅计数，不产生日志风暴）。 */
  private uiApplyCount = 0

  /**
   * 应用 Ribbon 可见性 —— **幂等、只写墨章自己的类、绝不与框架争夺框架类**。
   *
   * `ui.ribbon === false`（默认）= 保持 Typora 原生侧栏：
   *   仅切换 `body.inkchapter-ribbon-hidden`；框架的 `typ-ribbon--enable` **保持不动**
   *   （它是框架自己的模式状态），原生「文件 / 搜索 / 大纲」切页栏与侧栏布局改由
   *   style.scss 在墨章命名空间下恢复。状态未变化时零 DOM 写入 ⇒ 无 MutationRecord
   *   ⇒ 不触发任何观察者，也不与框架形成“写—观察”反馈环。
   *
   * 只允许由：插件设置加载完成、用户修改 `ui.ribbon`、设置页写回 触发。
   */
  /**
   * P0 — do the GLOBAL editor buffer and the active tab point at the same file?
   * A mismatch means a tab switch is in flight: reading the buffer would attach
   * another document's Markdown to this tab, and writing would land in the wrong
   * file. Consumers must pause instead of using the stale source.
   */
  private editorIds = new WeakMap<object, string>()
  private editorCount = 0
  private editorIdentity(): string {
    if (!this.editorIds.has(editor)) this.editorIds.set(editor, inkchapterRendererId + ':' + (++this.editorCount))
    return this.editorIds.get(editor)!
  }
  private diagnosticRefreshTimer?: ReturnType<typeof setTimeout>

  private cancelDiagnosticRefresh(): void {
    if (this.diagnosticRefreshTimer !== undefined) clearTimeout(this.diagnosticRefreshTimer)
    this.diagnosticRefreshTimer = undefined
  }

  private hints?: ReturnType<typeof installHints>
  private prepareIndentMigration(filePath: string, original: string) {
    try {
      const permit = this.source.writeControl.capture()
      if (!permit) return
      const lease = this.source.lease()
      if (!this.source.isCurrent(lease) || lease.markdown !== original || !path.isAbsolute(filePath) ||
        this.source.binding().activePath !== lease.key || this.app.workspace.activeFile !== filePath || this.source.composing || this.isSourceWriteBlocked() ||
        typeof File.reloadContent !== 'function' || !this.source.disk.allows(lease.key, original)) return
      return (clean: string): 'verified' | 'unchanged' | 'uncertain' => {
        if (!this.source.isCurrent(lease)) return 'unchanged'
        try {
          this.source.commitAutomatic(clean, 'migrate-indent', lease, permit)
          return 'verified'
        } catch {
          // A throwing host can already have consumed the new buffer. Preserve its layout in that case.
          return this.source.isCurrent(lease) ? 'unchanged' : 'uncertain'
        }
      }
    } catch { return }
  }

  /** P0 — refuse a write while the editor buffer and the active tab disagree. */
  private assertDocumentBinding(action: string): void {
    const binding = this.source.binding()
    if (!binding.mismatch) return
    emitRuntimeAudit('DOCUMENT-BINDING-MISMATCH', {
      action,
      editorPath: binding.editorPath,
      activePath: binding.activePath,
      decision: 'REFUSE_WRITE',
    })
    throw new Error('INKCHAPTER_DOCUMENT_BINDING_MISMATCH')
  }

  private applyRibbonVisibility(): void {
    try {
      const body = document.body
      if (!body) return
      this.uiApplyCount++
      const hidden = resolveRibbonHidden(this.readUiSettings().ribbon)
      const wrote = applyRibbonHiddenClass(body, hidden)
      if (wrote) {
        emitRuntimeAudit('INKCHAPTER-UI-RIBBON-STATE', {
          ribbonHidden: hidden,
          frameworkRibbonEnabled: body.classList.contains(FRAMEWORK_RIBBON_ENABLE_CLASS),
          domWrite: true,
          applyCount: this.uiApplyCount,
        })
      }
    } catch { /* fail-open */ }
  }

  /**
   * B3 — apply the selected academic profile only to the plugin's own CSS
   * namespace. It never rewrites the user's Markdown or Typora configuration.
   */
  private applyAcademicProfile(): void {
    try {
      const ui = this.readUiSettings()
      const profile = resolveDiagnosticProfile(ui.diagnosticProfile)
      const width = ui.academicWidthPreset === 'custom'
        ? resolveAcademicWidthModel({ customPx: ui.academicCustomWidthPx })
        : resolveAcademicWidthModel({ preset: ui.academicWidthPreset })
      const body = document.body
      if (!body) return
      const active = ui.diagnosticProfile !== 'general'
      document.documentElement.style.setProperty('--inkchapter-content-width', `${width.contentWidthPx}px`)
      body.classList.toggle('inkchapter-academic-width', active)
      body.dataset['inkchapterDiagnosticProfile'] = profile.id
      emitRuntimeAudit('INKCHAPTER-ACADEMIC-PROFILE', {
        profile: profile.id,
        contentWidthPx: width.contentWidthPx,
        clamped: width.clamped,
        active,
      })
    } catch { /* fail-open: a broken setting must never break the plugin */ }
  }

  private readDiagnosticProfile(): ResolvedDiagnosticProfile {
    try { return resolveDiagnosticProfile(this.readUiSettings().diagnosticProfile) } catch {
      return resolveDiagnosticProfile('general')
    }
  }

  // ── B2d — document-scoped async image evidence ───────────────────────────

  private refreshConfiguredUi() {
    this.applyRibbonVisibility()
    this.applyAcademicProfile()
    this.documentUtilities?.refreshContentBlockToolbar()
  }

  private tocDocumentKey(): string | null {
    const { editorPath, activePath, mismatch } = this.source.binding()
    if (mismatch || !editorPath || !activePath) return null
    return generateDocumentKey(editorPath, this.vaultRootPath ?? '')
  }

  private activeDocumentKeyForDiagnostics(): string | null {
    try {
      const fp = this.app.workspace.activeFile
      const vr = this.vaultRootPath ?? ''
      if (!fp || !vr) return null
      return generateDocumentKey(fp, vr)
    } catch { return null }
  }

  private resolveImageDestinationPath(destination: string, documentPath = this.app.workspace.activeFile): string | null {
    const raw = String(destination ?? '').trim()
    if (raw === '' || /^(?:https?:|data:|blob:|file:|\/|[A-Za-z]:[\\/]|\\\\)/i.test(raw)) return null
    let decoded = raw.split('#')[0].split('?')[0]
    try { decoded = decodeURIComponent(decoded) } catch { /* keep raw */ }
    if (!/\.(?:png|jpe?g|gif|bmp|webp|avif|svg)$/i.test(decoded)) return null
    const base = documentPath
      ? path.dirname(documentPath)
      : this.vaultRootPath
    if (!base) return null
    try { return path.resolve(base, decoded) } catch { return null }
  }

  /** Sync, document-isolated evidence for diagnostics (no file IO). */
  private getImageEvidenceForDestination(destination: string): {
    format: string | null
    sha256: string
    sizeBytes: number
  } | null {
    if (this.imageEvidenceDocKey !== this.activeDocumentKeyForDiagnostics()) return null
    const resolved = this.resolveImageDestinationPath(destination)
    if (!resolved) return null
    return this.imageEvidenceRuntime.get(resolved)
  }

  /** Evidence must be dropped when the Markdown destination changes. */
  private invalidateImageEvidenceDestinations(destinations: readonly string[]): void {
    for (const destination of destinations) {
      const resolved = this.resolveImageDestinationPath(destination)
      if (resolved) this.imageEvidenceRuntime.invalidatePath(resolved)
    }
  }

  /**
   * Fire-and-forget warm of the ACTIVE document's local images. The sync
   * diagnostics path never waits; when new evidence appears the host is asked
   * for ONE coalesced recompute.
   */
  private prewarmImageEvidenceForActiveDocument(occurrences: ReturnType<typeof parseImageSourceOccurrences>): void {
    try {
      const docKey = this.activeDocumentKeyForDiagnostics()
      if (!docKey) return
      if (this.imageEvidenceDocKey !== docKey) {
        this.imageEvidenceDocKey = docKey
        this.imageEvidenceRuntime.setDocument(docKey)
      }
      const revision = this.source.revision
      const generation = this.source.generation
      const unique = new Set<string>()
      for (const occurrence of occurrences) {
        if (!occurrence.isLocal) continue
        const resolved = this.resolveImageDestinationPath(occurrence.rawDestination)
        if (resolved) unique.add(resolved)
      }
      if (unique.size === 0) return
      const seq = ++this.imageEvidenceWarmSeq
      void this.imageEvidenceRuntime.warm([...unique]).then(appeared => {
        if (!appeared || seq !== this.imageEvidenceWarmSeq || this.source.disposed || this.source.composing ||
            generation !== this.source.generation || revision !== this.source.revision) return
        if (this.imageEvidenceDocKey !== this.activeDocumentKeyForDiagnostics()) return
        this.documentUtilities?.requestDiagnosticsRefresh?.('IMAGE_EVIDENCE_READY')
      }).catch(() => { /* evidence is optional; never break diagnostics */ })
    } catch { /* fail-open */ }
  }


  /**
   * 有界取证（A3）——3 次一次性心跳，证明 onload 之后主线程仍在运行、以及最终的
   * Ribbon 状态；发射完即停止，**不做任何轮询 / 长期观察器**。仅用于 Runtime 验收。
   */
  private emitResponsiveHeartbeats(): void {
    try {
      for (const ms of [1000, 3000, 6000]) {
        const id = window.setTimeout(() => {
          try {
            const body = document.body
            emitRuntimeAudit('INKCHAPTER-UI-RESPONSIVE-HEARTBEAT', {
              afterMs: ms,
              ribbonHidden: body.classList.contains(INKCHAPTER_RIBBON_HIDDEN_CLASS),
              frameworkRibbonEnabled: body.classList.contains(FRAMEWORK_RIBBON_ENABLE_CLASS),
              uiApplyCount: this.uiApplyCount,
              ribbonObserverCount: 0,
            })
          } catch { /* fail-open */ }
        }, ms)
        this.register(() => window.clearTimeout(id))
      }
    } catch { /* fail-open */ }
  }

  constructor(...args: ConstructorParameters<typeof Plugin>) {
    super(...args)
    console.log('[InkChapter] INKCHAPTER-BOOT-CONSTRUCTOR-SUCCESS')
  }

  /** R08 — uniform feedback for the six number-persistence commands. */
  private reportNumberingResult(result: NumberingSyncResult): void {
    if (result.status === 'APPLIED') {
      this.tasks.info(`墨章：${result.detail ?? '编号已写入源码'}`)
      return
    }
    if (result.status === 'UNCHANGED') {
      this.tasks.info('墨章：编号已是最新，无需修改')
      return
    }
    if (result.status === 'SKIPPED') {
      const detail = (result.detail ?? '').replace(/^[A-Z_]+:/, '')
      this.tasks.info(`墨章：${detail || '已跳过'}`)
      return
    }
    this.tasks.error(`墨章：${(result.detail ?? '').replace(/^[A-Z_]+:/, '') || '编号同步失败'}`)
  }

  /** R10 — uniform feedback for the object caption/number commands. */
  private reportObjectNumberingResult(result: ObjectNumberSyncResult): void {
    if (result.status === 'APPLIED') {
      this.tasks.info(`墨章：${result.detail ?? '图/表/代码/公式编号已写入源码'}`)
      return
    }
    if (result.status === 'UNCHANGED') {
      this.tasks.info('墨章：图表与代码编号已是最新，无需修改')
      return
    }
    if (result.status === 'SKIPPED') {
      const detail = (result.detail ?? '').replace(/^[A-Z_]+:/, '')
      this.tasks.info(`墨章：${detail || '已跳过'}`)
      return
    }
    this.tasks.error(`墨章：${(result.detail ?? '').replace(/^[A-Z_]+:/, '') || '对象编号同步失败'}`)
  }

  /**
   * Export the numbered Markdown copy to DOCX with an explicitly resolved
   * Pandoc. Typora does not bundle Pandoc and its process PATH may not contain
   * a normal Windows install, so the plugin owns this conversion.
   */
  private async exportNumberedDocx(): Promise<void> {
    const service = this.objectNumberingPersistence
    if (!service) { this.tasks.error('墨章：对象编号持久化服务未初始化'); return }
    try {
      this.assertDocumentBinding('exportNumberedDocx')
    } catch {
      this.tasks.error('墨章：当前文档与编辑器不一致，已取消导出。')
      return
    }
    const active = this.app.workspace.activeFile
    if (!active) { this.tasks.error('墨章：未找到当前文档路径'); return }
    const exported = service.exportNumberedMarkdown()
    if (!exported.ok || !exported.fileName || !exported.materialization) {
      this.tasks.error(`墨章：${exported.detail ?? '导出编号副本失败'}`)
      return
    }
    const pandoc = resolvePandocExecutable()
    if (!pandoc) {
      this.tasks.error('墨章：未找到 Pandoc。请安装 Pandoc（≥2.0），或设置 PANDOC_PATH 指向 pandoc 可执行文件。')
      return
    }
    const dir = path.dirname(active)
    if (exported.markdown == null) { this.tasks.error('墨章：没有可供导出的编号副本'); return }
    // Pipe the in-memory copy both ways. Pandoc never receives a user output path.
    const feedback = this.tasks.begin('导出带编号的 Word')
    let outputName: string
    try {
      // The copy inserts standalone equation numbers. Resolve identities against the original
      // snapshot, before those transient paragraphs separate a formula from its linked name.
      const { objectPlan, headingPlan } = exported.materialization
      const { links, figures, tables, fences, columns } = exportNumbers(headingPlan.nextMarkdown, exported.materialization)
      const byKind = { figure:figures, table:tables, code:fences }
      const { editorPath, mismatch } = this.source.binding()
      if (mismatch || !editorPath || this.app.workspace.activeFile !== active) throw Error('文档已切换')
      const lease = this.source.lease()
      // The document binding is a normalized identity, not the host's file path.
      const file = readEditorBoundFilePath()
      if (!file) throw Error('无法确认当前文档路径')
      const bindings = objectPlan.objects.map(o => {
        if (o.kind === 'formula' || o.action !== 'write') return o
        const label = byKind[o.kind][o.ordinal]
        return { ...o, before:label.caption, captionPlacement:label.below ? 'below' : 'above' }
      })
      const images: NonNullable<Parameters<typeof localImageResolver>[2]> = this.exportImageOptions(file, lease.markdown)
      const refs = parseMarkdownImageReferences(lease.markdown,file)
      if (refs.some(r=>r.resolved.kind==='remote' && !images.selected?.(r.resolved.decoded))) {
        const task = this.beginImageDownload()
        if (!task) throw Error('已有图片读取任务，请稍后重试。')
        try {
          const settings = this.imageSettingsForEditor(), policy = JSON.stringify(settings)
          const current = () => !task.signal.aborted && this.source.isCurrent(lease) && readEditorBoundFilePath() === file &&
            this.app.workspace.activeFile === active && policy === JSON.stringify(this.imageSettingsForEditor())
          images.selected = await wordImageSelection(refs,{
            ...this.imageReaders(file,settings,task.signal,current), current, validate:validateImageData,
            progress:(n,total)=>feedback.progress('核验 Word 图片 '+n+' / '+total),
          },images.selected)
          if (!current()) throw Error('文档或配置已变化，已取消导出')
        } finally { this.finishImageDownload(task) }
      }
      const data = renderNumberedDocx(pandoc, dir, exported.markdown, bindings, {
        links, columns, page:this.properties.current().export, typography:this.typographyControl ? this.typographyControl.forExport() : exportTypography(documentTypography(editorPath)), title:isDocumentTitle(),
      }, images)
      if (!this.source.isCurrent(lease)) throw Error('文档已变化，已取消导出')
      outputName = writeNumberedCopy(dir, exported.fileName.replace(/\.numbered\.md$/i, '.numbered.docx'), data)
    } catch (e) { feedback.issue(failure('EXP','DOCX','编号 Word 导出未完成',e,'请核对文档、图片及目标目录后重试。')); return }
    emitRuntimeAudit('OBJECT-DOCX-EXPORT', {
      fileName: outputName,
      pandoc,
      decision: 'WRITTEN',
      converter: 'pandoc-json-omml',
    })
    feedback.success(`墨章：已导出 ${outputName}`)
  }

  private effectiveObjectNumberingCache: {
    markdown: string
    captionRef: unknown
    formulaRef: unknown
    configs: ObjectNumberingConfigs
  } | null = null

  /**
   * The ONE effective Figure/Table/Code/Formula numbering config.
   *
   * Priority per object kind (never "the whole caption object exists"):
   *   explicit user format > document's own reliable source format > global
   *   default > built-in default.
   *
   * A default-filled caption config is NOT an explicit choice, so a document
   * whose source captions already use `图 1-1` keeps that format even when the
   * global preset is `global`. Runtime projections are never evidence — the
   * detector reads the Markdown source only.
   */
  private resolveEffectiveObjectNumberingConfigs(source?:string): ObjectNumberingConfigs {
    const rawCaption = this.settings.get('caption' as keyof InkChapterSettings) as
      { types?: Record<string, unknown> } | null | undefined
    const rawFormula = this.settings.get('captionFormula' as keyof InkChapterSettings) as unknown
    let markdown = ''
    try { markdown = source ?? editor.getMarkdown() } catch { markdown = '' }
    const cache = this.effectiveObjectNumberingCache
    if (cache && cache.markdown === markdown && cache.captionRef === rawCaption && cache.formulaRef === rawFormula) {
      return cache.configs
    }
    const base: ObjectNumberingConfigs = {
      figure: migrateObjectNumberingConfig('figure', rawCaption?.types?.figure),
      table: migrateObjectNumberingConfig('table', rawCaption?.types?.table),
      code: migrateObjectNumberingConfig('code', rawCaption?.types?.code),
      formula: migrateObjectNumberingConfig('formula', rawFormula),
    }
    const explicit: ObjectNumberingFormatExplicit = {
      figure: this.hasExplicitObjectNumberingFormat('figure', rawCaption?.types?.figure),
      table: this.hasExplicitObjectNumberingFormat('table', rawCaption?.types?.table),
      code: this.hasExplicitObjectNumberingFormat('code', rawCaption?.types?.code),
      formula: this.hasExplicitObjectNumberingFormat('formula', rawFormula),
    }
    const adapted = adaptObjectNumberingConfigsFromSource(base, markdown, explicit)
    const local = this.properties.current()
    for (const kind of ['figure','table','code','formula'] as const) {
      const fields = local[kind]
      if (fields) adapted.configs[kind] = { ...adapted.configs[kind], ...fields,
        ...fields.preset && !fields.scope && selectObjectPreset(fields.preset) }
    }
    this.effectiveObjectNumberingCache = { markdown, captionRef: rawCaption, formulaRef: rawFormula, configs: adapted.configs }
    return adapted.configs
  }

  /** Was THIS kind's numbering format explicitly chosen by the user? */
  private hasExplicitObjectNumberingFormat(kind: 'figure' | 'table' | 'code' | 'formula', raw: unknown): boolean {
    if (raw == null || typeof raw !== 'object') return false
    const value = raw as Record<string, unknown>
    const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(value, key)
    if (value.scope != null) return true
    if (has('preset')) return true
    const defaultTemplate = kind === 'formula' ? '({n})' : '{n}'
    if (has('template') && typeof value.template === 'string'
      && value.template.trim() !== '' && value.template !== defaultTemplate) return true
    if (has('numberingMode') && value.numberingMode !== 'continuous') return true
    if (has('numbering') && value.numbering !== 'continuous') return true
    return false
  }

  // Deduplicate per source caption, not per storage mode. Unsaved objects still project.
  private applyObjectCaptionRenderPolicy(): void {
    const service = this.captionService
    if (!service) return
    try {
      const rawCaption = this.settings.get('caption' as keyof InkChapterSettings) as
        { schemaVersion?: number; types?: Record<string, { enabled?: boolean }> } | null | undefined
      if (!rawCaption?.types) return
      this.sourceCaptionNameCache = null
      const local = this.properties.current()
      const types = { ...rawCaption.types }
      for (const kind of ['figure','table','code'] as const) {
        const fields = local[kind]
        if (fields) types[kind] = { ...types[kind], ...fields, ...fields.preset && !fields.scope && selectObjectPreset(fields.preset) }
      }
      service.applySettings({ ...rawCaption,types } as never)
      const rawFormula = this.formulaAcceptanceOverride ?? this.settings.get('captionFormula' as keyof InkChapterSettings)
      if (rawFormula || local.formula) service.applyFormulaSettings({ ...migrateObjectNumberingConfig('formula',rawFormula),...local.formula,
        ...local.formula?.preset && !local.formula.scope && selectObjectPreset(local.formula.preset) } as never)
    } catch { /* presentation-only policy must never break startup */ }
  }

  onload() {
    inkchapterRendererInitializationCount += 1
    const rememberDisk = this.source.listen()
    console.log('[InkChapter] INKCHAPTER-BOOT-ONLOAD-START')
    console.log(`[InkChapter] onload START  build=${INKCHAPTER_BUILD_ID} instance=${inkchapterRendererInitializationCount}`)

    // ── Startup SyntaxError attribution ──────────
    // Catch SyntaxError: Unexpected token ')' that may appear during
    // Typora startup and formally attribute it to InkChapter or an external
    // script (community-plugin core / Typora / another plugin).
    const startupErrorHandler = (event: ErrorEvent): void => {
      if (event.error instanceof SyntaxError && event.error.message.includes("Unexpected token ')'")) {
        const filename = event.filename ?? ''
        const stack = event.error.stack ?? ''
        const source = filename || (stack.match(/https?:\/\/[^\s)]+/) ?? [])[0] || stack.split('\n')[0] || 'unknown'
        const isInkChapter = filename.toLowerCase().includes('inkchapter') ||
          stack.toLowerCase().includes('inkchapter')
        console.info(
          `[InkChapter] SYNTAX-ERROR-ATTRIBUTION ` +
          `decision=${isInkChapter ? 'INKCHAPTER' : 'UNRELATED_EXTERNAL'} ` +
          `build=${INKCHAPTER_BUILD_ID}`,
        )
        isRuntimeAuditConsoleRequested() && console.info(
          `[InkChapter] SYNTAX-ERROR-ATTRIBUTION-EVIDENCE message=${event.error.message} ` +
          `source=${source} filename=${filename} stack=${stack.slice(0, 500)}`,
        )
      }
    }
    window.addEventListener('error', startupErrorHandler)
    // Remove after 10s — startup-only diagnostic
    setTimeout(() => window.removeEventListener('error', startupErrorHandler), 10000)

    // Runtime audit: disabled (uncomment enableRuntimeAudit() for diagnostics)
    // Register settings (must succeed for plugin to function)
    const pluginSettings = new InkChapterPluginSettings(this.app, this.manifest, DEFAULT_SETTINGS.schemaVersion)
    const profileSettings = repositoryPreferences(pluginSettings,()=>this.refreshActiveImageScope())
    try { this.registerSettings(pluginSettings) } catch (error) {
      // The already registered save observer must still guard the original version on partial startup.
      rememberDisk()
      throw error
    }
    this.register(() => pluginSettings.dispose())
    this.settings.setDefault(DEFAULT_SETTINGS)
    this.source.startProtection()
    this.register(bindHostGuides((File as unknown as { option?: { appVersion?: string } }).option?.appVersion))
    this.register(bindFileListSummaries(File))
    this.hints = installHints()
    bindForeground(() => !!this.source.interaction?.available && !this.source.disposed && !this.source.composing)
    rememberDisk()
    console.log('[InkChapter] settings registered')

    const persistenceStore = this.settings.get('numberingPersistence')
    if (persistenceStore?.persistenceRevision !== 2) {
      this.settings.set('numberingPersistence', normalizeNumberingPersistenceConfig(persistenceStore))
    }
    const savedFormula = this.settings.get('captionFormula')
    if (savedFormula) {
      const formula = migrateObjectNumberingConfig('formula', savedFormula)
      if (JSON.stringify(formula) !== JSON.stringify(savedFormula)) this.settings.set('captionFormula', formula)
    }

    // ── Schema migration: add levelRange if missing ──
    try {
      const current = this.settings.get('levelRange') as HeadingLevelRangeSettings | undefined
      if (!current) {
        this.settings.set('levelRange', {
          defaultMaxLevel: 6,
          documentOverrides: {},
        })
        console.log('[InkChapter] levelRange migration applied')
      }
    } catch (e) {
      console.error('[InkChapter] migration error:', e)
    }

    // ── Schema migration: add specialNumbering if missing ──
    try {
      const current = this.settings.get('specialNumbering') as SpecialHeadingNumberingSettings | undefined
      if (!current) {
        this.settings.set('specialNumbering', {
          unnumberedCounterPolicy: 'skip',
          nameSettings: {
            enabled: true,
            candidates: [
              '摘要', 'Abstract', '关键词', 'Keywords',
              '引言', '前言', '结语', '总结',
              '参考文献', 'References', '致谢', '附录',
              '作者简介',
            ].map((text: string) => ({ text, enabled: true })),
            matchMode: 'trim',
            matchAction: 'prompt',
          },
        })
        console.log('[InkChapter] specialNumbering migration applied')
      }
    } catch (e) {
      console.error('[InkChapter] migration error:', e)
    }

    // ── Schema migration: init formatLibrary if missing ──
    try {
      const current = this.settings.get('formatLibrary') as FormatLibrary | undefined
      if (!current || !current.version) {
        this.settings.set('formatLibrary', {
          version: 1,
          formats: [],
        })
        console.log('[InkChapter] formatLibrary migration applied')
      }
    } catch (e) {
      console.error('[InkChapter] formatLibrary migration error:', e)
    }

    // ── Schema migration: init caption settings if missing ──
    try {
      const current = this.settings.get('caption') as CaptionSettings | undefined
      if (!current || !current.types) {
        this.settings.set('caption', {
          schemaVersion: 1,
          types: {
            table: { enabled: true, position: 'above', prefix: '表', numbering: 'continuous' },
            figure: { enabled: true, position: 'below', prefix: '图', numbering: 'continuous' },
            code: { enabled: true, position: 'above', prefix: '代码', numbering: 'continuous' },
          },
        })
        console.log('[InkChapter] caption settings migration applied')
      }
    } catch (e) {
      console.error('[InkChapter] caption settings migration error:', e)
    }

    // ── Schema migration: init ui (界面 / 文件夹树) if missing ──
    try {
      const current = this.settings.get('ui') as InkChapterUiSettings | undefined
      if (!current || typeof current !== 'object') {
        this.settings.set('ui', DEFAULT_UI_SETTINGS)
        console.log('[InkChapter] ui settings migration applied')
      }
    } catch (e) {
      console.error('[InkChapter] ui settings migration error:', e)
    }

    // Build service context (exposes only needed APIs, avoids protected access)
    // R58.4: Authoritative vault root from Typora Core app.vault.path
    let vaultRoot: string | undefined
    try {
      // Access app.vault — the authoritative vault service from Typora Community Core
      const appVault = this.app.vault as { path?: string } | undefined
      if (appVault?.path) {
        vaultRoot = appVault.path
        isRuntimeAuditConsoleRequested() && console.info(`[InkChapter] SIDECAR-CONTEXT-UPDATE: vaultRoot=${vaultRoot} source=vault-service`)
      }
    } catch { /* vaultRoot stays undefined */ }
    this.vaultRootPath = vaultRoot ?? null

    // ── V1.1-GLOBAL §7/§12 — SIDECAR/AUDIT STORAGE ROOT ──────────────────
    // A REAL vault already owns a `.typora` config dir, so sidecars/audits stay
    // there. A plain document folder must NOT be turned into a vault by our own
    // writes: the community framework reads `enabledPlugins` from `<folder>/.typora`
    // whenever it exists, so creating it silently disables this user-level plugin
    // on the next start. Non-vault storage goes to a per-folder USER-LEVEL dir.
    const storageRoot = resolveInkChapterStorageRoot({
      vaultPath: vaultRoot ?? null,
      userHome: (() => { try { return os.homedir() } catch { return null } })(),
      localDotTyporaPresent: vaultRoot ? fs.existsSync(path.join(vaultRoot, '.typora')) : false,
    })
    this.uploaderPort = installedUploader(this.manifest.dir,this.dataPath)
    this.projectPort = storageRoot ? projectAccess(this.app.workspace,path.join(storageRoot,'.typora','inkchapter','project-migrations')) : undefined
    this.imageProjectMigration = new ImageProjectMigrationController({
      backupRoot: storageRoot ? path.join(storageRoot, '.typora', 'inkchapter', 'project-migrations') : null,
      initialProjectRoot: () => {
        const active = resolveActiveDocumentPath(this.app.workspace.activeFile)
        const configured = this.imageSettingsForEditor().projectRoot
        return configured || (active ? path.dirname(active) : null)
      },
      pickDirectory: (description, initialDirectory) => pickFolderNative({ description, initialDirectory }),
      confirm: message => window.confirm(message),
      begin: () => this.tasks.begin('正在预检项目图库','window'),
      notify: (message, kind) => {
        const status = this.tasks.begin('项目图库','window')
        if (kind === 'error') status.issue({ domain:'LIB', stage:'migration', title:'项目图库需要处理', explanation:message, action:'请核对项目、备份和引用状态。', persistent:true, scope:'window' })
        else status.info(message)
      },
      openDocuments: () => collectOpenDocumentSnapshot(this.app.workspace as unknown),
      protectedDocument: file => this.source.disposed || this.source.protection?.hasRecovery(file) !== false,
    })
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] SIDECAR-CONTEXT-UPDATE: vaultRoot=${vaultRoot ?? 'null'} ` +
      `storageRoot=${storageRoot ?? 'null'} source=storage-root-authority`,
    )

    // ── File-backed forensic audit sink (pure observability, fail-open) ──
    // File and console details are independently opt-in. Persisting
    // JSONL would otherwise write to disk from the editing hot path.
    // `sessionId` stays function-scoped: the runtime identity audit below
    // reports it regardless of whether the file sink is enabled.
    const sessionId = `sess-${Date.now()}`
    if (isRuntimeAuditSinkRequested()) {
      initializeForensicSink({ vaultRoot: storageRoot, buildId: INKCHAPTER_BUILD_ID, sessionId })
    } else {
      isRuntimeAuditConsoleRequested() && console.info('[InkChapter] RUNTIME-AUDIT-SINK: disabled (console-only)')
    }

    // ── 界面配置：Ribbon 可见性（在 sink 就绪后应用；幂等、无长期观察器） ──
    try {
      this.register(this.settings.onChange('*', () => {
      this.applyRibbonVisibility()
      this.applyAcademicProfile()
    }))
    } catch { /* fail-open */ }
    const ribbonWasHidden = document.body.classList.contains(INKCHAPTER_RIBBON_HIDDEN_CLASS)
    this.register(() => applyRibbonHiddenClass(document.body,ribbonWasHidden))
    this.applyRibbonVisibility()
    this.emitResponsiveHeartbeats()

    // ── GLOBAL LOAD AUDIT (Block-Gap Transaction Closure V1.1-GLOBAL §12/§14) ──
    // Observability ONLY (fail-open): InkChapter is a Typora USER-LEVEL plugin,
    // so it must load for ANY document path — with or without a local `.typora`.
    let documentContext: InkChapterDocumentContext | undefined
    try {
      const docPath = this.app.workspace.activeFile ?? null
      const docDir = docPath ? path.dirname(docPath) : null
      const localDot = docDir ? fs.existsSync(path.join(docDir, '.typora')) : false
      const localPlugin = localDot && docDir
        ? fs.existsSync(path.join(docDir, '.typora', 'plugins', INKCHAPTER_PLUGIN_ID))
        : false
      const authority = resolveInkChapterPathAuthority({
        userHome: os.homedir(),
        reportedInstallRoot: null,
        documentPath: docPath,
        workspaceRoot: vaultRoot ?? null,
        vaultRoot: vaultRoot ?? null,
        localDotTyporaPresent: localDot,
        localInkChapterPluginPresent: localPlugin,
      })
      // §6 — the SPLIT document context is threaded into the service context so
      // business code never has to infer document/plugin roots from one vaultRoot.
      documentContext = toInkChapterDocumentContext(authority)
      emitRuntimeAudit('INKCHAPTER-GLOBAL-LOAD-AUDIT', {
        ...buildInkChapterGlobalLoadAudit(authority, true, 1),
      })
    } catch { /* observability must never block initialization */ }

    const readStructuralMarkdown = () => readDocumentStructure(this.source.binding().mismatch, this.app.workspace.activeFile ?? null)

    const ctx: ServiceContext = {
      notify: message => this.tasks.info(message),
      settings: this.settings,
      vaultRoot,
      storageRoot,
      documentContext,
      onWorkspaceEvent: (event, listener) => {
        const dispose = this.app.workspace.on(event as never, listener as never)
        this.register(dispose)
        return dispose
      },
      onEditorEvent: (event, listener) => {
        const dispose = this.app.features.markdownEditor.on(event as never, listener as never)
        this.register(dispose)
        return dispose
      },
      registerDisposable: (fn) => this.register(fn),
      getActiveFilePath: () => this.app.workspace.activeFile ?? null,
      getDocumentBinding: () => this.source.binding(),
      // Delayed heading-level enforcement must not carry an old document's
      // effective policy into a newly active editor.
      getDocumentEpoch: () => this.source.generation,
      getSourceRevision: () => this.source.revision,
      documentHeading: () => this.properties.current().heading,
      writeDocumentHeadingSwitches: changes => this.properties.capture().apply({ heading: changes }),
      commitHeadingSwitches: (next, check) => pluginSettings.commitNumbering('headingNumberingScopes', next, check),
      reportHeadingSwitchFailure: () => this.tasks.warning('无法保存当前文档的标题编号设置，请检查文档和配置状态。'),
      reconcileClearHistory: (root, changes) => {
        this.numberingPersistence?.reconcileClearHistory()
        if (!this.source.disposed && !this.source.composing && !this.source.binding().mismatch) {
          reconcileNativeHeadings(editor, root, changes)
        }
      },
      // R10 Closure §2.1 — `getMarkdown()` is the GENERAL read path consumed by
      // ~18 places (not only blank-gap). It stays the incremental mirror exactly
      // as before: forcing serialization here would tax every consumer.
      getMarkdown: () => {
        // P0 — never expose another tab's buffer while a switch is in flight.
        if (this.source.binding().mismatch) return ''
        return editor.getMarkdown()
      },
      reloadContent: (markdown: string) => {
        this.assertDocumentBinding('reloadContent')
        this.source.commit(markdown, 'numbering')
      },
      prepareIndentMigration: (filePath, source) => this.prepareIndentMigration(filePath, source),
      reloadContentPreservingUndo: (markdown: string) => {
        this.assertDocumentBinding('reloadContentPreservingUndo')
        this.source.commit(markdown, 'numbering')
      },
      getCursorOffset: () => {
        try { return this.app.features.markdownEditor.selection.getCursor() } catch { return null }
      },
      setCursorOffset: (offset: number) => {
        try { this.app.features.markdownEditor.selection.setCursor(offset) } catch { /* fail-open */ }
      },
      // P0-3 — 结构边界 Delete 被阻止时的即时提示（复用墨章 toast 组件）。
      showTransientHint: (message: string) => this.documentUtilities?.showTransientHint(message),
    }

    // Init heading numbering (safe: service is optional)
    try {
      const adapter = new HeadingDomAdapter()
      this.numberingService = new HeadingNumberingService(ctx, adapter)
      console.log('[InkChapter] service created')
    } catch (e) {
      console.error('[InkChapter] 标题编号服务初始化失败，编号功能不可用', e)
      this.tasks.error('墨章：标题编号服务初始化失败，编号功能暂不可用')
    }

    // Navigation owns the native TOC lifecycle and must remain available even
    // when optional heading numbering fails to initialize. Numbering only
    // publishes labels into this independent controller when it is available.
    try {
      this.registerCommand(insertTocCommand({
        read: () => this.source.lease(), commit: (lease, next) => this.source.commit(next, 'insert-toc', lease),
        info: message => this.tasks.info(message), warning: message => this.tasks.warning(message),
      }))
      const numberingService = this.numberingService
      activateNativeToc({
        readSettings: () => this.settings.get('ui'),
        documentKey: () => this.tocDocumentKey(),
        onDocumentChange: listener => {
          for (const event of ['file:open', 'active-leaf:change']) {
            this.register(this.app.workspace.on(event as never, listener as never))
          }
        },
        onSettingsChange: listener => {
          this.register(this.settings.onChange('ui', (_key, value) =>
            listener(value as InkChapterSettings['ui'] | undefined)))
        },
        onHeadingLabels: numberingService
          ? listener => this.register(numberingService.subscribeEffectiveHeadingLabels(listener))
          : undefined,
        register: dispose => this.register(dispose),
      })
      activateOutlineFolding(() => !this.source.disposed && !this.source.binding().mismatch, {
        register: dispose => this.register(dispose),
        onDocumentChange: listener => {
          for (const event of ['file:open', 'active-leaf:change']) {
            this.register(this.app.workspace.on(event as never, listener as never))
          }
        },
      })
    } catch (e) {
      // Typora's native TOC continues to render from Markdown even if the
      // optional InkChapter navigation projection cannot start.
      console.error('[InkChapter] 导航目录增强初始化失败，保留 Typora 原生目录', e)
    }

    // ── R08 — heading number persistence (source write / adoption / export) ──
    const boundNumberingFile = () => this.source.binding().mismatch
      ? null : resolveActiveDocumentPath(this.app.workspace.activeFile)
    try {
      const persistence = new NumberingPersistenceService({
        prefixStorage: () => window.localStorage,
        editorRevision: () => this.source.composing || this.source.disposed ? null : this.source.revision,
        automaticWriteRevision: () => this.source.automaticWriteRevision,
        settings: this.settings,
        history: () => {
          const undo = (editor as unknown as TyporaUndoApi).undo
          if (!undo || !Array.isArray(undo.commandStack) || typeof undo.index !== 'number' ||
              this.source.disposed || !boundNumberingFile()) return
          return { generation: this.source.generation, index: undo.index, commandStack: undo.commandStack }
        },
        getDocumentKey: () => this.numberingService?.getDocumentKey() ?? null,
        getMarkdown: () => {
          try { return editor.getMarkdown() } catch { return null }
        },
        getHeadingSettings: () => this.numberingService?.getEffectiveSettings()
          ?? DEFAULT_SETTINGS.headingNumberingScopes!.globalDefault,
        getSourceOverrideEntries: () => this.numberingService?.getSourceOverrideSnapshot()
          ?? { entries: [], counterPolicy: 'skip' },
        shouldUseAdaptiveDocumentStyle: () => this.numberingService?.isAdaptiveDocumentStyleActive() ?? false,
        getActiveFilePath: boundNumberingFile,
        reloadContentPreservingUndo: (markdown, current) => {
          if (current) this.source.commitAutomatic(markdown, 'numbering', this.source.lease(), current)
          else this.source.commit(markdown, 'numbering')
        },
        // R04 — a source write invalidates the cached projection plan. Recompute
        // immediately AND after the editor has settled so a correct source
        // number is always ADOPT_SOURCE (no stale `6.1` decoration).
        // R39 — the SOURCE also changed, so the published diagnostics snapshot
        // must be recomputed against it; otherwise the `6.` mismatch row stays
        // visible after the repair.
        onSourceNumberWritten: () => {
          const generation = this.source.generation
          const file = boundNumberingFile()
          this.numberingService?.reconcileAfterSourceWrite()
          this.documentUtilities?.requestDiagnosticsRefresh?.('SOURCE_NUMBER_WRITTEN')
          setTimeout(() => {
            if (this.source.disposed || !file || generation !== this.source.generation || file !== boundNumberingFile()) return
            try { this.numberingService?.reconcileAfterSourceWrite() } catch { /* disposed */ }
            try { this.documentUtilities?.requestDiagnosticsRefresh?.('SOURCE_NUMBER_SETTLED') } catch { /* disposed */ }
          }, 350)
        },
        writeExportFile: (fileName: string, content: string) => {
          try {
            const active = this.app.workspace.activeFile
            if (!active) return null
            // Never overwrite the original document — the suffix is enforced here.
            if (!fileName.toLowerCase().endsWith('.numbered.md')) return null
            this.assertDocumentBinding('export')
          return writeNumberedCopy(path.dirname(active), fileName, content)
          } catch { return null }
        },
        notify: (kind, message) => {
          if (kind === 'error') this.tasks.error(`墨章：${message}`)
          else this.tasks.info(`墨章：${message}`)
        },
        onEditorEdit: (listener) => this.app.features.markdownEditor.on('edit' as never, listener as never),
        // ONE combined save transaction (see handlePersistenceSave).
        onDocumentSwitch: (listener) => {
          const disposeOpen = this.app.workspace.on('file:open' as never, listener as never)
          const disposeLeaf = this.app.workspace.on('active-leaf:change' as never, listener as never)
          return () => { disposeOpen(); disposeLeaf() }
        },
        registerDisposable: (fn) => this.register(fn),
      })
      this.registerCommand({ id: 'inkchapter.document.toggle-write', title: '切换当前文档自动写入', scope: 'editor',
        hotkey: 'Ctrl+Alt+M', callback: () => this.source.writeControl.toggle() })
      persistence.start()
      this.register(() => persistence.dispose())
      this.numberingPersistence = persistence
      persistence.bindEditor()
      if (this.numberingService) {
        this.register(this.numberingService.onSettingsChanged(persistence.refreshEditor))
        this.register(this.numberingService.subscribeEffectiveHeadingLabels(persistence.refreshStructure))
        this.numberingService.bindOutlineNumbering(() => !this.source.disposed && this.numberingPersistence === persistence,
          () => persistence.refreshNumbering())
      }
      this.register(protectSourceHeadings(persistence, () => !this.source.composing && !this.source.disposed && !!boundNumberingFile(),
        source => {
          this.objectNumberingPersistence?.sourceViewChanged(source)
        }))
      this.register(protectHeadingNumbers(heading => {
        if (this.source.composing || this.source.disposed || !boundNumberingFile()) return null
        return managedHeadingPrefix(heading, persistence)
      }))
    } catch (e) {
      console.error('[InkChapter] 编号持久化服务初始化失败，源码编号功能不可用', e)
    }

    // ── R10 — figure / table / code / formula caption source persistence ──
    let refreshObjectLinks: (() => void) | undefined
    try {
      const objectPersistence = new ObjectNumberPersistenceService({
        settings: this.settings,
        automaticWriteRevision: () => this.source.automaticWriteRevision,
        getDocumentKey: () => this.numberingService?.getDocumentKey() ?? null,
        getMarkdown: () => {
          try { return editor.getMarkdown() } catch { return null }
        },
        getHeadingSettings: () => this.numberingService?.getEffectiveSettings()
          ?? DEFAULT_SETTINGS.headingNumberingScopes!.globalDefault,
        getSourceOverrideEntries: () => this.numberingService?.getSourceOverrideSnapshot()
          ?? { entries: [], counterPolicy: 'skip' },
        getObjectNumberingConfigs: markdown => this.resolveEffectiveObjectNumberingConfigs(markdown),
        shouldUseAdaptiveDocumentStyle: () => this.numberingService?.isAdaptiveDocumentStyleActive() ?? false,
        getActiveFilePath: boundNumberingFile,
        reloadContentPreservingUndo: (markdown, removeOwned, current) => {
          if (current) this.source.commitAutomatic(markdown, 'numbering', this.source.lease(), current)
          else this.source.commit(markdown, removeOwned ? 'remove-owned-tag' : 'numbering')
        },
        writeExportFile: (fileName: string, content: string) => {
          try {
            const active = this.app.workspace.activeFile
            if (!active) return null
            if (!fileName.toLowerCase().endsWith('.numbered.md')) return null
            this.assertDocumentBinding('export')
          return writeNumberedCopy(path.dirname(active), fileName, content)
          } catch { return null }
        },
        notify: (kind, message) => {
          if (kind === 'error') this.tasks.error(`墨章：${message}`)
          else this.tasks.info(`墨章：${message}`)
        },
        onEditorEdit: (listener) => this.app.features.markdownEditor.on('edit' as never, listener as never),
        onDocumentSwitch: (listener) => {
          const disposeOpen = this.app.workspace.on('file:open' as never, listener as never)
          const disposeLeaf = this.app.workspace.on('active-leaf:change' as never, listener as never)
          return () => { disposeOpen(); disposeLeaf() }
        },
        // Structure events are eligible for source writes only in edit mode.
        onHeadingStructureChange: (listener) =>
          this.numberingService?.subscribeHeadingNumberingSnapshot((_snapshot, reason) => {
            if (reason === 'COMMITTED') listener()
          }) ?? (() => {}),
        registerDisposable: (fn) => this.register(fn),
      })
      objectPersistence.start()
      this.register(() => objectPersistence.dispose())
      this.objectNumberingPersistence = objectPersistence
      const navigation = bindReferenceNavigation(() => objectPersistence.getObjectRegistry(),
        () => objectPersistence.getObjectPresentation())
      refreshObjectLinks = navigation.refresh
      this.register(navigation.dispose)
      const dismiss = () => { this.captionPopover.close(); this.captionContextMenu?.close() }
      this.register(this.app.workspace.on('active-leaf:change' as never,dismiss as never))
      this.register(this.app.workspace.on('file:open' as never,dismiss as never))
      this.register(() => { dismiss(); this.objectMenu = undefined })
      let referenceDialog: HTMLDialogElement | undefined
      this.register(() => { referenceDialog?.remove(); this.mountDocumentObjects = undefined })
      const open = (manage:boolean, initial?:ObjectSelection, anchor?:HTMLElement,
        embedded?: { container: HTMLElement; close(): void }) => {
        if (referenceDialog?.open) { referenceDialog.focus(); return }
        try {
          const lease = this.source.lease()
          const { markdown } = lease
          const view = objectPersistence.getObjectRegistry(markdown)
          if (!view || (!view.objects.length && !(manage && view.headings.length))) {
            if (!embedded) this.tasks.info('当前文档没有可管理的独立对象。')
            return
          }
          const current = () => this.source.isCurrent(lease) && objectPersistence.getObjectRegistry() === view
          if (initial && (!view.owns(initial.item,markdown) || !current())) { this.tasks.warning('对象已变化，请重新选择。'); return }
          let offset:number | undefined
          try { offset = referenceCaret(markdown, imageInsertionPoint) } catch { /* browsing needs no caret */ }
          const track = (dialog?: HTMLDialogElement) => {
            referenceDialog = dialog
            dialog?.addEventListener('close', () => { if (referenceDialog === dialog) referenceDialog = undefined }, { once:true })
          }
          const apply = (next:string, witness?:import('./infrastructure/reviewed-object-body').ReviewedBody) => {
            if (!current()) throw Error('STALE_OBJECT')
            const restore = this.documentUtilities?.host.captureObjectEditFolds()
            this.source.commit(next, 'caption', lease,undefined,undefined,undefined,undefined,undefined,witness)
            if (restore) requestAnimationFrame(() => restore(next))
          }
          if (initial?.focus === 'name' && anchor) {
            const { item } = initial
            const kind = item.numbering.kind
            if (kind === 'formula' || this.isSourceWriteBlocked()) return
            this.documentUtilities?.host.closeImageEditor()
            this.captionContextMenu?.close()
            this.captionPopover.open({ anchor, kind, current, name:item.name || initial.legacyName || '',
              mode:item.mode, number:item.effectiveNumber,
              apply:change => {
                if (!current()) throw Error('STALE_OBJECT')
                if (item.metadataRange && change.name === item.name && change.mode === item.mode && (change.mode !== 'manual' || change.number === item.effectiveNumber)) return
                const next = planObjectChange(view,markdown,objectPersistence.getDiagnosticsFacts(),[item],change).next
                if (next !== markdown) apply(next)
              },
            })
            return
          }
          const insert = (initial?:DocumentObject) => {
            if (offset == null || !current()) { this.tasks.warning('请将光标放在能唯一定位的普通正文段落中，再插入交叉引用。'); return }
            const point = offset
            track(openReferenceDialog(view, (item, display) => {
              if (!current()) throw Error('STALE_OBJECT')
              const insertion = planReferenceInsertion(view,item,markdown,objectPersistence.getDiagnosticsFacts(),point,display)
              apply(insertion.next,insertion.witness)
            },initial))
          }
          if (!manage) { insert(initial?.item); return }
          const copy = async (item:DocumentObject,scope:ObjectCopy) => {
            if (!current()) throw Error('STALE_OBJECT')
            const binding = scope === 'reference' && !item.persistentId
              ? bindReferenceTarget(view,item,markdown,objectPersistence.getDiagnosticsFacts()) : undefined
            const text = binding ? copyObjectMarkdown(binding.after,binding.next,binding.target,scope) : copyObjectMarkdown(view,markdown,item,scope)
            if (binding) apply(binding.next,binding.witness)
            const result = await writePlainText(text, { getEditor:() => editor, getElectron:readClipboardHost })
            if (!result.ok) throw Error('COPY_FAILED')
            return result.verified
          }
          if (initial?.focus === 'copy') {
            void copy(initial.item,'reference').then(verified => this.tasks.info(verified ? '已复制并核对对象引用。' : '已写入剪贴板，当前环境不支持回读。'),
              () => this.tasks.warning('对象引用未能复制，请检查目标和剪贴板。'))
            return
          }
          const manager = openObjectManager(view, {
            locateHeading: index => {
              if (!current()) return false
              const entries = this.numberingService?.getCanonicalHeadingFrame()?.entries
              const target = entries?.[index]?.element
              if (!target?.isConnected || !target.getClientRects().length || entries?.length !== view.headings.length ||
                  target.tagName !== 'H' + view.headings[index]?.level) return false
              target.scrollIntoView({block:'center', inline:'nearest'})
              return true
            },
            insert: offset == null ? undefined : insert, apply, copy,
            preview: (items,change) => {
              if (!current()) throw Error('STALE_OBJECT')
              return planObjectChange(view,markdown,objectPersistence.getDiagnosticsFacts(),items,change)
            },
            locate: (item,index) => {
              if (!current()) return false
              const links = objectLinkLocations(item,view)
              let target:HTMLElement | undefined = index == null ? links?.target : links?.refs[index]
              if (!item.persistentId && index == null) {
                const { kind,ordinal } = item.numbering
                const roots = kind === 'formula' ? Array.from(document.querySelectorAll<HTMLElement>('#write > .md-math-block'))
                  : this.captionService?.captionFrame(markdown)?.adapter.collectTargets().filter(o => o.type === kind).map(o => o.root)
                if (roots?.length === view.objects.filter(o => o.numbering.kind === kind).length) target = roots[ordinal]
              }
              if (!target?.getClientRects().length) return false
              target.scrollIntoView({ block:'center', inline:'nearest' })
              return true
            },
          },initial,embedded)
          if (embedded) return current
          track(manager)
        } catch { if (!embedded) this.tasks.warning('无法读取当前文档，请检查编辑状态。') }
      }
      this.objectMenu = el => {
        if (this.source.composing || !el.closest('img, table.md-table, pre.md-fences, .md-math-block, [data-inkchapter-caption], .inkchapter-source-caption, a.md-inner-link')) return []
        let item:DocumentObject | undefined
        try {
          const view = objectPersistence.getObjectRegistry()
          if (view) item = objectContextTarget(view,el)
        } catch { return [] }
        if (!item) return []
        const legacyName = !item.captionRange && !item.metadataRange ? this.captionService?.getSemanticNameForElement(el) ?? undefined : undefined
        const kind = item.numbering.kind
        const anchor = el.closest<HTMLElement>('.inkchapter-source-caption, .inkchapter-caption, img, table.md-table, pre.md-fences, .md-math-block')
        if (!anchor) return []
        const items:CaptionMenuItem[] = []
        if (kind !== 'formula') items.push({ label:captionTitles[kind] + '…', edit:true,
          action:() => open(true,{item,focus:'name',legacyName},anchor) })
        items.push({label:'复制引用',disabled:!item.effectiveNumber && !item.name,action:() => open(true,{item,focus:'copy'})})
        items.push({label:'查看引用（' + item.references.length + '）',disabled:!item.references.length,action:() => open(true,{item,focus:'refs'})})
        return items
      }
      this.mountDocumentObjects = (container,close) => open(true,undefined,undefined,{container,close})
      this.registerCommand({ id:'inkchapter.object.manage', title:'墨章：文档对象', scope:'editor', callback:() => { open(true) } })
      this.registerCommand({ id:'inkchapter.object.insert-reference', title:'墨章：插入交叉引用', scope:'editor', callback:() => open(false) })
    } catch (e) {
      console.error('[InkChapter] 对象编号持久化服务初始化失败，图表与代码编号不可用', e)
    }

    // Init caption system (table/figure/code caption naming + numbering)
    try {
      const captionCtx: CaptionServiceContext = {
        refreshObjectLinks,
        vaultRoot,
        getActiveFilePath: () => this.app.workspace.activeFile ?? null,
        getDocumentKey: () => {
          const fp = this.app.workspace.activeFile
          const vr = vaultRoot ?? ''
          if (!fp || !vr) return null
          try { return generateDocumentKey(fp, vr) } catch { return null }
        },
        getEditorRoot: () => document.getElementById('write') as HTMLElement | null,
        getHeadingNumberingSnapshot: () => this.numberingService?.getCurrentHeadingNumberingSnapshot() ?? null,
        // ONE effective object-format authority (document inference included),
        // shared by rendering, diagnostics and export copies.
        getEffectiveObjectNumberingConfigs: () => this.resolveEffectiveObjectNumberingConfigs(),
        resolvePrecedingSemanticHeading: (target) => this.numberingService?.resolvePrecedingSemanticHeading(target) ?? null,
        resolvePrecedingSemanticHeadingBatch: (targets) => this.numberingService?.resolvePrecedingSemanticHeadingBatch(targets) ?? targets.map(() => ({ bound: false as const, reason: 'NO_SERVICE' })),
        getHeadingBindingGeneration: () => this.numberingService?.getHeadingBindingGeneration() ?? 0,
        getCanonicalHeadingFrame: () => this.numberingService?.getCanonicalHeadingFrame() ?? null,
        getCanonicalHeadingFrameFingerprint: () => this.numberingService?.getCanonicalHeadingFrameFingerprint() ?? '',
        subscribeCanonicalHeadingFrame: (listener, opts) => {
          if (!this.numberingService?.subscribeCanonicalHeadingFrame) return () => {}
          return this.numberingService.subscribeCanonicalHeadingFrame(listener, opts)
        },
        getMarkdown: () => {
          try { return editor.getMarkdown() } catch { return '' }
        },
        renameFigure: (root: HTMLElement, name: string) => {
          try {
            const img = root.matches('img') ? root as HTMLImageElement : root.querySelector('img')
            const file = this.source.binding().editorPath
            if (!file || !img?.isConnected) throw Error('请重新选择图片')
            const lease = this.source.lease()
            const ref = imageAt(img,lease.markdown,file)
            const next = this.firstFigureName(lease.markdown,ref,name)?.next ?? editImage(lease.markdown,ref,{alt:name},this.figureLookup)
            if (next !== lease.markdown) this.source.commit(next,'image',lease)
          } catch (error) { this.tasks.issue(failure('IMG','rename','图名未能更新',error,'请检查文档锁定状态并重新选择图片。')) }
        },
        // R61 — source caption names (table/code) come from the SAME object
        // plan that persists/adopts them; rendering and diagnostics never rely
        // on a sidecar-only name.
        getSourceCaptionNames: () => {
          try {
            const markdown = editor.getMarkdown()
            if (this.sourceCaptionNameCache?.markdown === markdown) {
              return this.sourceCaptionNameCache.rows
            }
            const view = this.objectNumberingPersistence?.getObjectPresentation()
            const rows = (view?.objects ?? [])
              .filter(({ numbering:o }) => o.kind !== 'formula' && o.captionLine != null)
              .map(({ numbering:o, mode, metadataRange, imageTitle, name }) => ({
                fixedNumber: mode === 'auto' ? undefined : o.detectedNumber,
                explicit: !!metadataRange,
                type: o.kind as 'figure' | 'table' | 'code',
                ordinal: o.ordinal,
                title: o.detectedTitle.trim(),
                fallback: o.kind === 'figure' && metadataRange && !o.detectedTitle.trim() ? name : undefined,
                hasCaptionLine: !imageTitle,
              }))
            this.sourceCaptionNameCache = { markdown, rows }
            return rows
          } catch { return [] }
        },
        reloadContent: (markdown: string) => {
          this.source.commit(markdown, 'caption')
        },
        readActiveFileContent: () => {
          try {
            const fp = this.app.workspace.activeFile
            if (!fp) return null
            return fs.readFileSync(fp, 'utf8')
          } catch { return null }
        },
        onEditorEvent: (event, listener) => {
          const dispose = this.app.features.markdownEditor.on(event as never, listener as never)
          this.register(dispose)
          return dispose
        },
        onWorkspaceEvent: (event, listener) => {
          const dispose = this.app.workspace.on(event as never, listener as never)
          this.register(dispose)
          return dispose
        },
        registerDisposable: (fn) => this.register(fn),
      }
      this.captionService = new CaptionService(captionCtx)
      this.captionService.start()
      this.register(bindTableCaptionGap())
      this.register(bindPairedNames(this.source))
      const layout = this.exportLayout = new ExportLayout(() => this.source.binding().editorPath ?? '',undefined,this.properties)
      const isTitle = isDocumentTitle
      const typography = this.typographyControl = new TypographyControl(() => this.source.binding().editorPath ?? '', isTitle,this.properties)
      const layers = this.propertyLayers = ()=>{
        const key = this.activeDocumentKeyForDiagnostics()
        const ui = this.settings.get('ui')
        return { effective:{ images:imagePolicy(this.imageSettingsForEditor()), heading:this.numberingService?.getEffectiveSettings(),
          checks:{ ...resolveHeadingChecks(ui,key), ...this.properties.current().checks },
          ...this.resolveEffectiveObjectNumberingConfigs(), typography:typography.current(), export:layout.current() },
          legacy:()=>({ heading:key ? this.numberingService?.getScopeStore().documentOverrides[key]?.settings : undefined,
            checks:key ? ui?.headingCheckOverrides?.[key] : undefined,
            typography:typography.previousDocument(),export:layout.previousDocument() }) }
      }
      const properties = documentPropertiesDialog(this.properties,layers)
      this.register(()=>{ this.propertyLayers = undefined })
      this.register(properties.dispose)
      this.registerCommand({id:'inkchapter.document.properties',title:'墨章：文档属性',scope:'editor',callback:()=>{
        try { properties.open() } catch (err) { this.tasks.warning('墨章：无法读取文档属性。'+(err as Error).message) }
      }})
      typography.refresh()
      let prior = this.properties.current()
      const refreshProperties = () => {
        const next = this.properties.current()
        if (next === prior) return
        const {typography:before,...oldRules}=prior
        const {typography:after,...newRules}=next
        prior = next
        typography.refresh()
        if ((before || after) && JSON.stringify(oldRules)===JSON.stringify(newRules)) return
        this.effectiveObjectNumberingCache = null
        this.applyObjectCaptionRenderPolicy()
        this.numberingService?.reconcileAfterSourceWrite()
        this.documentUtilities?.requestDiagnosticsRefresh?.('DOCUMENT_PROPERTIES')
      }
      const metadata = this.properties.observe(refreshProperties, block=>typography.syncMetadata(block))
      this.register(metadata.dispose)
      this.register(this.app.workspace.on('file:open', metadata.request as never))
      this.register(() => { this.typographyControl = undefined; typography.dispose() })
      this.register(this.app.workspace.on('active-leaf:change', () => typography.refresh()) as never)
      this.registerCommand({id:'inkchapter.document.show-properties',title:'墨章：显示文档属性',scope:'editor',callback:()=>typography.showProperties()})
      this.registerCommand({id:'inkchapter.document.typography',title:'墨章：文档排版',scope:'editor',callback:()=>typography.show()})
      this.register(bindWordLayout((editor as unknown as { export?: Parameters<typeof bindWordLayout>[0] }).export,
        message => this.tasks.error(`墨章：${message}`),
        () => wordImagePlan(editor.getMarkdown(), this.source.binding().editorPath ?? ''),
        () => {
          const plan = resolveExportNumbers()
          return { ...typography.exportStyle(), columns:plan?.columns, links:plan?.links }
        }))
      this.register(bindPngCapture((editor as unknown as { export?: Parameters<typeof bindPngCapture>[0] }).export,
        () => {
          this.assertDocumentBinding('image-export')
          return this.source.lease()
        }, message => this.tasks.begin('长图导出').error(message), () => this.tasks.begin('正在渲染长图'),
        undefined, undefined, { undo: (editor as unknown as TyporaUndoApi).undo,
          onEdit: fn => this.app.features.markdownEditor.on('edit', fn) }))
      this.register(layout.bind((editor as unknown as { localSettingBridge?: Parameters<typeof layout.bind>[0] }).localSettingBridge))
      this.register(this.app.workspace.on('active-leaf:change', () => layout.reset()) as never)
      this.registerCommand({ id: 'inkchapter.export.layout', title: '墨章：题注与导出版式（PNG / PDF）',
        scope: 'editor', callback: () => layout.show() })
      const resolveExportNumbers = () => {
        const service = this.objectNumberingPersistence
        if (!service || this.source.binding().mismatch) return null
        const markdown = editor.getMarkdown()
        const file = readEditorBoundFilePath() ?? ''
        const style = typography.forExport()
        return { ...exportNumbers(markdown, service.materializeNumberedMarkdown(markdown),professionalExport(style) ? 'professional' : 'source'),
          imageData:localImageResolver(file, markdown, this.exportImageOptions(file, markdown)),
          typography:style, title:isTitle() }
      }
      this.register(bindNumberedHtml((editor as unknown as { export?: Parameters<typeof bindNumberedHtml>[0] }).export,
        resolveExportNumbers, message => this.tasks.error(message), () => this.tasks.begin('准备导出内容')))
      this.register(bindFormulaDocxExport((editor as unknown as { export?: Parameters<typeof bindFormulaDocxExport>[0] }).export, () => {
        this.assertDocumentBinding('formula-docx-export')
        return this.captionService?.formulaDocxExportPlans() ?? []
      }, () => {
        const lease = this.source.lease()
        return () => {
          const live = this.source.lease()
          return live.generation === lease.generation && live.key === lease.key && live.markdown === lease.markdown
            ? resolveExportNumbers() : null
        }
      }))
      this.register(bindFormulaImageExport((editor as unknown as { export?: Parameters<typeof bindFormulaImageExport>[0] }).export,
        (cid, tex) => {
          this.assertDocumentBinding('formula-image-export')
          return this.captionService?.formulaImageExportLabel(cid, tex) ?? null
        }))
      // Phase 6B: event-driven coordinator wires heading snapshot lifecycle to
      // Caption full-logical recompute (no polling, no click/focus dependency).
      this.numberingCoordinator = new DocumentNumberingCoordinator({
        getDocumentKey: () => this.numberingService?.getCurrentHeadingNumberingSnapshot()?.documentKey ?? null,
        getSnapshot: () => this.numberingService?.getCurrentHeadingNumberingSnapshot() ?? null,
        refresh: (reasons) => this.captionService?.refresh(reasons.join(',')) ?? undefined,
        onSnapshotCommit: (cb) => this.numberingService?.subscribeHeadingNumberingSnapshot((_s, reason) => { if (reason === 'COMMITTED') cb() }) ?? (() => {}),
        onSnapshotInvalidate: (cb) => this.numberingService?.subscribeHeadingNumberingSnapshot((_s, reason) => { if (reason.startsWith('INVALIDATED')) cb() }) ?? (() => {}),
      })
      this.register(() => this.numberingCoordinator?.dispose())
      this.captionContextMenu = new CaptionContextMenu(this.captionService,this.objectMenu)
      this.captionContextMenu.attach(() => document.getElementById('write') as HTMLElement | null)
      // Apply persisted caption settings to the runtime service (enabled/position/prefix).
      try {
        const captionCfg = this.settings.get('caption') as CaptionSettings | undefined
        if (captionCfg?.types) {
          this.captionService.applySettings(captionCfg)
        }
        const captionFormulaCfg = this.settings.get('captionFormula')
        if (captionFormulaCfg) {
          this.captionService.applyFormulaSettings(captionFormulaCfg)
        }
      } catch { /* fail-open */ }
      // R10 — suppress the caption projection while the source owns the captions.
      this.applyObjectCaptionRenderPolicy()
      this.register(this.objectNumberingPersistence?.subscribe(() => this.applyObjectCaptionRenderPolicy()) ?? (() => {}))
      // Document-level overrides (source/render mode) must be re-applied when the
      // active document changes, not only when the settings object changes.
      this.register(this.app.workspace.on('file:open' as never, (() => this.applyObjectCaptionRenderPolicy()) as never))
      console.log('[InkChapter] caption service started')
    } catch (e) {
      console.error('[InkChapter] 题注服务初始化失败，题注功能不可用', e)
    }

    // ── 内容块悬停工具栏：唯一剪贴板边界（Typora / Electron） ──────────
    // 代码文本走 CodeMirror 队列（只读），图片走 Electron nativeImage（与
    // Typora 原生 copyImage 同一通道），均带回读校验。
    const contentBlockClipboard = imageClipboard(() => this.app.workspace.activeFile ?? null)
    this.register(bindNumberedSelection(document, contentBlockClipboard.readCodeSource,
      () => (File as unknown as { _CopyContentFlag?: unknown })._CopyContentFlag))
    this.registerCommand({
      id: 'inkchapter.numbering.copy-numbered-markdown',
      title: '墨章：复制带编号 Markdown（选区或全文）',
      scope: 'editor',
      callback: async () => {
        const service = this.objectNumberingPersistence
        if (!service || this.source.binding().mismatch) return
        try {
          const text = numberedCopy(document,editor,
            () => service.materializeNumberedMarkdown(editor.getMarkdown()).objectPlan.nextMarkdown,'auto')
          if (!text) { this.tasks.warning('墨章：未能读取正文选区'); return }
          const copied = await contentBlockClipboard.copyText(text)
          if (!copied.ok) this.tasks.error('墨章：复制失败，请检查剪贴板')
        } catch { this.tasks.error('墨章：无法复制当前选区') }
      },
    })

    // ── Phase 7R.3.11: Document Utilities (diagnostics + lock + scroll) ──
    // Presentation/utility layer only. Mounts editor-shell overlays OUTSIDE
    // #write so their mutations never enter numbering pipelines.
    try {
      this.documentUtilities = createDocumentUtilities({
        getDocumentBinding: () => this.source.binding(),
        contentBlockToolbar: {
          actions: {
            readCodeSource: (fence) => contentBlockClipboard.readCodeSource(fence),
            copyText: (text) => contentBlockClipboard.copyText(text),
            copyImage: (img) => contentBlockClipboard.copyImage(img),
          },
          emitAudit: (event, payload) => emitRuntimeAudit(event, payload),
          getPreviewLines: () => this.readUiSettings().codeBlockPreviewLines,
          getAutoExpandOnEdit: () => this.readUiSettings().codeBlockAutoExpandOnEdit,
          // Typora can omit markdownEditor.edit for a CodeMirror edit/undo pair.
          onFenceSourceChange: () => { if (!this.source.disposed) { this.source.revision++; this.source.protection?.edited() } },
          getDocumentDir: () => {
            const filePath = this.app.workspace.activeFile
            return filePath ? path.dirname(filePath) : null
          },
          imageAssetActions: {
            managedCaptions: !!this.objectMenu,
            begin: img => ({...this.beginImageEdit(img),editCaption:() => {
              const edit = this.objectMenu?.(img).find(i => i.edit)
              if (!edit) return false
              edit.action(); return true
            }}),
            captionImage: el => {
              const target = this.captionService?.resolveCaptionOwner(el)
              if (target?.type !== 'figure') return null
              const root = target.canonicalElement
              return root instanceof HTMLImageElement ? root : root.querySelector('img')
            },
            downloadTargets: () => this.imageDownloadTargets(),
            download: (input) => this.downloadImageFromToolbar(input),
          },
        },
        // V5.1 — 文档管理中心图片区：状态方块点击后展示当前文档策略与批量入口。
        documentHub: {
          writeControls: {
            state: () => this.source.writeControl,
            toggle: () => this.source.writeControl.toggle(),
            shortcut: () => Object.values(this.app.commands.commandMap).find(command => command.id.endsWith(':inkchapter.document.toggle-write'))?.hotkey ?? '',
            subscribe: listener => this.source.writeControl.subscribe(listener),
          },
          releaseImages: () => { this.imagePanelTask?.abort(); this.releaseImageList() },
          getImageSummary: () => {
            try { return this.buildDocumentHubImageSummary(contentBlockClipboard) } catch { return null }
          },
          uploadAll: () => { void this.getDocumentImageBatchService().run('upload') },
          downloadAll: () => { void this.getDocumentImageBatchService().run('download') },
          checkDualLink: () => { void this.getDocumentImageBatchService().run('dual-link') },
          openImageSettings: () => this.openImageSettingsEntry(),
          getHint: () => this.documentHubHint(),
          mountObjects: this.mountDocumentObjects,
          openSettings: () => this.openWorkbenchSettings(),
          recovery: () => this.source.recoveryView!.hub(),
        },
        // F0 — the ONLY production diagnostic-fix write bridge.
        // `File.reloadContent(markdown, {})` runs Typora's `reload` undo command
        // (undo.register) — ONE Undo restores the previous document — and we
        // read the buffer back so the UI never claims an unverified write.
        diagnosticFix: {
          applyMarkdown: (next: string, expectedBefore: string, fenceLanguages?: readonly SourcePatch[]) => {
            try {
              // The SAME authority the planner used (the exact document text). The
              // structural serializer must never be the write base: it rebuilds a
              // rendered fenced code block from DOM text, so its fence body carries
              // the line-number gutter and the language/line-count chrome
              // (`" 1<code>TXT纯文本1 行"` — see runtime/gui-acceptance/snap-J.json).
              const readSource = (): string | null => {
                try { return editor.getMarkdown() } catch { return null }
              }
              const before = readSource()
              // The plan was built from `expectedBefore`; a different live
              // buffer means the diagnostic plan is stale — never write blind.
              if (before !== expectedBefore) {
                return { ok: false, reason: 'STALE_SOURCE' }
              }
              if (typeof next !== 'string' || next === before) {
                return { ok: false, reason: 'NO_CHANGE' }
              }
              const lease = this.source.lease()
              this.source.commit(next, 'diagnostic', { ...lease, markdown: expectedBefore }, fenceLanguages)
              const settled = { ...lease, markdown: next, revision: this.source.revision }
              // READBACK — the STRUCTURAL serializer is block-level and cannot
              // represent the document's terminal newline (a real 1.6.7 document
              // ending in `\n` serializes without it), so it can never verify an
              // EOF blank-line repair. The incremental mirror IS the document text
              // Typora reloaded, so it is the exact readback authority here.
              let after: string | null = null
              try { after = editor.getMarkdown() } catch { after = null }
              if (after !== next) {
                console.error('[InkChapter] diagnostic fix readback mismatch', {
                  expectedLength: next.length,
                  actualLength: after?.length ?? null,
                  beforeLength: before?.length ?? null,
                })
                return { ok: false, reason: 'READBACK_MISMATCH' }
              }
              // R04 — the diagnostics repair bridge writes the SAME heading
              // source revision. Invalidate the cached projection plan so the
              // repaired `6.1` is ADOPT_SOURCE instead of keeping the old
              // `6.1` decoration (`6.1 6.1 表格 C`).
              // R39 — re-diagnose against the settled source so the fixed row
              // cannot survive on the stale snapshot.
              this.numberingService?.reconcileAfterSourceWrite()
              // The verified transaction may have removed/adopted a heading
              // number: the ownership ledger must follow the LIVE source so a
              // cleared prefix can never be re-reported as an ownership anomaly.
              try { this.numberingPersistence?.reconcileOwnership() } catch { /* disposed */ }
              this.documentUtilities?.requestDiagnosticsRefresh?.('DIAGNOSTIC_SOURCE_REPAIRED')
              this.cancelDiagnosticRefresh()
              this.diagnosticRefreshTimer = setTimeout(() => {
                this.diagnosticRefreshTimer = undefined
                if (!this.source.isCurrent(settled)) return
                try { this.numberingService?.reconcileAfterSourceWrite() } catch { /* disposed */ }
                try { this.documentUtilities?.requestDiagnosticsRefresh?.('DIAGNOSTIC_SOURCE_SETTLED') } catch { /* disposed */ }
              }, 350)
              return { ok: true }
            } catch (error) {
              console.error('[InkChapter] diagnostic fix write failed', error)
              return { ok: false, reason: error instanceof Error ? error.message : 'WRITE_THREW' }
            }
          },
          // Snapshot revisions can lag behind an edit/undo or a same-path reopen.
          getSourceVersion: () => this.source.disposed ? null : this.source.generation + ':' + this.source.revision,
          readMarkdownExact: () => {
            try { return editor.getMarkdown() } catch { return null }
          },
          // Ledger-only repair for HEADING_NUMBER_OWNERSHIP_CONFLICT: reconcile
          // the stored ownership records with the LIVE source. Never writes the
          // Markdown by itself (the numbering service owns that decision).
          repairHeadingOwnership: () => {
            try {
              if (this.isSourceWriteBlocked()) return false
              this.assertDocumentBinding('repairHeadingOwnership')
              const service = this.numberingPersistence
              if (!service) return false
              return service.repairHeadingOwnership()
            } catch (error) {
              console.error('[InkChapter] heading ownership repair failed', error)
              return false
            }
          },
          // R06-03 — TEST-VAULT acceptance only. These call Typora's OWN undo
          // command stack (the same functions the Edit menu / Ctrl+Z / Ctrl+Y
          // drive), so the acceptance proves the real editor semantics instead of
          // a simulated one. They are never used by the fix chain itself.
          undo: () => invokeEditorUndo(editor as unknown as TyporaUndoApi),
          redo: () => invokeEditorRedo(editor as unknown as TyporaUndoApi),
          readUndoStackLength: () => readEditorUndoStackLength(editor as unknown as TyporaUndoApi),
          planCaptionName: (request,markdown) => {
            if (this.isSourceWriteBlocked() || this.source.composing) return
            this.assertDocumentBinding('planCaptionName')
            const service = this.objectNumberingPersistence, view = service?.getObjectRegistry()
            if (!service || !view) return
            const element = request.element ?? this.resolveCaptionElementByCanonicalOrdinal(request.kind,request.targetIdentity)
            if (!element?.isConnected) return
            const item = objectContextTarget(view,element)
            if (!item || item.name || item.numbering.kind !== request.kind ||
                request.targetIdentity !== 'block:' + request.kind + ':' + item.numbering.ordinal ||
                this.captionService?.getSemanticNameForElement(element)) return
            return planObjectChange(view,markdown,service.getDiagnosticsFacts(),[item],{
              action:'edit',name:request.name,mode:item.mode,number:item.effectiveNumber,
            }).patches
          },
        },
        getActiveFilePath: () => this.app.workspace.activeFile ?? null,
        getDocumentKey: () => this.activeDocumentKeyForDiagnostics(),
        // V3 — ACTIVE workspace leaf facts (highest authority) + real
        // lifecycle triggers: workspace `active-leaf:change` and workspace-tabs
        // `tab:toggle`. After a TRUE close of the last tab, the leaf state turns
        // empty and HARD-VETOES the still-stale activeFile/documentKey above.
        getActiveLeafState: () => readWorkspaceActiveLeafState(this.app.workspace as unknown as ActiveLeafWorkspaceShape),
        onActiveLeafChanged: (cb) => {
          const dispose = this.app.workspace.on('active-leaf:change' as never, (() => cb()) as never)
          this.register(dispose)
          return dispose
        },
        onTabToggle: (cb) => {
          const dispose = subscribeActiveTabsTabToggle(
            this.app.workspace as unknown as ActiveLeafWorkspaceLifecycleShape,
            () => cb(),
          )
          this.register(dispose)
          return dispose
        },
        getMarkdown: () => {
          try { return editor.getMarkdown() } catch { return null }
        },
        // R10 Closure §2.2 — the diagnostics transaction's ONE structural
        // snapshot source. Without this forwarding the authority fell back to
        // the incremental mirror while still reporting “verified”.
        getStructuralMarkdown: readStructuralMarkdown,
        isComposing: () => this.source.composing,
        onImageOccurrences: occurrences => this.prewarmImageEvidenceForActiveDocument(occurrences),
        getHeadingChecks: () => ({...resolveHeadingChecks(this.settings.get('ui'), this.activeDocumentKeyForDiagnostics()), ...this.properties.current().checks}),
        getDiagnosticProfile: () => this.readDiagnosticProfile(),
        getImageEvidenceForDestination: (destination) => this.getImageEvidenceForDestination(destination),
        vaultRoot: vaultRoot ?? null,
        getCanonicalHeadingFrame: () => this.numberingService?.getCanonicalHeadingFrame() ?? null,
        // Phase 7R.3.11.8B.7.5 — unified semantic-name authority: figure →
        // Markdown alt; table/code → caption registry title (name-only). The
        // rendered "type + number" prefix never counts as a name.
        figureNameReader: () => this.captionService?.figureNameReader(),
        getCaptionTitleForElement: (el) => this.captionService?.getSemanticNameForElement(el) ?? null,
        // VNext §24 — the object auto-numbering activation authority for the
        // manual-number rules (figure/table/code/formula). Reports `enabled`
        // only; all numbering semantics stay inside the caption service.
        getObjectNumberingEnabled: () => this.captionService?.getObjectNumberingEnabledState()
          ?? { figure: false, table: false, code: false, formula: false },
        // Heading Auto-Number Conflict V1 §2/§4 — the ONE per-heading heading
        // auto-numbering EFFECTIVENESS authority (reuses the numbering service's
        // effective settings + the numbering engine; never a second rule).
        getHeadingAutoNumberingEffectiveFacts: () => this.numberingService?.getHeadingAutoNumberingEffectiveFacts()
          ?? { enabled: false, h1NumberingEnabled: false, styleKey: '', isEffectiveForElement: () => false },
        // R09 — the R08 persistence snapshot drives the SIX unified numbering
        // rules inside the CENTRAL diagnostics producer (single rule authority).
        getHeadingNumberPersistenceFacts: () => this.numberingPersistence?.getDiagnosticsFacts() ?? null,
        // R10 — figure/table/code/formula caption persistence facts for the SAME
        // central diagnostics snapshot (never a second issue list).
        getObjectNumberPersistenceFacts: () => this.objectNumberingPersistence?.getDiagnosticsFacts() ?? null,
        // Heading Auto-Number Conflict V1.2 §21/§22 — the ONE post-commit report
        // sink: the diagnostics authority calls it at the END of a committed
        // recompute (never right after a setter), and main.ts owns the file IO.
        onHeadingConflictReportCapture: (capture) => {
          const root = storageRoot ?? null
          if (!root) return
          writeHeadingConflictBridgeReport(root, {
            command: this.headingConflictBridgeLastCommand?.command ?? 'REPORT_ONLY',
            arg: this.headingConflictBridgeLastCommand?.arg ?? null,
            appliedAt: new Date().toISOString(),
            result: this.headingConflictBridgeLastCommand?.result ?? 'POST_COMMIT_CAPTURE',
            runtimeSessionId: capture.runtimeSessionId,
            reportSequence: capture.reportSequence,
            settingsRevision: capture.settingsRevision,
            sourceRevision: capture.sourceRevision,
            diagnosticsRevision: capture.diagnosticsRevision,
            baselineEstablished: capture.baselineEstablished,
            capturePhase: capture.capturePhase,
            dualPass: capture.dualPass,
            gateReport: capture.gateReport,
            coverageReport: capture.coverageReport,
          })
          this.headingConflictBridgeLastCommand = null
        },
        // Heading Auto-Number Conflict V1.2 §21/§22 — the ONE dev/test bridge
        // consumption point, driven by the diagnostics recompute (the toolbar
        // 「重新检查文档」 button), never by an OS-level focus/selection event.
        consumeHeadingConflictTestBridge: () => {
          const root = storageRoot ?? null
          if (!root) return
          const cmd = readHeadingConflictBridgeFile(root, this.headingConflictBridgeLastNonce)
          if (!cmd) return
          // Stamp the nonce BEFORE applying so a nested recompute driven by the
          // setter can never re-apply the same command.
          this.headingConflictBridgeLastNonce = cmd.nonce
          const result = this.numberingService?.applyHeadingConflictBridgeCommand(cmd.command, cmd.arg) ?? 'NO_SERVICE'
          this.headingConflictBridgeLastCommand = { command: cmd.command, arg: cmd.arg, result }
          consumeHeadingConflictBridgeFile(root, cmd)
          // §21/§22 — arm the POST-COMMIT capture; flush happens at the END of
          // this same committed recompute.
          this.documentUtilities?.host.requestHeadingAutoNumberConflictReport()
        },
        // Phase 7R.3.11.8B.7.6 — rendered caption host for compound locate.
        getObjectCaptionHost: (el) => this.captionService?.getObjectCaptionHost(el) ?? null,
        // Phase G §8 — DOM-side Caption Integrity producer (same diagnostics
        // pipeline). Ownership comes ONLY from the caption service's canonical
        // owner map; no adjacency guessing.
        getCaptionIntegrityDiagnostics: (documentKey, sourceRevision) =>
          this.captionService?.computeCaptionIntegrityDiagnostics(documentKey, sourceRevision) ?? [],
        // Numbering Integrity V2 §9/§21 — the ONE canonical effective-number fact
        // provider (owned by the caption service / formula planner). The
        // diagnostics layer joins it to its OWN canonical source identity.
        getObjectEffectiveNumberElementFacts: () =>
          this.captionService?.getObjectEffectiveNumberElementFacts() ?? null,
        // V5.14-R2 §P8 — mirror heading diagnostics onto the LEFT outline
        // (painted only on a COMMITTED outline mapping).
        publishOutlineHeadingDiagnostics: (targets) => {
          this.numberingService?.setHeadingDiagnosticTargets(targets)
        },
        getCodeLanguage: (el) => codeLanguageOf(el),
        getFormulaVisibleTagTokens: (host) => extractFormulaVisibleTagTokens(host),
        onDocumentSwitch: (cb) => {
          const dispose = this.app.workspace.on('file:open' as never, (() => cb()) as never)
          this.register(dispose)
          return dispose
        },
        // Phase 7R.3.11.8B.7.7 — Markdown SOURCE change authority (editor 'edit'
        // fires on every real source edit incl. EOF blank-line toggles that may
        // produce no ordinary DOM block change).
        onSourceEdit: (cb) => {
          const dispose = this.app.features.markdownEditor.on('edit', (() => cb()) as never)
          this.register(dispose)
          return dispose
        },
        onCanonicalFrameCommit: (cb) => {
          if (!this.numberingService) return () => undefined
          // PA-16 — forward the committed frame so diagnostics can tell a real
          // heading change from a presentation-only commit (caret/focus/re-bind).
          return this.numberingService.subscribeCanonicalHeadingFrame(
            (frame) => cb(frame == null
              ? undefined
              : {
                  documentKey: frame.documentKey,
                  semanticRevision: frame.semanticRevision,
                  semanticFingerprint: frame.semanticFingerprint,
                }),
            { emitCurrent: true },
          )
        },
        onSettingsChanged: (cb) => {
          if (!this.numberingService) return () => undefined
          return this.numberingService.onSettingsChanged(() => cb())
        },
        // Empty Workspace UX V1 — injected platform for EMPTY-state dblclick
        // .md creation. Directory identity comes ONLY from the file-tree root /
        // selection (never hard-coded / cwd); creation is exclusive ('wx'); the
        // created file opens through the framework App.openFile (real API).
        emptyWorkspace: {
          contentEditableBoundaryAllowed: true,
          isEnabled: () => this.readUiSettings().emptyWorkspaceCreate,
          resolveEmptySurface: () => readActiveEmptyWorkspaceSurface(
            this.app.workspace as unknown as { activeLeaf?: { viewType?: string; view?: { containerEl?: unknown } } | null },
          ),
          platform: {
            getFileTreeRoot: () => {
              try {
                const mf = typeof File.getMountFolder === 'function' ? File.getMountFolder() : ''
                if (mf) return mf
                return vaultRoot ?? null
              } catch {
                return vaultRoot ?? null
              }
            },
            statKind: (absolutePath) => {
              try {
                const s = fs.statSync(absolutePath)
                return s.isDirectory() ? 'directory' : s.isFile() ? 'file' : null
              } catch {
                return null
              }
            },
            markdownExists: (absolutePath) => {
              try { return fs.existsSync(absolutePath) } catch { return false }
            },
            createExclusiveMarkdown: (directory, fileName) => {
              const result = createExclusiveMarkdown(directory,fileName)
              return result.ok ? result : { ok:false,path:null,code:result.code === 'EXISTS' ? 'EXISTS' : 'ERROR' }
            },
            openCreatedFile: async (absolutePath) => {
              const appOpen = (this.app as unknown as { openFile?: (fp: string) => Promise<unknown> }).openFile
              if (typeof appOpen !== 'function') {
                throw new Error('NO_NATIVE_OPEN_FILE_API')
              }
              await appOpen(absolutePath)
            },
            revealInFileTree: (absolutePath) => {
              try {
                const lib = (editor as { library?: unknown }).library as {
                  revealInFileTree?: (p: string, ...rest: unknown[]) => unknown
                  revealInFileList?: (p: string, ...rest: unknown[]) => unknown
                  revealInSidebar?: (p: string, ...rest: unknown[]) => unknown
                } | undefined
                const fn = lib?.revealInFileTree ?? lib?.revealInFileList ?? lib?.revealInSidebar
                if (typeof fn !== 'function') return false
                fn.call(lib, absolutePath)
                return true
              } catch {
                return false
              }
            },
            notice: (message) => {
              try { this.tasks.info(message) } catch { /* fail-open */ }
            },
          },
        },
      })
      this.documentUtilities.mount()
      for (const key of ['ui', 'caption'] as const) {
        this.register(this.settings.onChange(key, () => this.documentUtilities?.requestDiagnosticsRefresh?.('CHECK_SETTINGS_CHANGED')))
      }
      // ── R06-03 — TEST-VAULT runtime acceptance driver ──────────────────
      // OFF unless INKCHAPTER_BLANK_ACCEPTANCE=1, the active document is the
      // dedicated `test/vault/runtime/acceptance` fixture, and a run token is
      // present. It calls the SAME fix entries the 检测 panel uses, then proves
      // the buffer / re-diagnosis / Typora Undo+Redo. No production exposure.
      if (process.env.NODE_ENV !== 'production' && testVault) this.register(testVault.installBlankLineAcceptanceRunner({
        vaultRoot: vaultRoot ?? null,
        getActiveFilePath: () => this.app.workspace.activeFile ?? null,
        runAcceptance: (options) => this.documentUtilities?.runBlankLineAcceptance?.(options)
          ?? Promise.resolve(null),
        subscribeFileOpen: (callback) => this.app.workspace.on('file:open' as never, (() => callback()) as never),
        log: (message) => console.info(`[InkChapter] ${message}`),
      }))
      // ── R08 — TEST-VAULT numbering runtime acceptance driver ────────────
      // OFF unless INKCHAPTER_NUMBERING_ACCEPTANCE=1 (or a request token exists
      // in the acceptance folder), the dedicated fixture is active, and the
      // token is new. It drives the REAL persistence entries, then proves the
      // source, the body decoration and Typora Undo/Redo.
      if (process.env.NODE_ENV !== 'production' && testVault && this.numberingPersistence) {
        const persistence = this.numberingPersistence
        const numberingAcceptanceDeps: NumberingAcceptanceDeps = {
          vaultRoot: vaultRoot ?? null,
          // R157/R176/R181 — resolve lazily: onload can run before the vault service.
          // A lone-file window has no vault context, so fall back to the nearest
          // `.typora` ancestor for the read-only acceptance channel only.
          getVaultRoot: () => this.vaultRootPath ?? storageRoot
            ?? findDotTyporaAncestor(resolveActiveDocumentPath(this.app.workspace.activeFile)),
          readWindowFacts: () => ({
            rendererId: inkchapterRendererId,
            editorInstanceId: this.editorIdentity(),
            focused: document.visibilityState === 'visible' && document.hasFocus(),
            boundPath: this.source.binding().editorPath,
            title: document.title,
            href: location.href,
            initializationCount: inkchapterRendererInitializationCount,
            activeFilePath: resolveActiveDocumentPath(this.app.workspace.activeFile),
          }),
          getActiveFilePath: () => resolveActiveDocumentPath(this.app.workspace.activeFile),
          getMarkdown: () => {
            try { return editor.getMarkdown() } catch { return '' }
          },
          replaceContent: (markdown: string) => {
            this.source.commit(markdown, 'acceptance')
          },
          blurEditorFocus: () => {
            try {
              window.getSelection()?.removeAllRanges()
              const active = document.activeElement
              if (active instanceof HTMLElement) active.blur()
            } catch { /* fail-open */ }
          },
          // R181 — restored tabs can leave the visible editor on another file
          // while `activeFile` already points at the acceptance fixture.
          pluginLoadSource: this.manifest.postion ?? 'unknown',
          ensureTargetContent: async () => {
            const target = resolveActiveDocumentPath(this.app.workspace.activeFile)
            if (!target) return
            const read = (): string => { try { return editor.getMarkdown() } catch { return '' } }
            if (read().includes('R08 / R09 编号运行时验收')) return
            try {
              // `editor.library.openFile` switches THIS renderer's visible tab,
              // unlike the app-wide `activeFile` which can belong to another window.
              (editor as unknown as { library?: { openFile?: (p: string, cb?: () => void) => void } })
                .library?.openFile?.(target)
            } catch { /* host refusal */ }
            await new Promise(resolve => setTimeout(resolve, 2000))
          },
          persistence,
          readDomFacts: () => {
            const root = document.getElementById('write')
            const headings = root
              ? Array.from(root.querySelectorAll<HTMLHeadingElement>('h1, h2, h3, h4, h5, h6'))
              : []
            // R09 — independent OUTLINE evidence (never a second calculation).
            const outlineRoot = (() => {
              for (const selector of [
                '#outline-content',
                '.outline-content',
                '.outline-panel',
                '.sidebar-outline',
                '.ty-outline',
                '[data-outline]',
              ]) {
                const found = document.querySelector(selector) as HTMLElement | null
                if (found) return found
              }
              return null
            })()
            const outlineItems = outlineRoot
              ? Array.from(new Set([
                  ...outlineRoot.querySelectorAll<HTMLElement>('.outline-item-wrapper'),
                  ...outlineRoot.querySelectorAll<HTMLElement>('.outline-item'),
                ]))
              : []
            const outlineNumberEls = outlineItems.map(item =>
              item.hasAttribute('data-inkchapter-number')
                ? item
                : item.querySelector<HTMLElement>('[data-inkchapter-number]'))
            // R96 — the rendered TOC (Typora's `[TOC]` block), read as display
            // evidence only; the numbers come from the SAME heading labels.
            const tocRoot = (() => {
              for (const selector of ['.md-toc', '[mdtype="toc"]', '.table-of-contents']) {
                const found = document.querySelector(selector) as HTMLElement | null
                if (found) return found
              }
              return null
            })()
            const tocLinks = tocRoot
              ? Array.from(tocRoot.querySelectorAll<HTMLAnchorElement>('a.md-toc-inner, a'))
              : []
            return {
              headingCount: headings.length,
              projectedNumberCount: headings.filter(el => el.hasAttribute('data-inkchapter-heading-number')).length,
              headingTexts: headings.map(el => el.textContent ?? ''),
              projectedLabels: headings.map(el => el.getAttribute('data-inkchapter-heading-number')),
              headingDataLines: headings.map(el => {
                const raw = el.getAttribute('data-line')
                if (raw == null || raw === '') return null
                const parsed = Number.parseInt(raw, 10)
                return Number.isInteger(parsed) ? parsed : null
              }),
              maskCount: root
                ? root.querySelectorAll('.inkchapter-heading-source-mask').length
                : 0,
              outlineRootFound: outlineRoot != null,
              outlineItemCount: outlineItems.length,
              outlineTexts: outlineItems.map(item => item.textContent ?? ''),
              outlineProjectedLabels: outlineNumberEls.map(el => el?.getAttribute('data-inkchapter-number') ?? null),
              tocRootFound: tocRoot != null,
              tocTexts: tocLinks.map(link => link.textContent ?? ''),
              tocHrefs: tocLinks.map(link => link.getAttribute('href') ?? ''),
              tocNumberSpans: tocRoot?.querySelectorAll('.inkchapter-toc-number').length ?? 0,
              tocAnchorCount: tocLinks.length,
              tocHtmlHead: (tocRoot?.outerHTML ?? '').slice(0, 1200),
              // R127/R129 — what is actually PAINTED per heading (independent of
              // any internal plan): classes, gap attr, computed ::before content.
              headingClasses: headings.map(el => el.className),
              headingGapAttrs: headings.map(el => el.getAttribute('data-inkchapter-heading-gap')),
              headingPseudoBefore: headings.map(el => {
                try { return window.getComputedStyle(el, '::before').content } catch { return 'unavailable' }
              }),
              headingInnerHtml: headings.map(el => (el.innerHTML ?? '').slice(0, 400)),
              headingOuterHtml: headings.map(el => (el.outerHTML ?? '').slice(0, 800)),
            }
          },
          readDiagnostics: () => {
            const snapshot = this.documentUtilities?.getSnapshot()
            if (!snapshot) return null
            const linesByCode: Record<string, number[]> = {}
            const titlesByCode: Record<string, string> = {}
            const idsByCode: Record<string, string[]> = {}
            const fixesByCode: Record<string, Array<{
              diagnosticId: string
              capability: string
              label: string
              line: number
              numberingAfter: string
            }>> = {}
            const detectedByLine: Record<number, string> = {}
            const mismatchReasonsByLine: Record<number, string[]> = {}
            const nodesByCode: Record<string, Array<{
              line: number
              stableIdentity: string | null
              targetText: string | null
              targetDataLine: number | null
            }>> = {}
            for (const diagnostic of snapshot.diagnostics) {
              titlesByCode[diagnostic.code] = diagnostic.message
              const metaLine = typeof diagnostic.metadata?.['numberingLine'] === 'number'
                ? diagnostic.metadata['numberingLine'] as number
                : null
              const locationLine = diagnostic.location?.kind === 'source-range'
                ? diagnostic.location.startLine + 1
                : null
              const line = metaLine ?? locationLine
              ;(idsByCode[diagnostic.code] ??= []).push(diagnostic.id)
              const capability = describeFixCapability(diagnostic.code)
              if (capability.capability !== 'UNAVAILABLE' && line != null) {
                ;(fixesByCode[diagnostic.code] ??= []).push({
                  diagnosticId: diagnostic.id,
                  capability: capability.capability,
                  label: capability.label,
                  line,
                  numberingAfter: typeof diagnostic.metadata?.['numberingAfter'] === 'string'
                    ? diagnostic.metadata['numberingAfter'] as string
                    : '',
                })
              }
              if (line == null) continue
              if (typeof diagnostic.metadata?.['detectedNumber'] === 'string') {
                detectedByLine[line] = diagnostic.metadata['detectedNumber'] as string
              }
              if (Array.isArray(diagnostic.metadata?.['mismatchReasons'])) {
                mismatchReasonsByLine[line] = (diagnostic.metadata['mismatchReasons'] as unknown[])
                  .filter((r): r is string => typeof r === 'string')
              }
              ;(linesByCode[diagnostic.code] ??= []).push(line)
              const targetElement = diagnostic.locator?.targetElement ?? null
              const targetRawLine = targetElement?.getAttribute?.('data-line') ?? null
              const targetDataLine = targetRawLine != null && targetRawLine !== ''
                ? Number.parseInt(targetRawLine, 10)
                : null
              ;(nodesByCode[diagnostic.code] ??= []).push({
                line,
                stableIdentity: diagnostic.location?.kind === 'canonical-node'
                  ? diagnostic.location.stableIdentity
                  : null,
                targetText: targetElement?.textContent ?? null,
                targetDataLine: targetDataLine != null && Number.isInteger(targetDataLine)
                  ? targetDataLine
                  : null,
              })
            }
            return {
              codes: [...new Set(snapshot.diagnostics.map(d => d.code))],
              linesByCode,
              nodesByCode,
              titlesByCode,
              idsByCode,
              fixesByCode,
              detectedByLine,
              mismatchReasonsByLine,
              revision: snapshot.revision,
              structuralVerified: snapshot.structuralVerified ?? null,
              diagnosticCount: snapshot.diagnostics.length,
            }
          },
          prepareOutline: () => {
            try {
              // R96 — always activate the outline tab: a HIDDEN outline DOM
              // existing is not proof that the controller can paint there.
              const selectors = [
                '#info-panel-tab-outline',
                '[data-action="switch-outline"]',
                '[data-type="outline"]',
                '#outline-tab',
                '.sidebar-tabs .tab[data-type="outline"]',
              ]
              for (const selector of selectors) {
                const tab = document.querySelector(selector) as HTMLElement | null
                if (!tab) continue
                const opts = { bubbles: true, cancelable: true, view: window }
                tab.dispatchEvent(new MouseEvent('mousedown', opts))
                tab.dispatchEvent(new MouseEvent('mouseup', opts))
                tab.dispatchEvent(new MouseEvent('click', opts))
              }
            } catch { /* test-only best effort */ }
          },
          undo: () => invokeEditorUndo(editor as unknown as TyporaUndoApi),
          redo: () => invokeEditorRedo(editor as unknown as TyporaUndoApi),
          undoStackLength: () => readEditorUndoStackLength(editor as unknown as TyporaUndoApi),
          // R41 — real persistence evidence: Typora's OWN save + a DISK read.
          saveDocument: async () => {
            try {
              const save = (File as unknown as { saveUseNode?: (a?: boolean, b?: boolean) => Promise<unknown> }).saveUseNode
              if (typeof save !== 'function') return false
              await save.call(File)
              return true
            } catch { return false }
          },
          readDiskMarkdown: () => {
            try {
              const active = this.app.workspace.activeFile
              const filePath = active ?? File.bundle?.filePath ?? File.filePath
              if (!filePath || !fs.existsSync(filePath)) return null
              return fs.readFileSync(filePath, 'utf8')
            } catch { return null }
          },
          // R92 — a REAL panel-button click (DOM button + production handler).
          clickPanelFixDiagnostic: (diagnosticId) =>
            this.documentUtilities?.host.clickPanelDiagnosticFixForAcceptance(diagnosticId)
            ?? { found: false, visible: false, clicked: false },
          // R109/R112 — sample the REAL status square, never the internal mapper.
          readStatusFacts: () => {
            try {
              const status = document.querySelector<HTMLElement>('button.inkchapter-doc-status')
              if (!status) return null
              const square = status.querySelector<HTMLElement>('.inkchapter-doc-status__square')
              const toCount = (value: string | undefined): number | null => {
                if (value == null || value === '') return null
                const parsed = Number.parseInt(value, 10)
                return Number.isFinite(parsed) ? parsed : null
              }
              return {
                code: status.dataset['status'] ?? null,
                text: status.getAttribute('aria-label') ?? (status.textContent ?? ''),
                backgroundColor: square ? getComputedStyle(square).backgroundColor : '',
                errorCount: toCount(status.dataset['errorCount']),
                warningCount: toCount(status.dataset['warningCount']),
                hintCount: toCount(status.dataset['hintCount']),
              }
            } catch {
              return null
            }
          },
          // R115 — a whole-document reload through the acceptance bridge must
          // run the SAME authoritative reconcile (presence + recompute +
          // admission) the real document lifecycle uses.
          recheck: () => {
            try { this.documentUtilities?.host.reconcileActiveDocument('ACCEPTANCE_RELOAD') } catch { /* fail-open */ }
          },
          readPresence: () => this.documentUtilities?.host.getAcceptancePresenceFacts()
            ?? { state: 'NO_HOST', hasActiveDocument: false, documentKey: null, activeFilePath: null },
          // R130/R137 — read-only settings provenance: raw persisted object,
          // resolved effective values, document override and heading enable bit.
          readSettingsLayers: () => {
            const config = persistence.getConfig()
            const resolved = persistence.getSettings()
            const documentKey = persistence.getDocumentKey()
            const facts = persistence.getDiagnosticsFacts()
            return {
              // R130 — the plugin-scoped persisted config is the authority here;
              // the global `app.settings` view returned null for this key.
              raw: persistence.getConfig(),
              resolved: {
                storageMode: resolved.storageMode,
                existingNumberPolicy: resolved.existingNumberPolicy,
                adaptiveNumberingStyle: resolved.adaptiveNumberingStyle,
                dedupeProjectedNumbers: resolved.dedupeProjectedNumbers,
                syncTiming: resolved.syncTiming,
              },
              documentOverride: documentKey ? (config.documentOverrides[documentKey] ?? null) : null,
              hadDocumentOverride: documentKey ? config.documentOverrides[documentKey] != null : false,
              headingSettingsEnabled: facts.enabled,
              documentKey,
              settingsRevision: null,
            }
          },
          subscribeFileOpen: (callback) => this.app.workspace.on('file:open' as never, (() => callback()) as never),
          log: (message) => console.info(`[InkChapter] ${message}`),
        }
        this.register(testVault.installNumberingAcceptanceRunner(numberingAcceptanceDeps))
        // R125/R126 — the continuous release gate shares the SAME deps/business
        // entries; it never creates a second numbering or fix implementation.
        this.register(testVault.installReleaseRegressionRunner(numberingAcceptanceDeps))
        // R137 — REAL user-runtime gate: read-only, no settings/content changes.
        this.register(testVault.installUserRuntimeRunner(numberingAcceptanceDeps))
        // R221–R236 — Chinese format generation/recognition + native outline
        // folding acceptance. Shares the SAME DOM/diagnostic/status authority.
        this.register(testVault.installFormatFoldAcceptanceRunner({
          vaultRoot: vaultRoot ?? null,
          getVaultRoot: () => this.vaultRootPath ?? storageRoot
            ?? findDotTyporaAncestor(resolveActiveDocumentPath(this.app.workspace.activeFile)),
          getActiveFilePath: () => resolveActiveDocumentPath(this.app.workspace.activeFile),
          getMarkdown: () => {
            try { return editor.getMarkdown() } catch { return '' }
          },
          replaceContent: (markdown: string) => {
            this.source.commit(markdown, 'acceptance')
          },
          recheck: numberingAcceptanceDeps.recheck,
          readDomFacts: numberingAcceptanceDeps.readDomFacts,
          readDiagnostics: numberingAcceptanceDeps.readDiagnostics,
          readStatusFacts: numberingAcceptanceDeps.readStatusFacts,
          applyDocumentPreset: (presetId: string, key: string) => {
            const service = this.numberingService
            if (service != null && key !== '') service.applyPresetToScope(presetId, 'document', key)
          },
          restoreDocumentInherit: (key: string) => {
            const service = this.numberingService
            if (service != null && key !== '') service.restoreInheritGlobal(key)
          },
          setDocumentNumberingEnabled: (enabled: boolean, key: string) => {
            this.numberingService?.setDocumentNumberingEnabledForAcceptance(enabled, key)
          },
          documentKey: () => this.numberingService?.getDocumentKey() ?? null,
          prepareOutline: numberingAcceptanceDeps.prepareOutline,
          readOutlineFoldFacts: readNativeOutlineFoldFacts,
          toggleOutlineExpander: clickNativeOutlineExpander,
          subscribeFileOpen: (callback) => this.app.workspace.on('file:open' as never, (() => callback()) as never),
          log: (message) => console.info(`[InkChapter] ${message}`),
        }))
      }
      // ── R10 — TEST-VAULT object-number runtime acceptance driver ────────
      // OFF unless INKCHAPTER_OBJECT_NUMBER_ACCEPTANCE=1 (or a request token
      // exists), the dedicated fixture is active, and the token is new.
      if (process.env.NODE_ENV !== 'production' && testVault && this.objectNumberingPersistence) {
        const objectPersistence = this.objectNumberingPersistence
        this.register(testVault.installObjectNumberAcceptanceRunner({
          vaultRoot: vaultRoot ?? null,
          getActiveFilePath: () => resolveActiveDocumentPath(this.app.workspace.activeFile),
          getMarkdown: () => {
            try { return editor.getMarkdown() } catch { return '' }
          },
          replaceContent: (markdown: string) => {
            this.source.commit(markdown, 'acceptance')
          },
          service: objectPersistence,
          readDomFacts: () => {
            const root = document.getElementById('write') as HTMLElement | null
            if (!root) {
              return { text: '', figureCount: 0, tableCount: 0, codeBlockCount: 0, mathBlockCount: 0 }
            }
            const mathCandidates = Array.from(root.querySelectorAll<HTMLElement>(
              '.md-math-block, .mathjax-block, .md-math, .math-block, mjx-container',
            ))
            const mathBlocks = new Set(mathCandidates.map(el =>
              el.closest<HTMLElement>('.md-math-block, .mathjax-block, .math-block') ?? el))
            return {
              text: root.textContent ?? '',
              figureCount: root.querySelectorAll('img').length,
              tableCount: root.querySelectorAll('table').length,
              codeBlockCount: root.querySelectorAll('.md-fences').length,
              mathBlockCount: mathBlocks.size,
            }
          },
          exportNumberedMarkdown: () => {
            const result = objectPersistence.exportNumberedMarkdown()
            return { fileName: result.fileName, markdown: result.markdown }
          },
          exportHtml: (markdown: string) => {
            try {
              // `typora-types` documents `editor.export.exportToHTML(options)`.
              // Older builds exposed the same surface on `File.export`, so try
              // both (guarded) instead of assuming one shape.
              type ExportApi = { exportToHTML?: (options: unknown) => unknown }
              const candidates: ExportApi[] = []
              const editorExport = (editor as unknown as { export?: ExportApi }).export
              if (editorExport) candidates.push(editorExport)
              const fileExport = (File as unknown as { export?: ExportApi }).export
              if (fileExport) candidates.push(fileExport)
              for (const exportApi of candidates) {
                if (typeof exportApi.exportToHTML !== 'function') continue
                for (const options of [{}, { content: markdown }, { markdown }]) {
                  try {
                    const out = exportApi.exportToHTML(options)
                    if (typeof out === 'string' && out.length > 0) return out
                  } catch { /* try the next documented-ish shape */ }
                }
              }
              return null
            } catch { return null }
          },
          prepareAcceptanceConfigs: () => {
            const rawCaption = this.settings.get('caption' as keyof InkChapterSettings) as
              { schemaVersion?: number; types?: Record<string, unknown> } | null | undefined
            const rawFormula = this.settings.get('captionFormula' as keyof InkChapterSettings)
            const force = (kind: 'figure' | 'table' | 'code') =>
              ({
                ...migrateObjectNumberingConfig(kind, rawCaption?.types?.[kind]),
                enabled: true,
                preset: 'chapter-dash',
                // R12 — exercise the EXPLICIT reset/prefix scope path end to end.
                scope: { resetLevel: 2 as const, prefixLevel: 2 as const, style: 'dash' as const, missingLevelPolicy: 'nearest-ancestor' as const },
              })
            const nextCaption = {
              schemaVersion: rawCaption?.schemaVersion ?? 1,
              types: {
                ...(rawCaption?.types ?? {}),
                figure: force('figure'),
                table: force('table'),
                code: force('code'),
              },
            }
            const nextFormula = {
              ...migrateObjectNumberingConfig('formula', rawFormula),
              enabled: true,
              preset: 'chapter-dash',
              // R12 — same explicit scope as the other three object kinds.
              scope: { resetLevel: 2 as const, prefixLevel: 2 as const, style: 'dash' as const, missingLevelPolicy: 'nearest-ancestor' as const },
            }
            this.settings.set('caption' as keyof InkChapterSettings, nextCaption as never)
            this.settings.set('captionFormula' as keyof InkChapterSettings, nextFormula as never)
            this.applyObjectCaptionRenderPolicy()
            return () => {
              this.settings.set('caption' as keyof InkChapterSettings, (rawCaption ?? undefined) as never)
              this.settings.set('captionFormula' as keyof InkChapterSettings, (rawFormula ?? undefined) as never)
              this.applyObjectCaptionRenderPolicy()
            }
          },
          undo: () => invokeEditorUndo(editor as unknown as TyporaUndoApi),
          redo: () => invokeEditorRedo(editor as unknown as TyporaUndoApi),
          subscribeFileOpen: (callback) => this.app.workspace.on('file:open' as never, (() => callback()) as never),
          log: (message) => console.info(`[InkChapter] ${message}`),
        }))
      }
      // ── R11 — TEST-VAULT Formula numbering runtime acceptance driver ────
      // DOM-FIRST: proves the REAL formula host, MathJax output, visible number
      // node, alignment and dedupe — never just the planner's returned number.
      if (process.env.NODE_ENV !== 'production' && testVault && this.captionService) {
        const captionService = this.captionService
        const objectPersistence = this.objectNumberingPersistence
        const readDom = () => {
          const rootEl = document.getElementById('write') as HTMLElement | null
          const documentKey = this.numberingService?.getDocumentKey() ?? null
          if (!rootEl) {
            return {
              documentKey,
              writeWidth: 0,
              formulas: [],
              headings: [],
              inlineFormulas: [],
              mathJaxCallStats: getMathJaxHookCallStats(),
              sourceNumberParagraphCount: 0,
            }
          }
          const visibleRect = (el: Element) => {
            try {
              const rect = el.getBoundingClientRect()
              if (!(rect.width > 0 && rect.height > 0)) return null
              const style = window.getComputedStyle(el)
              if (style.display === 'none' || style.visibility === 'hidden') return null
              const opacity = Number(style.opacity)
              if (Number.isFinite(opacity) && opacity <= 0.01) return null
              return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
            } catch { return null }
          }
          const hosts = Array.from(rootEl.querySelectorAll<HTMLElement>('.md-math-block'))
          // Preceding heading per formula (document order) — the SAME source the
          // heading projection uses, so prefix consistency can be asserted.
          const precedingHeadingByHost = new Map<HTMLElement, {
            text: string
            level: number
            projectedNumber: string
          } | null>()
          let currentHeading: { text: string; level: number; projectedNumber: string } | null = null
          for (const el of Array.from(rootEl.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6, .md-math-block'))) {
            if (/^H[1-6]$/.test(el.tagName)) {
              currentHeading = {
                level: Number(el.tagName.slice(1)),
                text: (el.textContent ?? '').trim().slice(0, 80),
                projectedNumber: el.getAttribute('data-inkchapter-heading-number') ?? '',
              }
            } else {
              precedingHeadingByHost.set(el, currentHeading)
            }
          }
          const formulas = hosts.map((host, index) => {
            const tags = Array.from(host.querySelectorAll<HTMLElement>('mjx-tag'))
            const decorations = Array.from(host.querySelectorAll<HTMLElement>('[data-inkchapter-formula-number]'))
            const candidates: HTMLElement[] = [...tags, ...decorations]
            if (candidates.length === 0) {
              for (const el of Array.from(host.querySelectorAll<HTMLElement>('*'))) {
                if (el.children.length !== 0) continue
                if (testVault.FORMULA_NUMBER_TEXT_PATTERN.test((el.textContent ?? '').trim())) candidates.push(el)
              }
            }
            const visibleCandidates = candidates.filter(el => visibleRect(el) != null)
            const numberRects = visibleCandidates
              .map(el => visibleRect(el))
              .filter((rect): rect is NonNullable<typeof rect> => rect != null)
            const visibleNumberTexts = visibleCandidates
              .map(el => (el.textContent ?? '').trim())
              .filter(text => testVault.FORMULA_NUMBER_TEXT_PATTERN.test(text))
            const hostRect = visibleRect(host)
            // Right-alignment = the number starts AT/after the formula body's
            // right edge. MathJax's container/svg spans the whole block (and its
            // assistive-mml subtree is layout-wide), so measure only real SVG
            // glyph geometry, including glyphs that overlap the number.
            const minNumberLeft = numberRects.length > 0
              ? Math.min(...numberRects.map(rect => rect.left))
              : Number.POSITIVE_INFINITY
            let contentRight = Number.NEGATIVE_INFINITY
            for (const el of Array.from(host.querySelectorAll<Element>('path, use, rect, circle, line, polygon, polyline'))) {
              if (el.closest('defs, mjx-assistive-mml, mjx-tag, [data-inkchapter-formula-number]')) continue
              const rect = visibleRect(el)
              if (!rect) continue
              const right = rect.left + rect.width
              contentRight = Math.max(contentRight, right)
            }
            const hasContent = Number.isFinite(contentRight)
            const numberRightOfHost = numberRects.length === 0
              ? null
              : (hasContent ? minNumberLeft >= contentRight - 1 : null)
            return {
              index,
              hostClass: (host.className || '').slice(0, 80),
              hostConnected: host.isConnected,
              mjxContainerCount: host.querySelectorAll('mjx-container, .MathJax').length,
              tagTexts: tags.map(tag => (tag.textContent ?? '').trim()),
              decorationTexts: decorations.map(deco => (deco.textContent ?? '').trim()),
              visibleNumberTexts,
              hostRect,
              bodyRect: hasContent ? { left: contentRight, top: hostRect?.top ?? 0, width: 0, height: 0 } : null,
              contentRight: hasContent ? contentRight : null,
              numberRects,
              numberRightOfHost,
              numberVisible: visibleNumberTexts.length > 0,
              precedingHeading: precedingHeadingByHost.get(host) ?? null,
            }
          })
          const sourceNumberParagraphCount = Array.from(rootEl.querySelectorAll<HTMLElement>('p'))
            .filter(p => testVault.FORMULA_NUMBER_TEXT_PATTERN.test((p.textContent ?? '').trim())).length
          const headings = Array.from(rootEl.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')).map(h => ({
            level: Number(h.tagName.slice(1)),
            text: (h.textContent ?? '').trim().slice(0, 80),
            projectedNumber: h.getAttribute('data-inkchapter-heading-number') ?? '',
          }))
          // R12 — real inline `$…$` hosts. They must render and must NEVER carry
          // a block tag/number (the MathJax hook is globally shared).
          // Typora versions differ: `.md-inline-math` (expanded) and `.md-math`
          // (plain inline) are both real inline containers.
          const inlineCandidates = Array.from(rootEl.querySelectorAll<HTMLElement>(
            '.md-inline-math, .md-math, .md-mathjax-midline, [md-inline="math"]',
          )).filter(el => !el.closest('.md-math-block')
            && !el.classList.contains('md-math-block')
            && !el.classList.contains('md-math-container'))
          // Any MathJax container OUTSIDE a block host is an inline formula —
          // this is class-name independent and catches host/theme variants.
          const inlineContainerParents = Array.from(rootEl.querySelectorAll<HTMLElement>('mjx-container'))
            .filter(container => !container.closest('.md-math-block'))
            .map(container => container.closest<HTMLElement>(
              '.md-inline-math, .md-math, .md-mathjax-midline, [md-inline="math"]',
            ) ?? container.parentElement)
            .filter((host): host is HTMLElement => host != null)
          const inlineHosts = [...new Set([...inlineCandidates, ...inlineContainerParents])]
          const inlineFormulas = inlineHosts.map(host => {
            const tagTexts = Array.from(host.querySelectorAll<HTMLElement>('mjx-tag'))
              .map(tag => (tag.textContent ?? '').trim())
              .filter(text => text !== '')
            const numberTexts = Array.from(host.querySelectorAll<HTMLElement>('mjx-math *'))
              .filter(node => node.children.length === 0)
              .map(node => (node.textContent ?? '').trim())
              .filter(text => testVault.FORMULA_NUMBER_TEXT_PATTERN.test(text))
            return {
              text: (host.textContent ?? '').trim().slice(0, 80),
              hasMathJax: host.querySelector('mjx-container, .MathJax') != null,
              mjxContainerCount: host.querySelectorAll('mjx-container, .MathJax').length,
              tagTexts,
              numberTexts,
            }
          })
          return {
            documentKey,
            writeWidth: rootEl.getBoundingClientRect().width,
            formulas,
            headings,
            inlineFormulas,
            mathJaxCallStats: getMathJaxHookCallStats(),
            nativeSettings: readTyporaNativeMathSettings(),
            sourceNumberParagraphCount,
          }
        }
        this.register(testVault.installFormulaNumberingAcceptanceRunner({
          windowIdentity: () => ({rendererId:inkchapterRendererId, editorInstanceId:this.editorIdentity(),
            focused: document.hasFocus() && document.visibilityState === 'visible', boundPath:this.source.binding().editorPath}),
          vaultRoot: storageRoot?.replace(/\\/g, '/').endsWith('/test/vault') ? storageRoot : vaultRoot ?? null,
          getActiveFilePath: () => resolveActiveDocumentPath(this.app.workspace.activeFile),
          getMarkdown: () => {
            try { return editor.getMarkdown() } catch { return '' }
          },
          replaceContent: (markdown: string) => {
            this.source.commit(markdown, 'acceptance')
          },
          readDomFacts: readDom,
          getExpected: () => captionService.getFormulaNumberingFacts(),
          applyConfig: (patch) => {
            const persisted = this.settings.get('captionFormula' as keyof InkChapterSettings) as Record<string, unknown> | null | undefined
            const previousOverride = this.formulaAcceptanceOverride
            // Runtime-only override — the user's saved configuration is NEVER
            // written by an acceptance run.
            const base = previousOverride ?? persisted
            const next = { ...migrateObjectNumberingConfig('formula', base), ...patch }
            // R12 — same rule as the settings UI: choosing a preset returns to
            // the legacy preset semantics and clears an explicit scope, unless
            // the patch itself carries an explicit scope.
            if (Object.prototype.hasOwnProperty.call(patch, 'preset')
              && !Object.prototype.hasOwnProperty.call(patch, 'scope')) {
              next.scope = undefined
            }
            this.formulaAcceptanceOverride = next
            captionService.applyFormulaSettings(next)
            return () => {
              this.formulaAcceptanceOverride = previousOverride
              captionService.applyFormulaSettings(
                migrateObjectNumberingConfig('formula', previousOverride ?? persisted),
              )
            }
          },
          applyObjectPersistenceMode: (mode, policy) => {
            if (!objectPersistence) return () => {}
            const original = objectPersistence.getSettings()
            objectPersistence.setSettings({
              storageMode: mode,
              ...(policy ? { existingCaptionPolicy: policy } : {}),
            }, 'document')
            this.applyObjectCaptionRenderPolicy()
            return () => {
              objectPersistence.setSettings({
                storageMode: original.storageMode,
                existingCaptionPolicy: original.existingCaptionPolicy,
              }, 'document')
              this.applyObjectCaptionRenderPolicy()
            }
          },
          syncObjectNumbers: () => {
            const result = objectPersistence?.runSync('formula-acceptance-source-sync')
            return { status: result?.status ?? 'UNAVAILABLE', detail: result?.detail }
          },
          setWriteWidth: (widthPx) => {
            const rootEl = document.getElementById('write') as HTMLElement | null
            if (!rootEl) return
            if (widthPx == null) {
              rootEl.style.removeProperty('width')
              rootEl.style.removeProperty('max-width')
            } else {
              rootEl.style.width = `${widthPx}px`
              rootEl.style.maxWidth = 'none'
            }
          },
          wait: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
          readUserDocument: () => {
            try {
              return fs.readFileSync(path.join(vaultRoot ?? '', '墨章插件测试', '01-中文学术论文模板.md'), 'utf8')
            } catch { return null }
          },
          moveSectionDom: (sectionText: string, afterSectionText: string) => {
            const rootEl = document.getElementById('write') as HTMLElement | null
            if (!rootEl) return false
            const headings = Array.from(rootEl.querySelectorAll<HTMLElement>('h1, h2'))
            const start = headings.find(h => (h.textContent ?? '').trim() === sectionText)
            const after = headings.find(h => (h.textContent ?? '').trim() === afterSectionText)
            if (!start || !after) return false
            const parent = start.parentElement
            if (!parent || parent !== after.parentElement) return false
            const children = Array.from(parent.children)
            const startIndex = children.indexOf(start)
            const afterIndex = children.indexOf(after)
            if (startIndex < 0 || afterIndex < 0 || startIndex > afterIndex) return false
            let endIndex = children.length
            for (let i = startIndex + 1; i < children.length; i++) {
              if (/^H[12]$/.test(children[i].tagName)) { endIndex = i; break }
            }
            let insertBefore: Element | null = null
            for (let i = afterIndex + 1; i < children.length; i++) {
              if (/^H[12]$/.test(children[i].tagName)) { insertBefore = children[i]; break }
            }
            for (const el of children.slice(startIndex, endIndex)) {
              parent.insertBefore(el, insertBefore)
            }
            return true
          },
          subscribeFileOpen: (callback) => this.app.workspace.on('file:open' as never, (() => callback()) as never),
          log: (message) => console.info(`[InkChapter] ${message}`),
        }))
      }
      // ── R14 — TEST-VAULT body-diagnostic-badge runtime acceptance ───────
      // OFF unless INKCHAPTER_DIAGNOSTIC_BADGE_ACCEPTANCE=1 and the dedicated
      // acceptance document is active. It reads the SAME published diagnostics
      // and clicks the REAL badge DOM (no second detection, no synthetic DOM).
      if (process.env.NODE_ENV !== 'production' && testVault) this.register(testVault.installDiagnosticBadgeAcceptanceRunner({
        vaultRoot: vaultRoot ?? null,
        getActiveFilePath: () => this.app.workspace.activeFile ?? null,
        getMarkdown: () => {
          try { return editor.getMarkdown() } catch { return '' }
        },
        replaceContent: (markdown: string) => {
          this.source.commit(markdown, 'acceptance')
        },
        readSnapshot: () => this.documentUtilities?.getSnapshot() ?? null,
        readDomFacts: (): BadgeAcceptanceDomFacts => {
          const markers = Array.from(
            document.querySelectorAll<HTMLElement>('.inkchapter-heading-diagnostic-marker[data-ink-stable-identity]'),
          ).map(marker => {
            const chip = marker.querySelector<HTMLElement>('.inkchapter-heading-diagnostic-reason')
            let diagnosticIds: string[] = []
            try {
              const raw = chip?.getAttribute('data-ink-diagnostic-ids') ?? '[]'
              const parsed: unknown = JSON.parse(raw)
              if (Array.isArray(parsed)) diagnosticIds = parsed.filter((v): v is string => typeof v === 'string' && v !== '')
            } catch { diagnosticIds = [] }
            const badges = Array.from(
              marker.querySelectorAll<HTMLElement>('.inkchapter-heading-diagnostic-reason__item'),
            ).map(el => ({
              text: (el.textContent ?? '').trim(),
              severity: el.getAttribute('data-ink-diagnostic-severity') ?? '',
              diagnosticId: el.getAttribute('data-ink-diagnostic-id') ?? '',
              kind: (el.getAttribute('data-ink-badge-kind') === 'summary' ? 'summary' : 'diagnostic') as 'diagnostic' | 'summary',
              tooltip: el.getAttribute('data-ink-tooltip') ?? el.getAttribute('title') ?? '',
            }))
            const lineAttr = marker.getAttribute('data-ink-heading-line')
            const line = lineAttr != null && lineAttr !== '' ? Number.parseInt(lineAttr, 10) : null
            return {
              identity: marker.getAttribute('data-ink-stable-identity') ?? '',
              headingText: marker.getAttribute('data-ink-heading-text') ?? '',
              headingLine: line != null && Number.isFinite(line) ? line : null,
              diagnosticIds,
              badges,
            }
          })
          const drawerEl = document.querySelector<HTMLElement>('.inkchapter-doc-expand__diagnostics')
          const drawer = {
            open: drawerEl != null && (() => {
              try { return getComputedStyle(drawerEl).display !== 'none' } catch { return false }
            })(),
            collapsed: drawerEl?.getAttribute('data-locate-collapsed') === 'true',
            compact: drawerEl?.getAttribute('data-locate-compact') === 'true',
            width: drawerEl ? drawerEl.getBoundingClientRect().width : 0,
            rows: drawerEl
              ? Array.from(drawerEl.querySelectorAll<HTMLElement>('.inkchapter-doc-drawer__item[data-diagnostic-id]')).map(row => ({
                  diagnosticId: row.getAttribute('data-diagnostic-id') ?? '',
                  selected: row.classList.contains('is-selected'),
                  groupFocused: row.getAttribute('data-ink-r14-group-focus') === 'true',
                }))
              : [],
          }
          const writeRoot = document.getElementById('write') ?? document
          const numberedHeadings = Array.from(
            writeRoot.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6'),
          ).map(h => ({
            text: (h.textContent ?? '').trim(),
            number: h.getAttribute('data-inkchapter-heading-number') ?? '',
          })).filter(h => h.number !== '')
          return { markers, drawer, numberedHeadings }
        },
        clickBadge: (diagnosticId: string) => {
          const item = Array.from(
            document.querySelectorAll<HTMLElement>('.inkchapter-heading-diagnostic-reason__item[data-ink-diagnostic-id]'),
          ).find(el => el.getAttribute('data-ink-diagnostic-id') === diagnosticId)
          if (!item) return false
          // R14 — drive the REAL pointer sequence (a bare `.click()` hid the fact
          // that a collapsed drawer could still report `display:flex`).
          const base = { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }
          try { item.dispatchEvent(new PointerEvent('pointerdown', base)) } catch { /* older engine */ }
          item.dispatchEvent(new MouseEvent('mousedown', base))
          try { item.dispatchEvent(new PointerEvent('pointerup', base)) } catch { /* older engine */ }
          item.dispatchEvent(new MouseEvent('mouseup', base))
          item.dispatchEvent(new MouseEvent('click', base))
          return true
        },
        clickSummary: (headingIdentity: string) => {
          const marker = Array.from(
            document.querySelectorAll<HTMLElement>('.inkchapter-heading-diagnostic-marker[data-ink-stable-identity]'),
          ).find(el => el.getAttribute('data-ink-stable-identity') === headingIdentity)
          const summary = marker?.querySelector<HTMLElement>('[data-ink-badge-kind="summary"]') ?? null
          if (!summary) return false
          summary.click()
          return true
        },
        pressBadgeKey: (diagnosticId: string, key: string) => {
          const item = Array.from(
            document.querySelectorAll<HTMLElement>('.inkchapter-heading-diagnostic-reason__item[data-ink-diagnostic-id]'),
          ).find(el => el.getAttribute('data-ink-diagnostic-id') === diagnosticId)
          if (!item) return false
          item.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
          return true
        },
        fixDiagnostic: (diagnosticId: string) => this.documentUtilities?.host.startDiagnosticFixForAcceptance(diagnosticId) ?? false,
        isFixBusy: () => this.documentUtilities?.host.isDiagnosticFixBusyForAcceptance() ?? false,
        recomputeDiagnostics: () => { this.documentUtilities?.requestDiagnosticsRefresh?.('ACCEPTANCE_BADGE_UNDO') },
        undo: () => invokeEditorUndo(editor as unknown as TyporaUndoApi),
        redo: () => invokeEditorRedo(editor as unknown as TyporaUndoApi),
        wait: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
        subscribeFileOpen: (callback) => this.app.workspace.on('file:open' as never, (() => callback()) as never),
        log: (message) => console.info(`[InkChapter] ${message}`),
      }))
      console.log('[InkChapter] document utilities mounted')
    } catch (e) {
      console.error('[InkChapter] 文档工具初始化失败，诊断/锁定/滚动功能不可用', e)
    }

    // ── R10 GUI caret probe (READ-ONLY, disposable-fixture only) ──────────
    // Typora 1.6.7 refuses remote debugging and exposes no accessibility tree,
    // so the GUI driver cannot otherwise prove which paragraph owns the caret
    // BEFORE sending a destructive key. Off unless explicitly requested.
    try {
      if (process.env.NODE_ENV !== 'production' && testVault) this.register(testVault.installGuiCaretAudit({
        getDocumentKey: () => {
          const fp = this.app.workspace.activeFile
          const vr = vaultRoot ?? ''
          if (!fp || !vr) return null
          try { return generateDocumentKey(fp, vr) } catch { return null }
        },
        getSourceRevision: () => this.documentUtilities?.getSnapshot()?.sourceRevision ?? null,
      }))
    } catch { /* test-only probe must never block initialization */ }

    // ── Document View context menu (墨章 · 文档查看, tab right-click V1) ──
    // Presentation only: reuses the current Typora file-tree root as the
    // relative-path base, the framework workspace tabs as the right-click
    // target, native close controls, and a safe Explorer process spawn.
    try {
      const appPlatform = (this.app as { platform?: string }).platform
      const docViewPlatform: DocViewPlatform = {
        isWindows: appPlatform === 'win32',
        getFileTreeRoot: () => treeRoot(() => File.getMountFolder(),vaultRoot),
        fileExists: (p) => {
          try { return fs.existsSync(p) } catch { return false }
        },
        copyText: (text) => {
          try {
            editor.UserOp.setClipboard(null, null, text, true)
          } catch {
            try {
              const pending = navigator.clipboard?.writeText(text)
              if (pending && typeof pending.catch === 'function') pending.catch(() => {})
            } catch { /* fail-open */ }
          }
        },
        revealInExplorer: (absolutePath) => new Promise<boolean>((resolve) => {
          try {
            const cp = require('child_process') as typeof import('child_process')
            const child = cp.spawn('explorer.exe', [`/select,"${absolutePath}"`])
            let settled = false
            const finish = (ok: boolean): void => { if (!settled) { settled = true; resolve(ok) } }
            child.on('error', () => finish(false))
            child.on('exit', () => finish(true))
            setTimeout(() => finish(true), 2000)
          } catch {
            resolve(false)
          }
        }),
        showFileTree: () => {
          try {
            const library = (editor as { library?: unknown }).library as {
              show?: (tab?: string) => void
              showSidebar?: () => void
              isSidebarShown?: () => boolean
              switch?: (view?: string, param?: unknown) => void
            } | undefined
            try { library?.show?.('file-tree') } catch { /* best-effort */ }
            const sidebar = document.getElementById('typora-sidebar')
            if (sidebar && !sidebar.classList.contains('open')) {
              try { library?.showSidebar?.() } catch { /* best-effort */ }
            }
            try { library?.switch?.('', true) } catch { /* best-effort */ }
            document.getElementById('info-panel-tab-file')?.click()
            if (sidebar?.classList.contains('use-file-list-style')) {
              document.getElementById('switch-file-list-btn')?.click()
            }
          } catch { /* best-effort */ }
        },
        nativeRevealInFileTree: (absolutePath) => {
          try {
            const lib = (editor as { library?: unknown }).library as {
              revealInFileTree?: (p: string, ...rest: unknown[]) => unknown
              revealInFileList?: (p: string, ...rest: unknown[]) => unknown
              revealInSidebar?: (p: string, ...rest: unknown[]) => unknown
            } | undefined
            const fn = lib?.revealInFileTree ?? lib?.revealInFileList ?? lib?.revealInSidebar
            if (typeof fn !== 'function') return false
            fn.call(lib, absolutePath)
            return true
          } catch {
            return false
          }
        },
        notice: (message) => {
          try { this.tasks.info(message) } catch { /* fail-open */ }
        },
        onInvariant: (event, payload) => {
          emitRuntimeAudit(event, payload)
        },
      }
      this.docViewMenu = new DocumentViewContextMenu(docViewPlatform, document, () => {
        const ui = this.readUiSettings()
        return { menu: ui.docViewMenu, flash: ui.fileTreeLocateFlash }
      })
      this.docViewMenu.attach()
      this.register(() => {
        this.docViewMenu?.dispose()
        this.docViewMenu = undefined
      })
      const invariant = this.docViewMenu.getInvariant()
      isRuntimeAuditConsoleRequested() && console.log('[InkChapter] document view context menu ready', invariant)
    } catch (e) {
      console.error('[InkChapter] 文档查看右键菜单初始化失败', e)
    }

    // ── File tree ↔ Windows Explorer drag/drop enhancement ──
    // 外部拖入：捕获阶段改「移动」为真实复制；拖出：只观察，保留 Typora 原生 IPC 拖拽。
    try {
      this.fileCopyService = new FileCopyService()
      this.navigationFiles = navigationFiles(this.app.workspace,this.fileCopyService,editor)
      this.nativeDragBridge = new NativeDragBridge({
        getElectron: () => {
          const globalScope = globalThis as { reqnode?: unknown }
          if (typeof globalScope.reqnode !== 'function') return null
          try {
            return (globalScope.reqnode as (id: string) => unknown)('electron') as ElectronRendererLike
          } catch {
            return null
          }
        },
      })
      const copyService = this.fileCopyService
      const bridge = this.nativeDragBridge
      let lastDragOutNoticeAt = 0
      // 真实 Typora 1.6.7（Windows）不提供可靠的未保存标记：
      // hasMidified 恒为 false，getContent/savedContent 始终相同。这里记录编辑器
      // 最后一次 input 时间；拖出时若晚于磁盘 mtime（允许 1s 时钟粒度），
      // 说明存在未保存修改。保存会推进 mtime，从而自动恢复为干净状态。
      const lastEditAt = new Map<string, number>()
      const markEdited = (): void => {
        try {
          const activePath = File.bundle?.filePath
          if (activePath) lastEditAt.set(activePath, Date.now())
        } catch { /* 忽略 */ }
      }
      const isInsideEditor = (target: EventTarget | null): boolean => {
        const element = target as Element | null
        return !!element && typeof element.closest === 'function' && !!element.closest('#write')
      }
      const onEditorEdit = (event: Event): void => {
        if (isInsideEditor(event.target)) markEdited()
      }
      const onEditorKeyDown = (event: KeyboardEvent): void => {
        if (!isInsideEditor(event.target)) return
        if (event.ctrlKey || event.metaKey || event.altKey) {
          if (!['v', 'x', 'z', 'y'].includes(event.key.toLowerCase())) return
        } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Shift', 'Control', 'Alt', 'Meta', 'Tab', 'Escape', 'CapsLock'].includes(event.key)) {
          return
        }
        markEdited()
      }
      document.addEventListener('input', onEditorEdit, true)
      document.addEventListener('paste', onEditorEdit, true)
      document.addEventListener('cut', onEditorEdit, true)
      document.addEventListener('drop', onEditorEdit, true)
      document.addEventListener('compositionend', onEditorEdit, true)
      document.addEventListener('keydown', onEditorKeyDown, true)
      this.register(() => {
        document.removeEventListener('input', onEditorEdit, true)
        document.removeEventListener('paste', onEditorEdit, true)
        document.removeEventListener('cut', onEditorEdit, true)
        document.removeEventListener('drop', onEditorEdit, true)
        document.removeEventListener('compositionend', onEditorEdit, true)
        document.removeEventListener('keydown', onEditorKeyDown, true)
      })

      this.fileTreeDragAdapter = new FileTreeDragAdapter({
        document,
        getVaultRoot: () => {
          try {
            return File.getMountFolder() || null
          } catch {
            return null
          }
        },
        copy: (sources, destinationDir) => {
          const vaultRoot = File.getMountFolder()
          if (!vaultRoot) {
            return Promise.resolve({
              entries: [],
              copiedCount: 0,
              skippedCount: 0,
              failedCount: sources.length,
              conflictCount: 0,
              sourcePreserved: true as const,
            })
          }
          return copyService.copyBatch(sources, destinationDir, {
            vaultRoot,
            conflictPolicy: 'rename',
          })
        },
        refreshTree: (destinationDir, copiedFiles) => {
          try {
            const tree = editor.library?.fileTree
            if (!tree) return
            // 增量更新：不调用 refreshPanelCommand()，避免整体重绘折叠用户已展开的节点。
            for (const filePath of copiedFiles) {
              tree.onChangeForWin(filePath, [], 'add')
            }
          } catch (e) {
            console.warn('[InkChapter] 文件树增量刷新失败', e)
          }
        },
        notify: (message, level) => {
          if (level === 'error') this.tasks.error(message)
          else if (level === 'warning') this.tasks.warning(message)
          else this.tasks.info(message)
        },
        onDragOutObserved: ({ path: draggedPath, isDirectory }) => {
          if (isDirectory) return
          try {
            // Typora 的 bundle.filePath 通常为绝对路径；旧版 File.filePath 可能为
            // vault 相对路径，先按 vault 根规范化，避免同一文件因形式不同而漏报。
            const bundle = File.bundle as { filePath?: string; hasMidified?: boolean; savedContent?: string; modifiedDate?: Date } | undefined
            const legacyPath = File.filePath
            let activePath: string | null = bundle?.filePath || legacyPath || null
            if (activePath && !path.isAbsolute(activePath)) {
              try {
                const vault = File.getMountFolder()
                if (vault) activePath = path.resolve(vault, activePath)
              } catch { /* 保持原值 */ }
            }
            let currentContent: string | null = null
            let contentError: string | null = null
            try { currentContent = File.getContent() } catch (e) { contentError = e instanceof Error ? e.message : String(e) }
            const contentType = typeof currentContent
            const contentCtor = currentContent && typeof currentContent === 'object'
              ? ((currentContent as unknown as { constructor?: { name?: string } }).constructor?.name ?? null)
              : null
            // hasMidified 在真实运行中可能滞后；用 savedContent 与当前正文比对兜底。
            const state = resolveModifiedState(bundle?.hasMidified, currentContent, bundle?.savedContent)
            let modified = state.modified
            const editedAt = lastEditAt.get(draggedPath) ?? null
            if (!modified && editedAt !== null) {
              try {
                const mtime = fs.statSync(draggedPath).mtimeMs
                if (editedAt > mtime + 1000) modified = true
              } catch { /* 忽略 */ }
            }
            // 诊断：记录文档标签页 DOM（.typ-tab）的类名与活动标签 HTML，
            // 定位 Typora 原生的未保存标记（hasMidified 在真实运行中不可靠）。
            let docTabClasses: string[] = []
            let activeTabHtml: string | null = null
            let activeCloseBefore: string | null = null
            try {
              const tabs = Array.from(document.querySelectorAll('.typ-workspace-tabs .typ-tab, .typ-workspace-tab-header .typ-tab'))
              docTabClasses = tabs.slice(0, 8).map(element => String((element as HTMLElement).className))
              const activeTab = tabs.find(element => element.classList.contains('active'))
              activeTabHtml = activeTab ? String(activeTab.outerHTML).slice(0, 600) : null
              const closeButton = activeTab?.querySelector('.typ-close')
              activeCloseBefore = closeButton ? window.getComputedStyle(closeButton, '::before').content : null
            } catch { docTabClasses = []; activeTabHtml = null; activeCloseBefore = null }
            // 诊断：Typora 在加载/保存后重置 UndoManager.commandStack；
            // 非空命令栈通常意味着存在未保存编辑。
            let undoStackLength: number | null = null
            try {
              const undoManager = (editor as unknown as { undo?: { UndoManager?: { commandStack?: unknown[] } } }).undo?.UndoManager
              undoStackLength = Array.isArray(undoManager?.commandStack) ? undoManager.commandStack.length : null
            } catch { undoStackLength = null }
            const inspection = bridge.inspect(draggedPath, activePath, modified)
            const warning = bridge.warningFor(inspection)
            const notify = (text: string | null): void => {
              if (!text) return
              const now = Date.now()
              if (now - lastDragOutNoticeAt < 4000) return
              lastDragOutNoticeAt = now
              this.tasks.warning(text)
            }
            emitRuntimeAudit('INKCHAPTER-FILE-DRAG-OUT-INSPECT', {
              phase: 'sync',
              draggedPath,
              activePath,
              modified,
              modifiedSource: state.source,
              hasMidified: !!bundle?.hasMidified,
              bundleType: typeof bundle,
              legacyPath: legacyPath || null,
              savedContentLength: typeof bundle?.savedContent === 'string' ? bundle.savedContent.length : null,
              currentContentLength: typeof currentContent === 'string' ? currentContent.length : null,
              contentType,
              contentCtor,
              contentError,
              docTabClasses,
              activeTabHtml,
              activeCloseBefore,
              undoStackLength,
              modifiedDate: bundle?.modifiedDate instanceof Date ? bundle.modifiedDate.toISOString() : String(bundle?.modifiedDate ?? null),
              fileMtime: (() => { try { return new Date(fs.statSync(draggedPath).mtimeMs).toISOString() } catch { return null } })(),
              editedAt: editedAt === null ? null : new Date(editedAt).toISOString(),
              windowTitle: (() => {
                try {
                  const reqnode = (globalThis as { reqnode?: (id: string) => unknown }).reqnode
                  const electron = reqnode?.('electron') as { remote?: { getCurrentWindow?: () => { getTitle?: () => string } } } | undefined
                  return electron?.remote?.getCurrentWindow?.()?.getTitle?.() ?? null
                } catch (e) { return e instanceof Error ? `ERR:${e.message}` : 'ERR' }
              })(),
              documentTitle: document.title,
              remoteTitle: (() => {
                try {
                  const reqnode = (globalThis as { reqnode?: (id: string) => unknown }).reqnode
                  const remote = reqnode?.('@electron/remote') as { getCurrentWindow?: () => { getTitle?: () => string } } | undefined
                  return remote?.getCurrentWindow?.()?.getTitle?.() ?? null
                } catch (e) { return e instanceof Error ? `ERR:${e.message}` : 'ERR' }
              })(),
              exists: inspection.exists,
              symlink: inspection.symlink,
              staleDueToUnsavedChanges: inspection.staleDueToUnsavedChanges,
              warning: warning ? 'WARN' : 'NONE',
            })
            if (warning) {
              notify(warning)
              return
            }
            // hasMidified 与 getContent 在真实运行中均不可靠；如果 getContent 返回
            // Promise，只消费该公开返回值。不要直接调用 JSBridge：Windows 版 invoke
            // 的参数契约并非 Promise API，错误调用会向宿主抛出 param0 异常。
            const savedContent = bundle?.savedContent
            if (typeof savedContent !== 'string') return
            const evaluateContent = (raw: unknown, source: string): void => {
              const content = typeof raw === 'string'
                ? raw
                : (raw && typeof (raw as { content?: unknown }).content === 'string'
                  ? (raw as { content: string }).content
                  : null)
              const asyncState = resolveModifiedState(false, content, savedContent)
              const asyncInspection = bridge.inspect(draggedPath, activePath, asyncState.modified)
              const asyncWarning = bridge.warningFor(asyncInspection)
              emitRuntimeAudit('INKCHAPTER-FILE-DRAG-OUT-INSPECT', {
                phase: 'async',
                contentSource: source,
                draggedPath,
                activePath,
                modified: asyncState.modified,
                modifiedSource: asyncState.source,
                resultType: typeof raw,
                savedContentLength: savedContent.length,
                currentContentLength: typeof content === 'string' ? content.length : null,
                exists: asyncInspection.exists,
                symlink: asyncInspection.symlink,
                staleDueToUnsavedChanges: asyncInspection.staleDueToUnsavedChanges,
                warning: asyncWarning ? 'WARN' : 'NONE',
              })
              notify(asyncWarning)
            }
            const maybePromise = currentContent as unknown
            if (maybePromise && typeof (maybePromise as { then?: unknown }).then === 'function') {
              void (maybePromise as Promise<unknown>).then(value => evaluateContent(value, 'getContentPromise')).catch((error: unknown) => {
                emitRuntimeAudit('INKCHAPTER-FILE-DRAG-OUT-INSPECT', {
                  phase: 'async-error',
                  contentSource: 'getContentPromise',
                  draggedPath,
                  error: error instanceof Error ? error.message : String(error),
                })
              })
              return
            }
            emitRuntimeAudit('INKCHAPTER-FILE-DRAG-OUT-INSPECT', {
              phase: 'async-unavailable',
              contentSource: 'getContent',
              draggedPath,
            })
          } catch { /* 观察失败绝不影响原生拖出 */ }
        },
        onDropDecided: (decision) => {
          emitRuntimeAudit('INKCHAPTER-FILE-DRAG-IN-DROP', {
            phase: decision.phase,
            processing: decision.processing,
            sourcesCount: decision.sourcesCount,
            targetDirectory: decision.targetDirectory,
          })
        },
      })

      const attached = this.fileTreeDragAdapter.attach()
      const capability = this.nativeDragBridge.probe()
      isRuntimeAuditConsoleRequested() && console.log('[InkChapter] file tree drag adapter ready', {
        attached,
        capability,
        invariant: this.fileTreeDragAdapter.getInvariant(),
      })
      this.register(() => {
        this.fileTreeDragAdapter?.dispose()
        this.fileTreeDragAdapter = undefined
      })
    } catch (e) {
      console.error('[InkChapter] 文件树拖放增强初始化失败', e)
    }

    // ── Workspace tab close × — hover/focus-only (CSS) enhancer (V1) ──
    // Visibility itself is CSS-only; this enhancer only guards single mount and
    // emits the DEFAULT state invariant (0 × visible) after tabs settle.
    try {
      this.tabCloseVisibility = new TabCloseVisibilityEnhancer()
      this.tabCloseVisibility.attach()
      this.register(() => {
        this.tabCloseVisibility?.dispose()
        this.tabCloseVisibility = undefined
      })
      setTimeout(() => {
        if (!this.tabCloseVisibility) return
        try {
          const m = measureTabCloseVisibility(document)
          const result = evaluateTabCloseVisibility({
            tabCount: m.tabCount,
            activeIndex: m.activeIndex,
            hoveredOrFocusedIndex: -1,
            visibleIndices: m.visibleIndices,
            origin: 'none',
            layout: { tabWidthDeltaPx: null, titleWidthDeltaPx: null, titleLeftDeltaPx: null },
          })
          emitRuntimeAudit('DOCUMENT-UTILITY-TAB-CLOSE-VISIBILITY-INVARIANT', {
            tabCloseEnhancerCount: this.tabCloseVisibility.getInvariant().tabCloseEnhancerCount,
            duplicateListener: this.tabCloseVisibility.getInvariant().duplicateListener,
            tabCount: m.tabCount,
            activeTabIndex: m.activeIndex,
            hoveredTabIndex: -1,
            visibleCloseCount: result.visibleCloseCount,
            otherVisibleCloseCount: result.otherVisibleCloseCount,
            closeSlotWidthsPx: m.closeSlotWidthsPx,
            defaultStateOk: result.defaultStateOk,
            decision: result.decision,
            reason: result.reason,
          })
          const c = measureTabCloseCentering(document)
          if (c.closeRect && c.computed && c.pseudo) {
            const inlineFlex = c.computed.display === 'inline-flex'
            const alignCenter = c.computed.alignItems === 'center'
            const justifyCenter = c.computed.justifyContent === 'center'
            const paddingZero = /^0px( 0px)*$/.test(c.computed.padding.trim())
            const marginZero = /^0px( 0px)*$/.test(c.computed.margin.trim())
            const pseudoNoOffset = c.pseudo.transform === 'none' && c.pseudo.top === 'auto' && c.pseudo.left === 'auto' && c.pseudo.padding === '0px' && c.pseudo.margin === '0px'
            const square = Math.abs(c.closeRect.width - c.closeRect.height) <= 1 && c.closeRect.width >= 18 && c.closeRect.width <= 22
            // R10 Project Audit §2.6 — Typora hides the tab close control by
            // default (single tab / hover-only). A hidden control has no hitbox;
            // evaluating it produced a permanent false FAIL audit.
            const closeRendered = c.computed.display !== 'none'
              && c.closeRect.width > 0
              && c.closeRect.height > 0
            const centering = evaluateTabCloseCentering({
              closeRendered,
              deltaCenterX: null,
              deltaCenterY: null,
              widthPx: c.closeRect.width,
              heightPx: c.closeRect.height,
              paddingZero,
              marginZero,
              inlineFlex,
              alignItemsCenter: alignCenter,
              justifyContentCenter: justifyCenter,
              square,
              pseudoNoOffset,
              slotWidthDefault: c.closeRect.width,
              slotWidthHover: c.closeRect.width,
              tabWidthDeltaPx: null,
              titleWidthDeltaPx: null,
              titleLeftDeltaPx: null,
            })
            emitRuntimeAudit('DOCUMENT-UTILITY-TAB-CLOSE-CENTERING-INVARIANT', {
              closeRect: { width: c.closeRect.width, height: c.closeRect.height },
              closeComputed: c.computed,
              closePseudo: c.pseudo,
              glyphAuthority: 'PSEUDO_ELEMENT ::before content:"×"',
              hitboxFlags: { inlineFlex, alignCenter, justifyCenter, paddingZero, marginZero, square, pseudoNoOffset },
              closeRendered,
              measureMode: centering.measureMode,
              deltaCenterX: null,
              deltaCenterY: null,
              decision: centering.decision,
              reason: centering.reason,
            })
          }
        } catch { /* best-effort */ }
      }, 7000)
    } catch (e) {
      console.error('[InkChapter] 标签关闭按钮增强初始化失败', e)
    }

    // One framework route; each installed feature contributes its own section.
    const settingsHome = this.settingsHome = new InkChapterSettingsHome()
    if (this.numberingService) {
      try {
        const tab = new HeadingNumberingSettingTab(this.settings, this.numberingService, this.captionService, this.numberingPersistence, this.objectNumberingPersistence, this.tasks)
        settingsHome.addPage({ id: 'headings', title: '编号与排版', view: tab })
        console.log('[InkChapter] settings tab registered')
      } catch (e) {
        console.error('[InkChapter] 设置页面注册失败', e)
        this.tasks.error('墨章：设置页面加载失败，但插件主体仍可用')
      }
    }

    // Register 界面 / 文件夹树 settings tab (independent of the numbering service)
    try {
      const uiTab = new InkChapterUiSettingTab({
        diagnosticDocumentKey: () => this.activeDocumentKeyForDiagnostics(),
        documentKey: () => this.tocDocumentKey(),
        read: () => this.readUiSettings(),
        write: (next) => {
          this.settings.set('ui' as keyof InkChapterSettings, next as never)
          this.refreshConfiguredUi()
        },
      })
      settingsHome.addPage({ id: 'interface', title: '界面与导航', view: uiTab })
      console.log('[InkChapter] ui settings tab registered')
    } catch (e) {
      console.error('[InkChapter] 界面设置页注册失败', e)
    }

    // Register 图片管理 settings tab (initialization wizard; no services yet)
    try {
      const imageTab = new ImageManagementSettingTab({
        read: () => resolveImageSettings(this.settings.get('image' as keyof InkChapterSettings) as never),
        write: (next) => {
          this.settings.set('image' as keyof InkChapterSettings, next as never)
        },
        inspect: (libraryPath) => inspectImageLibraryTarget(libraryPath),
        initialize: (libraryPath, options) => initializeImageLibrary(libraryPath, {
          allowNonEmpty: options.allowNonEmpty,
        }),
        pickDirectory: (initialDirectory) => pickFolderNative({ initialDirectory }),
        confirm: (message) => window.confirm(message),
        notify: (message, kind) => {
          if (kind === 'error') this.tasks.error(message)
          else this.tasks.info(message)
        },
        getDataPath: () => this.imageDataBaseDir,
        inspectUsage: async (target) => {
          try {
            const usage = await inspectDirectoryUsage(target)
            return { fileCount: usage.fileCount, totalBytes: usage.totalBytes }
          } catch {
            return null
          }
        },
        gallery: () => this.galleryHost(),
        migration: () => this.imageAssetService && {
          assets: this.imageAssetService,
          references: root => {
            const file = readEditorBoundFilePath()
            if (!file || this.source.binding().mismatch) return null
            return parseMarkdownImageReferences(editor.getMarkdown(), file)
              .filter(ref => ref.resolved.fsPath && isPathInside(root, ref.resolved.fsPath)).length
          },
        },
        getLibraryCenter: () => this.buildImageLibraryCenter(),
        uploadLocalImage: () => this.uploadLocalImageInteractive(),
        githubSession: () => this.imageGitHubSession,
        getCredentialStatus: async (referenceId): Promise<ImageCredentialStatus> => {
          const store = this.getOrCreateCredentialStore()
          if (!store) {
            return { configured: false, backend: 'unavailable', updatedAt: null }
          }
          return store.status(referenceId)
        },
        saveCredential: async (referenceId, token) => {
          const store = this.getOrCreateCredentialStore()
          if (!store) return { ok: false, code: 'CREDENTIAL_BACKEND_UNAVAILABLE' }
          if (!await this.revokeImageCredential(referenceId)) return { ok: false, code: 'CREDENTIAL_DELETE_FAILED' }
          return store.write(referenceId, token)
        },
        deleteCredential: async (referenceId) => {
          const store = this.getOrCreateCredentialStore()
          if (!store) return { ok: false, code: 'CREDENTIAL_BACKEND_UNAVAILABLE' }
          if (!await this.revokeImageCredential(referenceId)) return { ok: false, code: 'CREDENTIAL_DELETE_FAILED' }
          return store.delete(referenceId)
        },
        testConnection: (profile) => this.testImageRemoteConnection(profile),
        // V5.0 — 三级作用域：设置页读取 / 写入当前文档与当前文件夹的覆盖。
        getScopeContext: async () => {
          const service = this.imageDocumentScopeService
          if (!service) throw Error('IMAGE_SCOPE_SERVICE_UNAVAILABLE')
          const generation = this.source.generation
          const file = this.app.workspace.activeFile ?? null
          return service.editContext(() => {
            if (this.source.disposed || generation !== this.source.generation || service !== this.imageDocumentScopeService) return false
            const binding = this.source.binding()
            return !binding.mismatch && (!file || (!!binding.editorPath && binding.editorPath === binding.activePath))
          })
        },
        setDocumentScope: async (overrides, context) => {
          const service = this.imageDocumentScopeService
          if (!service) throw new Error('IMAGE_SCOPE_SERVICE_UNAVAILABLE')
          await service.setDocumentScope(overrides, context)
          this.refreshActiveImageScope()
        },
        setFolderScope: async (overrides, context) => {
          const service = this.imageDocumentScopeService
          if (!service) throw new Error('IMAGE_SCOPE_SERVICE_UNAVAILABLE')
          await service.setFolderScope(overrides, context)
          this.refreshActiveImageScope()
        },
        clearDocumentScope: async (context) => {
          const service = this.imageDocumentScopeService
          if (!service) throw new Error('IMAGE_SCOPE_SERVICE_UNAVAILABLE')
          await service.clearDocumentScope(context)
          this.refreshActiveImageScope()
        },
        clearFolderScope: async (context) => {
          const service = this.imageDocumentScopeService
          if (!service) throw new Error('IMAGE_SCOPE_SERVICE_UNAVAILABLE')
          await service.clearFolderScope(context)
          this.refreshActiveImageScope()
        },
      })
      settingsHome.addPage({ id: 'images', title: '图片与资源', view: imageTab, suspend: () => imageTab.suspend() })
      this.imageSettingsTab = imageTab
      console.log('[InkChapter] image settings tab registered')
    } catch (e) {
      console.error('[InkChapter] 图片设置页注册失败', e)
    }

    const catalog = ('default' in bundledCatalog ? bundledCatalog.default : bundledCatalog) as readonly ModuleSpec[]
    const host = new Set<string>()
    if (this.app.workspace) host.add('workspace')
    if (typeof this.app.features?.markdownEditor?.on === 'function' && typeof this.app.commands?.register === 'function') host.add('editor')
    const manager = new ModuleManager(catalog,this.actions,{ probes: {
      'source-safety': () => !this.source.disposed,
      check: () => !!this.documentUtilities?.snapshotFor,
      repair: () => !!this.documentUtilities?.snapshotFor && !this.source.disposed,
      'code-fold': () => !!this.documentUtilities?.host,
      headings: () => !!this.numberingPersistence,
      paragraph: () => !!this.numberingService?.paragraphControl,
      formula: () => !!this.captionService,
      library: () => !!this.imageAssetService,
      github: () => !!this.imageAssetService && !!this.imageCredentialStore,
    } },'1',host)
    this.register(bindModuleQueries(this.actions,manager,this.manifest.version))
    let center:LibraryCenter | undefined
    const documentRoot = path.join(process.env.LOCALAPPDATA || os.homedir(),'InkChapter','Documents')
    const status = () => managedStatus(documentRoot,readEditorBoundFilePath())
    const identifyWork = () => {
      try {
        const work = status()
        if (work) this.tasks.info('文档库工作副本 · '+(work.library ?? '已解除管理')+' / '+work.path+
          (work.pending ? ' · 有本地修改，请主动同步' : ' · 保存仅写入本机'))
      } catch { /* Never interfere with native open on a damaged or locked index. */ }
    }
    identifyWork()
    this.register(this.app.workspace.on('file:open' as never,identifyWork as never))
    const warnPending = (event:BeforeUnloadEvent) => {
      try {
        if (!status()?.pending || window.confirm('工作副本尚未同步，修改将保留在本机。仍要关闭吗？')) return
        event.preventDefault()
        event.returnValue = '请先核对尚未同步的修改。'
      } catch { /* Leave native protection in control. */ }
    }
    window.addEventListener('beforeunload',warnPending)
    this.register(() => window.removeEventListener('beforeunload',warnPending))
    this.register(() => center?.close())
    this.registerCommand({ id:'inkchapter.library.documents', title:'墨章：Markdown 文档库', scope:'global', callback:() => {
      if (center) { center.close(); return }
      const active = () => !this.source.disposed && manager.state('github').state === 'ENABLED'
      try {
        const store = this.getOrCreateCredentialStore()
        if (!store || !active()) throw Error('NOT_CONNECTED')
        const root = documentRoot
        let gallery:Resource[] = []
        const snapshot = (items:Resource[]) => {
          const ids = new Set(items.map(item => item.id))
          this.resourceSnapshot = items.concat(gallery.filter(item => !ids.has(item.id)))
        }
        const libraries = new Libraries(root,githubConnection(store,() => resolveImageSettings(this.settings.get('image')).remoteProfiles),
          active,snapshot)
        snapshot(libraries.index.read().resources)
        void this.imageAssetService?.list().then(items => {
          if (center?.service !== libraries || !active()) return
          gallery = items.map(galleryResource)
          snapshot(libraries.index.read().resources)
        }).catch(() => { /* The document index remains usable when the gallery is unavailable. */ })
        center = new LibraryCenter(libraries,() => { center = undefined; this.resourceSnapshot = undefined })
        const isOpen = (file:string) => collectOpenDocumentSnapshot(this.app.workspace).paths.some(p => fileKey(p) === fileKey(file))
        attachDocuments(center,{
          current:() => this.source.lease().key,
          active:isOpen,
          check:(file,bytes) => {
            if (!active()) throw Error('STALE_PLAN')
            if (fileKey(readEditorBoundFilePath() ?? '') === fileKey(file)) {
              const lease = this.source.lease()
              if (fileKey(lease.key) !== fileKey(file) || !this.source.isCurrent(lease) || this.source.composing ||
                this.source.delegated || describe(lease.markdown).text !== describe(bytes).text) throw Error('UNSAVED')
            } else if (isOpen(file)) throw Error('UNSAVED')
          },
          open:async file => {
            const open = markdownOpener(editor)
            if (!open || !active() || this.source.delegated || this.source.composing) throw Error('BUSY')
            await open(file)
            for (let i = 0; i < 80; i++) {
              if (!active()) throw Error('STALE_PLAN')
              const binding = this.source.binding()
              if (!binding.mismatch && binding.editorPath && fileKey(binding.editorPath) === fileKey(file)) return
              await new Promise(resolve => setTimeout(resolve,100))
            }
            throw Error('READBACK_FAILED')
          },
          gallery:() => resolveImagePlacement(null,this.imageSettingsForEditor(),'library') ?? undefined,
          folder:() => pickFolderNative({ description:'选择下载目录（不覆盖已有文件）' }),
          reveal:async file => { await this.revealImage(file,active) },
          external:url => {
            if (new URL(url).origin !== 'https://github.com') throw Error('INVALID_REQUEST')
            const shell = (globalThis as { reqnode?: (name:string) => { shell?:{ openExternal(url:string):void } } }).reqnode?.('electron').shell
            if (!shell?.openExternal) throw Error('NOT_CONNECTED')
            shell.openExternal(url)
          },
          publish:async (image,signal,guard) => {
            const session = this.imageGitHubSession, cloud = session?.destination(this.imageSettingsForEditor())
            if (!session || !cloud?.writable || cloud.private) throw Error('NOT_CONNECTED')
            const key = [cloud.profile.remoteDirectory,imageObjectName(image)].filter(Boolean).join('/')
            const saved = await session.upload(cloud,key,image.bytes,async () => guard(),signal,active)
            await recordPublicCopy(this.imageAssetService,cloud,key,image,saved,() => { guard(); return active() && session.selected(cloud.profile) === cloud })
            return saved.link
          },
        })
      } catch { center?.close(); this.tasks.error('文档库未打开，请检查 GitHub 模块与本机数据目录。') }
    } })
    this.register(bindBuiltins(this.actions,catalog,host,{
      library: [], // Required owner of the GitHub provider, even without standalone actions.
      github: [resourceSummary(() => this.resourceSnapshot)],
      'source-safety': [selectionAction(() => this.source.lease()), ...documentPropertyActions(this.properties,()=>this.propertyLayers?.().effective)],
      navigation: navigationActions(() => !this.source.disposed && !this.source.binding().mismatch && !document.body.classList.contains('typora-sourceview-on'),{
        active:() => this.app.workspace.activeFile ?? null,root:() => treeRoot(() => File.getMountFolder(),vaultRoot),
        bridge:() => this.nativeDragBridge,adapter:() => this.fileTreeDragAdapter,
      }),
      check: [diagnosticPanel(() => !!this.documentUtilities?.getSnapshot(),next => this.documentUtilities?.host.setDiagnosticPanel(next)),
        diagnosticLocate(() => !!this.documentUtilities?.snapshotFor,markdown => {
        const utilities = this.documentUtilities, snapshot = utilities?.snapshotFor?.(this.activeDocumentKeyForDiagnostics(),markdown)
        if (utilities && snapshot) return { snapshot,locator:utilities.host.locator,
          resolve:(item,index) => utilities.host.resolveCheckedLocation(item,index) }
      })],
      'code-fold': foldActions(() => this.documentUtilities?.host),
      headings: [...headingActions(() => this.numberingPersistence),
        ...outlineActions(() => !!this.numberingService && !this.source.binding().mismatch && !document.body.classList.contains('typora-sourceview-on'),
          () => this.numberingService?.currentOutlineFrame()), numberedCopyAction(
        () => !!this.objectNumberingPersistence && !this.source.binding().mismatch && !document.body.classList.contains('typora-sourceview-on'),
        scope => numberedCopy(document,editor,
          () => this.objectNumberingPersistence!.materializeNumberedMarkdown(this.source.lease().markdown).objectPlan.nextMarkdown,scope))],
      'image-edit': [...imageListActions(this.figureLookup), imageEditAction('image.style')],
      'figure-caption': [imageEditAction('figure.caption',this.figureLookup,this.firstFigureName), ...captionActions('figure',() => this.objectNumberingPersistence)],
      'table-caption': captionActions('table',() => this.objectNumberingPersistence,md => this.captionService?.captionFrame(md)),
      'code-caption': captionActions('code',() => this.objectNumberingPersistence,md => this.captionService?.captionFrame(md)),
      formula: [formulaAction(() => this.source.lease().markdown, () => this.captionService?.formulaDocxExportPlans())],
    }, () => addAgentPage(settingsHome, this.source, this.app.commands, {
      actions: this.actions, moduleHealth: () => manager.list(),
      documentLock: () => this.documentUtilities?.host.documentLock(),
      exportLayout: () => this.exportLayout?.available() ? this.exportLayout : undefined,
      paragraph: () => manager.state('paragraph').state === 'ENABLED' ? this.numberingService?.paragraphControl : undefined,
      typography: () => manager.state('headings').state === 'ENABLED' ? this.typographyControl : undefined,
      configuration: () => new UiConfiguration({ store: pluginSettings, generation: () => this.actions.generation,
        numbering: kind => kind === 'heading'
          ? this.numberingService && manager.state('headings').state === 'ENABLED'
            ? headingRules(pluginSettings,() => this.numberingService?.getDocumentKey() ?? null,() => {
              if (!this.numberingService) throw Error('CAPABILITY_UNAVAILABLE')
              this.numberingService.reloadCommittedScope()
            },() => this.numberingService?.getActiveFilePath() ?? null,() => liveHeadingFrame(this.source.lease().markdown)) : undefined
          : kind === 'object' ? this.objectNumberingPersistence ? objectPolicies(pluginSettings,() => this.numberingService?.getDocumentKey() ?? null) : undefined
          : this.captionService ? objectRules(kind,pluginSettings,() => {
          if (!this.captionService) throw Error('CAPABILITY_UNAVAILABLE')
          if (kind === 'formula') this.captionService.applyFormulaSettings(migrateObjectNumberingConfig('formula',pluginSettings.get('captionFormula')))
          else this.applyObjectCaptionRenderPolicy()
        }) : undefined,
        moduleVersion: id => id === 'interface' ? this.manifest.version : manager.catalog.find(m => m.id === id)?.version,
        enabled: id => id === 'interface' || id === 'navigation' || manager.state(id).state === 'ENABLED',
        tocKey: () => this.tocDocumentKey(), checkKey: () => this.activeDocumentKeyForDiagnostics(),
        refresh: () => this.refreshConfiguredUi(),
      }),
      services: assetServices({
        windowImages:method=>{
          const work = method === 'upload' ? this.imageUploadController : method === 'download' ? this.imageDownloadController : this.imageConversion
          if (!work || work.signal.aborted) return
          return { signal:work.signal,stop:()=>{
            if (method === 'upload' && work === this.imageUploadController) this.stopImageUpload()
            if (method === 'download' && work === this.imageDownloadController) this.cancelImageDownload()
            if (method === 'conversion' && work === this.imageConversion) work.abort()
          } }
        },
        navigationFiles:() => this.navigationFiles,
        profiles:() => profileSettings,
        uploader:() => this.uploaderPort,
        project:() => this.projectPort,
        protectedDocument:file => this.source.disposed || this.source.protection?.hasRecovery(file) !== false,
        repositories:() => repositoryAccess(() => this.imageDataBaseDir,() => this.settings.get('image'),() => this.getOrCreateCredentialStore() ?? undefined),
        policy:() => this.imageDocumentScopeService && policyEditor(this.imageDocumentScopeService,
          () => this.refreshActiveImageScope(),globalPolicy(pluginSettings,() => this.imageDataBaseDir)),
        storage:() => storageReader(() => this.imageDataBaseDir,() => this.settings.get('image')),
        installed: () => !this.gallerySelection.active, placement: () => imagePlacementCandidate, convert: () => convertImageReferences,
        copies: {
          numbering: kind => this.source.numberedExport(kind),
          exportRevision: () => this.actions.generation + ':' + pluginSettings.configurationRevision,
        },
        library: () => {
          const cfg = this.imageSettingsForEditor().globalLibrary
          return cfg.mode !== 'off' && cfg.root && this.imageAssetService
            ? { root: cfg.root, index: this.imageAssetService.getIndexPath(), async open() {
              const { LocalLibrary } = await import('./image-management/local-library')
              return new LocalLibrary(this.root,this.index)
            }, async list(signal) {
              const { LocalLibrary } = await import('./image-management/local-library')
              return new LocalLibrary(this.root, this.index).list(signal)
            } } : undefined
        },
        remote: () => this.imageCredentialStore ? remoteServices({
          settings: () => this.imageSettingsForEditor(), ready: () => !!this.imageScopeStore?.isReadyForTransfer(),
          credentials: this.imageCredentialStore, upload: this.imageUploadService, download: this.imageDownloadService,
        }) : undefined,
      }),
      planner: () => this.documentUtilities ? planAgentFixes : undefined,
      checking: () => !!this.documentUtilities?.snapshotFor,
      checked: (markdown, refresh) => this.documentUtilities?.snapshotFor?.(this.activeDocumentKeyForDiagnostics(), markdown, refresh) ?? null,
    })))
    this.register(() => { settingsHome.dispose(); this.settingsHome = undefined; this.imageSettingsTab = undefined })
    this.register(registerHostCompatibility(settingsHome, pluginSettings, (File as unknown as { option?: { appVersion?: string } }).option?.appVersion))
    this.registerSettingTab(settingsHome)

    // 图片资产索引：只解析路径并建立服务，首次使用时才读盘。
    try {
      const imageSettings = resolveImageSettings(this.settings.get('image' as keyof InkChapterSettings) as never)
      const paths = resolveImageDataPaths(this.imageDataBaseDir, { settings: imageSettings })
      this.imageAssetService = new ImageAssetService(paths)
      // V5.0 — 文件夹 / 文档级覆盖：与全局设置一起构成三级图片配置。
      this.imageScopeStore = new ImageScopeStore({ dataRoot: paths.dataRoot })
      this.imageDocumentScopeService = new ImageDocumentScopeService({
        getGlobalSettings: () => resolveImageSettings(this.settings.get('image' as keyof InkChapterSettings) as never),
        getActiveDocumentPath: () => this.app.workspace.activeFile ?? null,
        store: this.imageScopeStore,
      })
      this.activeImageSettings = imageSettings
      this.refreshActiveImageScope()
      this.imageTransferTaskStore = new ImageTransferTaskStore(
        path.join(paths.dataRoot, 'transfer-tasks.json'),
      )
      const credentialStore = this.getOrCreateCredentialStore()
      let previous = imageSettings
      const invalidate = () => {
        this.gallerySelection.clear()
        this.releaseImageList()
        if (!this.source.disposed) this.refreshActiveImageScope(true)
      }
      const session = this.imageGitHubSession = credentialStore ? new GitHubImageSession(credentialStore,
        () => {
          const settings = resolveImageSettings(this.settings.get('image'))
          return settings.enabled ? settings.remoteProfiles : []
        }, invalidate) : undefined
      this.register(this.settings.onChange('image', () => {
        const next = resolveImageSettings(this.settings.get('image'))
        for (const old of previous.remoteProfiles) {
          if (!next.remoteProfiles.some(p => JSON.stringify(p) === JSON.stringify(old))) void session?.disconnect(old)
        }
        previous = next
        invalidate()
      }))
      this.register(() => session?.dispose())
      this.imageUploadService = new ImageUploadService({
        session,
        paths,
        assets: this.imageAssetService,
        tasks: this.imageTransferTaskStore,
        credentials: credentialStore ?? undefined,
        readSettings: () => this.activeImageSettings
          ?? resolveImageSettings(this.settings.get('image' as keyof InkChapterSettings) as never),
      })
      this.imageDownloadService = new ImageDownloadService({
        session,
        paths,
        assets: this.imageAssetService,
        tasks: this.imageTransferTaskStore,
        readLibraryDirectory: () => {
          const settings = resolveImageSettings(this.settings.get('image'))
          return settings.globalLibrary.mode === 'archive' ? resolveImageDataPaths(this.imageDataBaseDir, { settings }).libraryImagesDir : null
        },
        readMaxTransientRetries: () => (this.activeImageSettings
          ?? resolveImageSettings(this.settings.get('image' as keyof InkChapterSettings) as never))
          .limits.maxTransientRetries,
      })
      this.imageContextMenuDownload = new ImageContextMenuDownload({
        actions: img => this.isSourceWriteBlocked() ? [] : [
          ...(this.objectMenu?.(img) ?? []).filter(i => !i.disabled).map(i => ({label:i.label,run:i.action})),
          { label:'图片排版与资源…', run:()=>this.documentUtilities?.host.openImageEditor(img) },
        ],
        download: image => { void this.downloadImageFromContextMenu(image) },
      })
      this.imageContextMenuDownload.start()
      const handleFiles = (settings:ImageSettings) => settings.enabled && settings.placement !== 'preserve' &&
        (settings.referenceMode !== 'local-relative' || settings.saveLocations.includes('gallery') ||
          settings.saveLocations.includes('cloud') && settings.autoUpload || ['document','project'].includes(settings.placement))
      this.register(bindInlineFiles(() => this.source.writeControl.enabled && !!this.imageScopeStore?.isReadyForTransfer() && handleFiles(this.imageSettingsForEditor()), async (files, paragraph) => {
        const permit = this.source.writeControl.capture()
        const transfer = this.captureImageTransfer()
        if (!permit || !transfer || !handleFiles(transfer.settings) || this.imageConversion) throw Error('请核对文档、图片设置及运行中的图片任务。')
        const { lease,settings } = transfer
        const md = lease.markdown, offset = imageInsertionPoint(md,paragraph)
        const root = paragraph.parentElement, text = paragraph.textContent
        const task = this.imageConversion = new AbortController()
        const upload = this.imageUploadController.signal, cancel = () => task.abort()
        const current = () => permit() && !task.signal.aborted && !upload.aborted && paragraph.isConnected && paragraph.parentElement === root &&
          paragraph.textContent === text && transfer.current() && this.source.disk.allows(lease.key,md)
        upload.addEventListener('abort',cancel,{once:true})
        try {
          const refresh = () => this.refreshImageTransfer(current)
          if (!await refresh()) throw Error('文档或图片设置已变化')
          const inline = imagePolicy(settings).referenceMode === 'inline'
          const tokens = await inlineFileTokens(files,current,validateImageData,!inline)
          const fragment = tokens.join('\n\n'), rows = parseMarkdownImageReferences(fragment,lease.key)
          if (rows.length !== files.length) throw Error('图片文件与插入位置不一致')
          const session = this.imageGitHubSession
          const result = await prepareInsertedImages(fragment,lease.key,rows,settings,{
            current, refresh, session, cloud:session?.destination(settings), signal:task.signal, report:()=>{}, assets:this.imageAssetService,
            project:resolveImagePlacement(lease.key,settings,'project'), gallery:resolveImagePlacement(lease.key,settings,'library'),
          },true)
          const inserted = insertImageTokens(md,offset,result.markdown.split('\n\n'))
          const issue = inlineDocumentIssue(inserted.markdown,[inserted.start])
          if (issue) throw Error(issue)
          await result.verify()
          if (!current() || imageInsertionPoint(md,paragraph)!==offset) throw Error('文档或图片设置已变化，已取消插入')
          this.source.commitAutomatic(inserted.markdown, 'image', lease, current)
          this.imageInsertionController?.acceptInserted(inserted.markdown)
          if (result.warning) this.tasks.warning('墨章：'+result.warning)
        } finally {
          upload.removeEventListener('abort',cancel)
          if (this.imageConversion === task) this.imageConversion = undefined
        }
      }, message => this.tasks.error(`墨章：${message}`)))
      // V5.0 — 逐文档插入策略：只有当前文档/文件夹显式开启 autoUpload /
      // autoLocalizeOnInsert 时才接管；默认 NONE，Typora 原生六种插入语义不变。
      this.imageInsertionController = new ImageInsertionController({
        getUploadSignal: () => this.imageUploadController.signal,
        getGeneration: () => this.source.generation,
        getSettings: () => {
          const settings = this.imageSettingsForEditor()
          return this.source.writeControl.enabled ? settings : { ...settings, enabled: false }
        },
        getMarkdown: () => {
          try { return this.source.lease().markdown } catch { return null }
        },
        getDocumentPath: () => this.source.binding().editorPath,
        captureSource: decision => {
          const permit = this.source.writeControl.capture()
          if (!permit) return null
          let lease: SourceLease
          try { lease = this.source.lease() } catch { return null }
          const refs = parseMarkdownImageReferences(lease.markdown, lease.key)
            .filter(ref => ref.rawDestination === decision.rawDestination)
          const ref = refs[0]
          if (refs.length !== 1 || ref.syntax !== 'markdown-inline' ||
              lease.markdown.slice(ref.tokenStart, ref.tokenEnd) !== decision.rawToken) return null
          const current = () => permit() && !!this.imageScopeStore?.isReadyForTransfer() && !this.source.composing && !this.isSourceWriteBlocked() &&
            this.source.isCurrent(lease) && this.source.disk.allows(lease.key, lease.markdown)
          return { current, rewrite: (from, to) => {
            if (!current() || from !== ref.rawDestination) return false
            const outcome = applyReferenceDestination(lease.markdown, ref, to)
            if (!outcome) return false
            if (outcome.kind === 'REWRITTEN') {
              this.source.commitAutomatic(outcome.markdown, 'image', lease, current)
              this.invalidateImageEvidenceDestinations([from, to])
            }
            return true
          } }
        },
        localize: async (url, current, settings) => {
          const service = this.imageDownloadService
          const documentPath = this.app.workspace.activeFile ?? null
          if (!service || !documentPath || !await this.refreshImageTransfer(current)) return { ok: false, message: 'NO_ACTIVE_DOCUMENT' }
          const projectDirectory = resolveImagePlacement(documentPath, settings)
          if (!projectDirectory) return { ok: false, message: '未指定可用图库目录' }
          const result = await service.download({ url, documentPath, projectDirectory, placement: 'project', current,
            revalidatePolicy: () => this.refreshImageTransfer(current) })
          if (!result.ok || !result.filePath || !await this.refreshImageTransfer(current)) return { ok: false, message: result.message }
          return { ok: true, destination: relativeMarkdownImagePath(documentPath, result.filePath) }
        },
        saveAdded: async (previous,next,valid) => {
          const permit = this.source.writeControl.capture()
          if (!permit) return 0
          const settings = this.imageSettingsForEditor()
          if (!handleFiles(settings) || this.imageConversion || !valid()) return 0
          const file = this.source.binding().editorPath
          if (!file || !path.isAbsolute(file)) return 0
          const targets = new Set(insertedLocalImages(previous,next,file))
          if (!targets.size) return 0
          const transfer = this.captureImageTransfer()
          if (!transfer || transfer.lease.markdown !== next || transfer.lease.key !== file) return 0
          const rows = parseMarkdownImageReferences(next,file).filter(r=>targets.has(r.referenceId) && r.syntax !== 'markdown-reference')
          if (!rows.length) return 0
          const task = this.imageConversion = new AbortController()
          const current = () => permit() && !task.signal.aborted && valid() && transfer.current() && this.source.disk.allows(file,next)
          const refresh = () => this.refreshImageTransfer(current)
          try {
            const result = await prepareInsertedImages(next,file,rows,settings,{
              current, refresh, signal:task.signal, report:()=>{}, assets:this.imageAssetService, validate:validateImageData,
              project:resolveImagePlacement(file,settings,'project'), gallery:resolveImagePlacement(file,settings,'library'),
            })
            if (result.warning) this.tasks.warning('墨章：'+result.warning)
            if (!result.changed || !current()) return 0
            if (result.markdown.length - next.length > 1024 * 1024 && !confirm('内嵌后文档将增加超过 1 MiB，继续？')) return 0
            await result.verify()
            this.source.commitAutomatic(result.markdown, 'image', transfer.lease, current)
            return result.changed
          } finally { if (this.imageConversion === task) this.imageConversion = undefined }
        },
        notify: (message, kind) => {
          if (kind === 'error') this.tasks.error(message)
          else this.tasks.info(message)
        },
      })
      this.register(() => this.imageInsertionController?.dispose())
      this.register(this.app.features.markdownEditor.on('edit', () => {
        this.refreshActiveImageScope(true)
        this.imageInsertionController?.notifyEdit()
      }) as never)
      this.register(this.app.workspace.on('active-leaf:change', () => {
        this.releaseImageList()
        this.gallerySelection.clear()
        this.imageConversion?.abort()
        this.imageInsertionController?.notifyEdit()
        this.refreshActiveImageScope()
      }) as never)
      console.log('[InkChapter] image asset service ready')

      // 旧版 PicGo 私有配置里的明文 Token → 系统安全存储，并立即从 JSON 移除。
      // 即使还没有远程配置也要执行，确保任何明文 Token 都不留在磁盘。
      const migrationProfile = imageSettings.remoteProfiles.find(profile => profile.enabled)
        ?? imageSettings.remoteProfiles[0]
      if (credentialStore) {
        void migrateLegacyPicGoToken({
          configPath: this.imageUploadService.getPicGoConfigPath(),
          store: credentialStore,
          referenceId: migrationProfile
            ? resolveCredentialReferenceId(migrationProfile)
            : 'image.github.default',
        }).then(result => {
          if (result === 'migrated') {
            this.tasks.info('墨章：已将旧版 PicGo 明文 Token 迁移到本机安全存储')
          } else if (result === 'removed-without-store') {
            this.tasks.error('墨章：安全存储不可用，已从 PicGo 配置移除明文 Token；请重新保存 Token')
          }
        }).catch(() => undefined)
      }

      // 「上传图片 + 上传服务 none」在启动时提示一次；不修改 Typora 首选项。
      if (imageSettings.enabled) {
        void this.imageUploadService.inspectInsertModeConflict().then(conflict => {
          if (conflict.hasConflict) this.tasks.info(`墨章：${conflict.message}`)
        }).catch(() => undefined)
      }
    } catch (e) {
      console.error('[InkChapter] 图片资产索引初始化失败，图片增强功能不可用', e)
    }

    // 已启用但未初始化：提示用户完成向导（不阻塞启动）
    try {
      const image = resolveImageSettings(this.settings.get('image' as keyof InkChapterSettings) as never)
      if (image.enabled && !image.initialized) {
        this.tasks.info('墨章：图片管理尚未初始化，请在「设置 → 墨章 InkChapter→ 图片与资源」中完成初始化')
      }
    } catch { /* fail-open */ }

    // ── Commands (always registered, even if service failed) ──
    for (const [action, title] of [['embed', '内嵌本地图片'], ['extract', '提取内嵌图片至图库'],
      ['share', '生成单文件分享版 Markdown']] as const) {
      this.registerCommand({ id: `inkchapter.image.${action}`, title: `墨章：${title}`, scope: 'editor',
        callback: () => this.convertImages(action) })
    }
    this.registerCommand({ id: 'inkchapter.image.cancel-conversion', title: '墨章：取消图片转换', scope: 'editor',
      callback: () => { if (this.imageConversion) this.imageConversion.abort(); else this.tasks.info('墨章：没有进行中的图片转换') } })
    this.registerCommand({
      id: 'inkchapter.image.migrate-project-gallery',
      title: '墨章：整项目图库迁移…',
      scope: 'global',
      callback: () => { void this.imageProjectMigration?.migrate() },
    })
    this.registerCommand({
      id: 'inkchapter.image.rollback-project-gallery',
      title: '墨章：回滚上次项目图库迁移',
      scope: 'global',
      callback: () => { void this.imageProjectMigration?.rollbackLast() },
    })
    this.registerCommand({
      id: 'inkchapter.image.cleanup-project-gallery',
      title: '墨章：清理上次迁移的旧图片',
      scope: 'global',
      callback: () => { void this.imageProjectMigration?.cleanupLast() },
    })
    this.register(() => this.imageConversion?.abort())

    // Status check command
    this.registerCommand({
      id: 'inkchapter.check-status',
      title: '检查插件状态',
      scope: 'global',
      callback: () => this.tasks.info('墨章 InkChapter 已正常加载'),
    })

    this.registerImageUploadCommands()

    // 批量下载当前文档的远程图片；只落盘登记，不改写 Markdown。
    this.registerCommand({
      id: 'inkchapter.image.download-document-remote',
      title: '墨章：下载本文档全部远程图片',
      scope: 'global',
      callback: () => { void this.downloadDocumentRemoteImagesInteractive() },
    })
    this.registerCommand({
      id: 'inkchapter.image.cancel-download',
      title: '墨章：取消当前图片下载',
      scope: 'global',
      callback: () => this.cancelImageDownload(),
    })

    // Typora 原生「上传图片」接管 / 恢复（修改前自动备份 profile.data）。
    this.registerCommand({
      id: 'inkchapter.image.use-typora-uploader',
      title: '墨章：让 Typora 上传图片使用墨章适配器',
      scope: 'global',
      callback: () => { void this.switchTyporaNativeUploader() },
    })
    this.registerCommand({
      id: 'inkchapter.image.restore-typora-uploader',
      title: '墨章：恢复 Typora 原生上传器',
      scope: 'global',
      callback: () => { void this.restoreTyporaNativeUploader() },
    })

    this.registerCommand({
      id: 'inkchapter.image.library-center',
      title: '墨章：图片图库中心',
      scope: 'global',
      callback: () => this.openGalleryEntry(),
    })

    // File tree drag/drop capability report (runtime verification helper)
    this.registerCommand({
      id: 'inkchapter.file-transfer.capability',
      title: '墨章：文件拖放能力检测',
      scope: 'global',
      callback: () => {
        const state = transferStatus(this.nativeDragBridge,this.fileTreeDragAdapter)
        const dragOut = state.nativeDragOut
        const ipc = state.ipc ? '可用' : '不可用'
        const stats = state.adapter
          ? `拖入 ${state.dropped} 次 / 复制 ${state.copied} 个 / 失败 ${state.failed} 个`
          : '适配器未就绪'
        this.tasks.info(
          `文件树拖放：原生拖出=${dragOut}，Electron IPC=${ipc}；${stats}。目标端默认复制，Shift 拖放由系统判定为移动。`,
        )
      },
    })

    // Toggle heading numbering
    this.registerCommand({
      id: 'inkchapter.heading.toggle',
      title: '自动维护标题编号',
      scope: 'global',
      callback: () => this.numberingService?.toggle(),
    })

    this.registerCommand({
      id: 'inkchapter.heading.toggle-visibility',
      title: '显示/隐藏标题编号',
      scope: 'global',
      callback: () => this.numberingService?.toggleHeadingNumberingVisible(),
    })

    // Renumber headings
    this.registerCommand({
      id: 'inkchapter.heading.renumber',
      title: '刷新标题编号',
      scope: 'global',
      callback: () => {
        this.numberingPersistence?.refreshNumbering()
      },
    })

    // ── Heading numbering override commands ──────────

    // Unnumber current heading
    this.registerCommand({
      id: 'inkchapter.heading.unnumber-current',
      title: '墨章：取消当前标题编号',
      scope: 'editor',
      callback: () => {
        this.numberingService?.setCurrentHeadingOverride('unnumbered')
      },
    })

    // Number current heading
    this.registerCommand({
      id: 'inkchapter.heading.number-current',
      title: '墨章：启用当前标题编号',
      scope: 'editor',
      callback: () => {
        this.numberingService?.setCurrentHeadingOverride('numbered')
      },
    })

    // Inherit current heading
    this.registerCommand({
      id: 'inkchapter.heading.inherit-current',
      title: '墨章：当前标题编号恢复继承',
      scope: 'editor',
      callback: () => {
        this.numberingService?.setCurrentHeadingOverride('inherit')
      },
    })

    // ── Paragraph Indent Diagnostic Commands (R32) ──

    // Force indent current paragraph (diagnostic: bypasses shortcut producer)
    this.registerCommand({
      id: 'inkchapter.paragraph.force-indent-current',
      title: '墨章：强制首行缩进当前段落（诊断）',
      scope: 'editor',
      callback: () => {
        const ok = this.numberingService?.forceIndentCurrentParagraph('force-indent')
        this.tasks.info(ok ? '已强制首行缩进当前段落' : '当前段落不支持强制缩进')
      },
    })

    // Force flush current paragraph
    this.registerCommand({
      id: 'inkchapter.paragraph.force-flush-current',
      title: '墨章：强制顶格当前段落',
      scope: 'editor',
      callback: () => {
        const ok = this.numberingService?.forceIndentCurrentParagraph('force-flush')
        this.tasks.info(ok ? '已强制顶格当前段落' : '当前段落不支持此操作')
      },
    })

    // Restore auto indent for current paragraph
    this.registerCommand({
      id: 'inkchapter.paragraph.auto-indent-current',
      title: '墨章：恢复当前段落自动缩进',
      scope: 'editor',
      callback: () => {
        const ok = this.numberingService?.forceIndentCurrentParagraph('auto')
        this.tasks.info(ok ? '已恢复自动缩进' : '当前段落不支持此操作')
      },
    })

    // Batch unnumber from current
    this.registerCommand({
      id: 'inkchapter.heading.batch-unnumber-from-here',
      title: '墨章：从此标题开始停止编号',
      scope: 'editor',
      callback: () => {
        this.numberingService?.batchOverrideFromCurrent('unnumbered')
      },
    })

    // Batch number from current
    this.registerCommand({
      id: 'inkchapter.heading.batch-number-from-here',
      title: '墨章：从此标题开始启用编号',
      scope: 'editor',
      callback: () => {
        this.numberingService?.batchOverrideFromCurrent('numbered')
      },
    })

    // Unnumber subtree
    this.registerCommand({
      id: 'inkchapter.heading.unnumber-subtree',
      title: '墨章：取消当前标题及下级编号',
      scope: 'editor',
      callback: () => {
        this.numberingService?.setSubtreeOverride('unnumbered')
      },
    })

    // Restore subtree
    this.registerCommand({
      id: 'inkchapter.heading.restore-subtree',
      title: '墨章：恢复当前标题及下级继承',
      scope: 'editor',
      callback: () => {
        this.numberingService?.setSubtreeOverride('inherit')
      },
    })

    // Clear all overrides
    this.registerCommand({
      id: 'inkchapter.heading.clear-overrides',
      title: '墨章：清除当前文档所有标题编号覆盖',
      scope: 'editor',
      callback: () => {
        this.numberingService?.clearDocumentOverrides()
        this.tasks.info('已清除当前文档所有标题编号覆盖')
      },
    })

    // ── R08 — number persistence commands ───────────

    this.registerCommand({
      id: 'inkchapter.numbering.write-source',
      title: '墨章：将编号写入源码',
      scope: 'editor',
      callback: () => {
        const service = this.numberingPersistence
        if (!service) { this.tasks.error('墨章：编号持久化服务未初始化'); return }
        this.reportNumberingResult(service.writeNumbersToSource())
      },
    })

    this.registerCommand({
      id: 'inkchapter.numbering.fill-missing',
      title: '墨章：补齐缺失的源码编号',
      scope: 'editor',
      callback: () => {
        const service = this.numberingPersistence
        if (!service) { this.tasks.error('墨章：编号持久化服务未初始化'); return }
        this.reportNumberingResult(service.fillMissingNumbers())
      },
    })

    this.registerCommand({
      id: 'inkchapter.numbering.resync',
      title: '墨章：重新同步全部编号',
      scope: 'editor',
      callback: () => {
        const service = this.numberingPersistence
        if (!service) { this.tasks.error('墨章：编号持久化服务未初始化'); return }
        this.reportNumberingResult(service.resynchronizeAll())
      },
    })

    this.registerCommand({
      id: 'inkchapter.numbering.remove-managed',
      title: '墨章：移除墨章管理的源码编号',
      scope: 'editor',
      callback: () => {
        const service = this.numberingPersistence
        if (!service) { this.tasks.error('墨章：编号持久化服务未初始化'); return }
        this.reportNumberingResult(service.removeManagedNumbers())
      },
    })

    // Explicit manual-number clear — available even when the diagnostic is not
    // present (the same authority + verified transaction as the panel button).
    this.registerCommand({
      id: 'inkchapter.numbering.clear-current-manual-number',
      title: '墨章：清除当前标题的手工编号',
      scope: 'editor',
      callback: () => {
        const selection = window.getSelection()
        const node = selection?.rangeCount ? selection.getRangeAt(0).startContainer : null
        const element = node == null ? null : node instanceof Element ? node : node.parentElement
        const heading = element?.closest('h1, h2, h3, h4, h5, h6') ?? null
        if (!heading) { this.tasks.info('请将光标置于标题中'); return }
        const rawLine = heading.getAttribute('data-line')
        const line = rawLine != null && Number.isInteger(Number(rawLine)) ? Number(rawLine) + 1 : 0
        if (!line) { this.tasks.info('无法定位当前标题的源码行'); return }
        const service = this.numberingPersistence
        if (!service) { this.tasks.error('墨章：编号持久化服务未初始化'); return }
        try {
          this.assertDocumentBinding('clearCurrentHeadingManualNumber')
        } catch {
          this.tasks.error('墨章：当前文档与编辑器不一致，已取消清除。')
          return
        }
        const result = service.clearHeadingManualNumberAtLine(line, heading.textContent ?? '')
        if (result.status === 'APPLIED') {
          this.tasks.info('已清除当前标题的手工编号')
          this.numberingService?.reconcileAfterSourceWrite()
          this.documentUtilities?.requestDiagnosticsRefresh?.('MANUAL_NUMBER_CLEARED')
        } else {
          this.tasks.info(result.detail ?? '当前标题没有可安全清除的编号')
        }
      },
    })

    this.registerCommand({
      id: 'inkchapter.numbering.check-conflicts',
      title: '墨章：检查编号冲突',
      scope: 'editor',
      callback: () => {
        const service = this.numberingPersistence
        if (!service) { this.tasks.error('墨章：编号持久化服务未初始化'); return }
        const report = service.checkConflicts()
        if (!report) { this.tasks.error('墨章：无法读取当前文档'); return }
        console.table(report.issues.map(i => ({
          line: `L${i.line}`,
          code: i.code,
          severity: i.severity,
          message: i.message,
          fix: i.fix,
        })))
        if (report.hasConflict) this.tasks.info(`墨章：${formatNumberingConflictSummary(report)}`)
        else this.tasks.info('墨章：未发现编号冲突')
      },
    })

    this.registerCommand({
      id: 'inkchapter.image.export-portable-copy',
      title: '墨章：导出可移植图片副本',
      scope: 'editor',
      callback: async () => {
        const feedback = this.tasks.begin('导出可移植图片副本')
        try {
          const lease = this.source.lease()
          // The lease key is case-folded; preserve the bound filename for scans and copies.
          const documentPath = readEditorBoundFilePath()
          if (!documentPath || !path.isAbsolute(documentPath)) return feedback.info('墨章：请先保存文档')
          const settings = await this.resolveActiveImageSettings()
          const policy = JSON.stringify(settings)
          const current = () => !this.source.disposed && this.source.isCurrent(lease) && readEditorBoundFilePath() === documentPath &&
            !!this.imageScopeStore?.isReadyForTransfer() && policy === JSON.stringify(this.imageSettingsForEditor())
          if (!current()) return feedback.info('墨章：文档或图库设置已变化，请重新导出')
          const assetRoot = resolveImagePlacement(documentPath, settings)
          if (!assetRoot || settings.placement === 'global') return feedback.info('墨章：请选择项目或文档图库后再导出')
          const projectRoot = settings.placement === 'project' ? settings.projectRoot : path.dirname(documentPath)
          const parent = await pickFolderNative({ description: '选择分享副本的父目录（保留远程链接）' })
          if (!parent) return
          const revalidatePolicy = () => this.refreshImageTransfer(current)
          if (!await revalidatePolicy()) return feedback.info('墨章：文档或图库设置已变化，请重新导出')
          const result = await exportSharePackage({ documentPath, assetRoot, projectRoot,
            outDir: path.join(parent, path.parse(documentPath).name + '-Package'),
            snapshot: { markdown: lease.markdown, current, revalidatePolicy } })
          if (result.ok) feedback.success(`墨章：已导出 ${result.assetsCopied} 张本地图片，远程链接保持原样`)
          else if (result.problems.includes('DOCUMENT_ENCODING_UNSUPPORTED')) feedback.error('墨章：无法无损读取文档，请将副本另存为 UTF-8 后再导出')
          else feedback.error(`墨章：导出未完成，请检查文档是否已保存、图片范围及目标重名：${result.problems[0]}`)
        } catch { feedback.error('墨章：无法确认文档或图库，导出已停止') }
        finally { feedback.close() }
      },
    })

    this.registerCommand({
      id: 'inkchapter.numbering.export-numbered',
      title: '墨章：导出带编号的 Markdown',
      scope: 'editor',
      callback: () => {
        const service = this.objectNumberingPersistence ?? this.numberingPersistence
        if (!service) { this.tasks.error('墨章：编号持久化服务未初始化'); return }
        const feedback = this.tasks.begin('导出带编号的 Markdown')
        try {
          const result = service.exportNumberedMarkdown()
          if (result.ok) feedback.success(`墨章：${result.detail ?? '已导出编号副本'}`)
          else feedback.error(`墨章：${result.detail ?? '导出失败'}`)
        } catch { feedback.error('编号副本导出失败，请检查目标目录') }
      },
    })

    for (const folded of [true, false]) {
      this.registerCommand({
        id: folded ? 'inkchapter.code-block.fold-all' : 'inkchapter.code-block.unfold-all',
        title: folded ? '墨章：折叠全部代码块' : '墨章：展开全部代码块',
        scope: 'editor',
        callback: () => foldCommand(this.actions,folded),
      })
    }

    // ── R10 — object caption / number persistence commands ───────────

    this.registerCommand({
      id: 'inkchapter.object-numbering.write-source',
      title: '墨章：将图表与代码编号写入源码',
      scope: 'editor',
      callback: () => {
        const service = this.objectNumberingPersistence
        if (!service) { this.tasks.error('墨章：对象编号持久化服务未初始化'); return }
        this.reportObjectNumberingResult(service.writeObjectNumbersToSource())
      },
    })

    this.registerCommand({
      id: 'inkchapter.object-numbering.adopt',
      title: '墨章：接管已有图表与代码题注',
      scope: 'editor',
      callback: () => {
        const service = this.objectNumberingPersistence
        if (!service) { this.tasks.error('墨章：对象编号持久化服务未初始化'); return }
        this.reportObjectNumberingResult(service.adoptExistingCaptions())
      },
    })

    this.registerCommand({
      id: 'inkchapter.object-numbering.resync',
      title: '墨章：重新同步图表与代码编号',
      scope: 'editor',
      callback: () => {
        const service = this.objectNumberingPersistence
        if (!service) { this.tasks.error('墨章：对象编号持久化服务未初始化'); return }
        this.reportObjectNumberingResult(service.resynchronizeAll())
      },
    })

    this.registerCommand({
      id: 'inkchapter.object-numbering.remove-managed',
      title: '墨章：移除墨章管理的图表与代码题注',
      scope: 'editor',
      callback: () => {
        const service = this.objectNumberingPersistence
        if (!service) { this.tasks.error('墨章：对象编号持久化服务未初始化'); return }
        this.reportObjectNumberingResult(service.removeManagedCaptions())
      },
    })

    this.registerCommand({
      id: 'inkchapter.object-numbering.check-conflicts',
      title: '墨章：检查图表与代码编号冲突',
      scope: 'editor',
      callback: () => {
        const service = this.objectNumberingPersistence
        if (!service) { this.tasks.error('墨章：对象编号持久化服务未初始化'); return }
        const plan = service.checkConflicts()
        if (!plan) { this.tasks.error('墨章：无法读取当前文档'); return }
        const issues = plan.objects.filter(objectConflict)
        console.table(issues.map(o => ({
          kind: o.kind,
          line: `L${o.captionLine ?? o.startLine}`,
          expected: o.expected?.numberText ?? '',
          actual: o.detectedNumber,
          duplicateCaptions: o.duplicateCaptionLines.length,
        })))
        if (issues.length > 0) this.tasks.info(`墨章：发现 ${issues.length} 个图表与代码编号问题`)
        else this.tasks.info('墨章：未发现图表与代码编号冲突')
      },
    })

    this.registerCommand({
      id: 'inkchapter.object-numbering.export-numbered',
      title: '墨章：导出带全部编号的 Markdown',
      scope: 'editor',
      callback: () => {
        const service = this.objectNumberingPersistence
        if (!service) { this.tasks.error('墨章：对象编号持久化服务未初始化'); return }
        const feedback = this.tasks.begin('导出带编号的 Markdown')
        try {
          const result = service.exportNumberedMarkdown()
          if (result.ok) feedback.success(`墨章：${result.detail ?? '已导出带编号副本'}`)
          else feedback.error(`墨章：${result.detail ?? '导出失败'}`)
        } catch { feedback.error('编号副本导出失败，请检查目标目录') }
      },
    })

    // Plugin-owned DOCX export: resolve Pandoc explicitly instead of relying on
    // the host Typora process PATH (Typora does not bundle Pandoc).
    this.registerCommand({
      id: 'inkchapter.object-numbering.export-docx',
      title: '墨章：导出带编号的 Word (.docx)',
      scope: 'editor',
      callback: () => this.exportNumberedDocx(),
    })

    // ── Outline numbering commands ─────────────────

    // Diagnostic probe
    this.registerCommand({
      id: 'inkchapter.outline.probe',
      title: '墨章：诊断大纲编号',
      scope: 'editor',
      callback: () => {
        this.numberingService?.runOutlineProbe((log: string) => {
          console.log(log)
        })
        this.tasks.info('大纲探针已运行，请查看左侧大纲前三项是否显示 [墨章探针N]')
      },
    })

    // Full DOM diagnostic dump
    this.registerCommand({
      id: 'inkchapter.outline.dump-dom',
      title: '墨章：导出大纲DOM诊断',
      scope: 'editor',
      callback: () => {
        this.numberingService?.dumpOutlineDOM()
        this.tasks.info('大纲DOM诊断已输出到控制台，请打开开发者工具查看')
      },
    })

    // Manual outline sync
    this.registerCommand({
      id: 'inkchapter.outline.sync',
      title: '墨章：立即同步大纲编号',
      scope: 'editor',
      callback: () => {
        const result = this.numberingService?.manualOutlineSync((log: string) => {
          isRuntimeAuditConsoleRequested() && console.log('[InkChapter:outline-sync]', log)
        })
        if (result) {
          const msg = [
            `rootFound=${result.rootFound}`,
            `bodyHeadings=${result.bodyHeadingCount}`,
            `outlineItems=${result.outlineItemCount}`,
            `matched=${result.matchedCount}`,
            `byIndex=${result.matchedByIdx}`,
            `applied=${result.attributeApplied}`,
            `unmatched=${result.unmatchedCount}`,
          ].join(', ')
          this.tasks.info(`大纲同步: ${msg}`)
          isRuntimeAuditConsoleRequested() && console.log('[InkChapter:outline-sync]', msg)
        } else {
          this.tasks.info('大纲同步失败：未找到大纲根节点')
        }
      },
    })

    // ── Runtime audit commands ────────────────
    this.registerCommand({
      id: 'inkchapter.audit.copy',
      title: '墨章：复制运行时诊断日志',
      scope: 'global',
      callback: () => {
        copyAuditEventsToClipboard()
        this.tasks.info('诊断日志已复制到剪贴板或输出到控制台')
      },
    })
    this.registerCommand({
      id: 'inkchapter.audit.clear',
      title: '墨章：清空运行时诊断日志',
      scope: 'global',
      callback: () => {
        clearRuntimeAudit()
        this.tasks.info('诊断日志已清空')
      },
    })
    this.registerCommand({
      id: 'inkchapter.audit.snapshot',
      title: '墨章：输出当前标题编号快照',
      scope: 'editor',
      callback: () => {
        const json = getAuditEventsJSON()
        console.log('[InkChapter Snapshot]', json)
        this.tasks.info(`快照已输出到控制台（${JSON.parse(json).length} 条事件）`)
      },
    })

    // ── Runtime load verification ────────────────
    try {
      const pluginRoot = this.manifest.dir ?? ''
      if (pluginRoot) {
        const mainJsPath = path.join(pluginRoot, 'main.js')
        const manifestPath = path.join(pluginRoot, 'manifest.json')
        const mainJsContent = fs.readFileSync(mainJsPath)
        const hash = crypto.createHash('sha256').update(new Uint8Array(mainJsContent)).digest('hex').toUpperCase()

        // Write to {vault}/.typora/inkchapter-runtime-load.json
        const runtimeLoadPath = path.join(pluginRoot, '..', '..', 'inkchapter-runtime-load.json')
        const resources: Record<string, string> = {}
        const visit = (name: string) => {
          const file = path.join(pluginRoot, name)
          const stat = fs.lstatSync(file)
          if (stat.isDirectory()) {
            for (const entry of fs.readdirSync(file).sort()) visit(name + '/' + entry)
          } else if (stat.isFile()) {
            resources[name] = crypto.createHash('sha256').update(new Uint8Array(fs.readFileSync(file))).digest('hex').toUpperCase()
          }
        }
        for (const name of ['main.js','style.css','upload-cli.cjs','manifest.json','locales']) {
          try { visit(name) } catch { resources[name] = 'UNAVAILABLE' }
        }
        const runtimeLoad = {
          resources,
          pluginId: this.manifest.id,
          pluginName: this.manifest.name,
          buildMarker: INKCHAPTER_BUILD_ID,
          runtimeGateRevision: RUNTIME_GATE_REVISION,
          loadedAt: new Date().toISOString(),
          pluginRoot,
          mainJsPath,
          mainJsSha256: hash,
          manifestPath,
          // Framework-reported install position: 'global' (user-level) or 'vault'
          // (a local `.typora/plugins` copy). This is the AUTHORITATIVE per-window
          // load source — the same id can be installed in both roots, and only
          // this field (plus pluginRoot) tells them apart without path guessing.
          loadSource: this.manifest.postion ?? 'unknown',
          initializationCount: inkchapterRendererInitializationCount,
          ribbonInjected: !!document.querySelector('.typ-ribbon'),
          ribbonEnableClass: document.body.classList.contains('typ-ribbon--enable'),
          sidebarStructure: {
            hasInfoPanelTabWrapper: !!document.querySelector('#typora-sidebar .info-panel-tab-wrapper'),
            hasInfoPanelTabFile: !!document.querySelector('#info-panel-tab-file'),
            hasInfoPanelTabSearch: !!document.querySelector('#info-panel-tab-search-back'),
            hasInfoPanelTabOutline: !!document.querySelector('#info-panel-tab-outline'),
            sidebarClasses: document.getElementById('typora-sidebar')?.className ?? 'N/A',
          },
        }
        fs.writeFileSync(runtimeLoadPath, JSON.stringify(runtimeLoad, null, 2), 'utf8')
        // R157 — per-window receipt. The global file above is overwritten by the
        // last renderer; this one keeps EVERY window's real build/style identity.
        try {
          const windowRuntimeDir = path.join(pluginRoot, '..', '..', 'window-runtime')
          fs.mkdirSync(windowRuntimeDir, { recursive: true })
          fs.writeFileSync(
            path.join(windowRuntimeDir, `${inkchapterRendererId}.json`),
            JSON.stringify({
              schema: 'inkchapter.window-runtime/v1',
              rendererId: inkchapterRendererId,
              documentTitle: document.title,
              href: location.href,
              windowName: typeof window.name === 'string' ? window.name : null,
              activeFilePath: resolveActiveDocumentPath(this.app.workspace.activeFile),
              ...runtimeLoad,
            }, null, 2),
            'utf8',
          )
          // Bounded retention: one receipt per renderer accumulates forever.
          pruneWindowReceipts(windowRuntimeDir)
        } catch { /* observability only */ }
        // ENTER→BLANK ECHO GUARD (plan ②) — publish the evidence directory so the
        // targeted DOM-write call-stack tracer can persist its DIRECT evidence to
        // disk (the console audits cannot be read from outside the app).
        try {
          (globalThis as unknown as { __INKCHAPTER_EVIDENCE_DIR?: string }).__INKCHAPTER_EVIDENCE_DIR
            = path.join(pluginRoot, '..', '..')
        } catch { /* forensics only */ }
        isRuntimeAuditConsoleRequested() && console.log('[InkChapter] runtime-load.json written:', runtimeLoadPath)
      }
    } catch (e) {
      console.error('[InkChapter] Failed to write runtime-load.json:', e)
    }

    // ── R59: Runtime Banner ─────────────────────────────────────────
    const activeDoc = this.app.workspace.activeFile ?? 'unknown'
    // R58.6.3: PLUGIN-RUNTIME-ARTIFACT — resolve from vault root, NOT __dirname
    const { existsSync } = require('fs') as typeof import('fs')
    const targetVault = vaultRoot ?? ''
    const pluginDistPath = targetVault
      ? path.join(targetVault, '.typora', 'plugins', 'dist', 'main.js')
      : ''
    // R58.7 Phase A: project path derived from vault root (not __dirname which points to deployed vault)
    const projectDistPath = targetVault
      ? path.resolve(targetVault, '..', '..', 'dist', 'main.js')
      : path.resolve(__dirname, '..', '..', '..', '..', '..', 'dist', 'main.js')
    
    let pluginArtifactPath: string
    if (pluginDistPath && existsSync(pluginDistPath)) {
      pluginArtifactPath = pluginDistPath
    } else if (existsSync(projectDistPath)) {
      pluginArtifactPath = projectDistPath
    } else {
      pluginArtifactPath = path.resolve(__dirname, 'main.js')
    }
    const pluginExists = existsSync(pluginArtifactPath)
    
    const pluginMainSha256 = (() => {
      try {
        const shaPath = existsSync(projectDistPath) ? projectDistPath : (existsSync(pluginDistPath) ? pluginDistPath : pluginArtifactPath)
        if (existsSync(shaPath)) {
          const data = require('fs').readFileSync(shaPath, 'utf-8') as string
          return crypto.createHash('sha256').update(data).digest('hex').toUpperCase()
        }
        return 'unknown'
      } catch { return 'unknown' }
    })()

    // ── R58.6.7: Project source SHA256 ──
    const projectMainPath = projectDistPath
    const projectMainExists = existsSync(projectMainPath)
    const projectMainSha256 = (() => {
      try {
        if (existsSync(projectMainPath)) {
          const data = require('fs').readFileSync(projectMainPath, 'utf-8') as string
          return crypto.createHash('sha256').update(data).digest('hex').toUpperCase()
        }
        return 'unknown'
      } catch { return 'unknown' }
    })()
    const shaMatch = pluginMainSha256 !== 'unknown' && projectMainSha256 !== 'unknown'
      ? pluginMainSha256 === projectMainSha256
      : null

    // ── R58.6.7: Style SHA256 ──
    const stylePath = targetVault
      ? path.resolve(targetVault, '..', '..', 'dist', 'style.css')
      : path.resolve(__dirname, '..', '..', '..', '..', '..', 'dist', 'style.css')
    const styleSha256 = (() => {
      try {
        if (existsSync(stylePath)) {
          const data = require('fs').readFileSync(stylePath, 'utf-8') as string
          return crypto.createHash('sha256').update(data).digest('hex').toUpperCase()
        }
        return 'unknown'
      } catch { return 'unknown' }
    })()
    
    // Initialization count (starts at 1 for fresh restart)
    const initCount = 1
    if (isRuntimeAuditConsoleRequested()) {
      console.log('================================================')
      console.log('InkChapter Runtime')
      console.log(`Business Build: ${INKCHAPTER_BUILD_ID}`)
      console.log(`Runtime Gate Revision: ${RUNTIME_GATE_REVISION}`)
      console.log(`Plugin Artifact Path: ${pluginArtifactPath}`)
      console.log(`Plugin SHA256: ${pluginMainSha256}`)
      console.log(`Project SHA256: ${projectMainSha256}`)
      console.log(`SHA Match: ${shaMatch}`)
      console.log(`Style SHA256: ${styleSha256}`)
      console.log(`Active Doc: ${activeDoc}`)
      console.log(`Initialization Count: ${initCount}`)
      console.log('================================================')
    }

    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] PLUGIN-RUNTIME-ARTIFACT: ` +
      `pluginMainPath=${pluginArtifactPath} ` +
      `exists=${pluginExists} ` +
      `pluginMainSha256=${pluginMainSha256} ` +
      `buildId=${INKCHAPTER_BUILD_ID}`,
    )
    isRuntimeAuditConsoleRequested() && console.info(
      `[InkChapter] INKCHAPTER-INITIALIZATION: ` +
      `buildId=${INKCHAPTER_BUILD_ID} ` +
      `initializationCount=${initCount} ` +
      `sessionId=${sessionId} ` +
      `timestamp=${new Date().toISOString()}`,
    )
    // R58.6.7: RUNTIME-IDENTITY-FINAL — complete identity snapshot
    emitRuntimeAudit('RUNTIME-IDENTITY-FINAL', {
      reason: 'plugin-onload',
      vaultRoot: vaultRoot ?? 'unknown',
      activeDoc,
      pluginMainPath: pluginArtifactPath,
      pluginMainExists: pluginExists,
      pluginMainSha256,
      projectMainPath,
      projectMainExists,
      projectMainSha256,
      shaMatch,
      stylePath,
      styleSha256,
      buildId: INKCHAPTER_BUILD_ID,
      initializationCount: initCount,
      sessionId,
    })

    // Unified Diagnostics Domain V1 §6/§16/§37 — the identity result is a
    // RUNTIME-domain concern (deployment / plugin state). It is collected into
    // the runtime integrity report and NEVER becomes a user document problem.
    // §6 — the DEPLOYED artifact's own SHA (the legacy `pluginMainSha256` above
    // prefers the project build, so it cannot see a stale deployment).
    const deployedMainSha256 = (() => {
      try {
        if (pluginExists) {
          const data = require('fs').readFileSync(pluginArtifactPath, 'utf-8') as string
          return crypto.createHash('sha256').update(data).digest('hex').toUpperCase()
        }
        return 'unknown'
      } catch { return 'unknown' }
    })()
    const runtimeIntegrity = refreshRuntimeIntegrity(runtimeIntegrityFindingsFromIdentity({
      pluginMainExists: pluginExists,
      pluginMainSha256,
      projectMainExists,
      projectMainSha256,
      shaMatch,
      deployedMainExists: pluginExists,
      deployedMainSha256,
      buildId: INKCHAPTER_BUILD_ID,
      initializationCount: initCount,
    }))
    console.info(
      `[InkChapter] [DIAGNOSTIC][RUNTIME] ` +
      `decision=${runtimeIntegrity.decision} ` +
      `total=${runtimeIntegrity.total} ` +
      `fail=${runtimeIntegrity.failCount} ` +
      `degraded=${runtimeIntegrity.degradedCount} ` +
      `pending=${runtimeIntegrity.pendingCount}`,
    )

    console.log('[InkChapter] INKCHAPTER-BOOT-ONLOAD-SUCCESS')
    console.log('[InkChapter] 插件已加载')
  }

  onunload() {
    this.source.dispose()
    this.hints?.dispose(); this.hints = undefined
    dismissDialog(); bindForeground()
    this.cancelDiagnosticRefresh()
    if (this.imageScopeTimer !== undefined) clearTimeout(this.imageScopeTimer)
    this.imageScopeTimer = undefined
    this.imageUploadController?.abort()
    this.imageDownloadController?.abort()
    this.imageDownloadController = undefined
    // Each disposer is isolated: one throwing service must not abort the rest
    // (in particular the forensic sink flush at the end).
    const safely = (step: string, fn: () => void): void => {
      try {
        fn()
      } catch (error) {
        console.error(`[InkChapter] UNLOAD-STEP-FAILED: step=${step} error=${String(error)}`)
      }
    }
    safely('file-tree-drag', () => {
      if (this.fileTreeDragAdapter) {
        this.fileTreeDragAdapter.dispose()
        this.fileTreeDragAdapter = undefined
      }
    })
    this.navigationFiles = undefined
    this.fileCopyService = undefined
    this.nativeDragBridge = undefined
    safely('tab-close-visibility', () => {
      if (this.tabCloseVisibility) {
        this.tabCloseVisibility.dispose()
        this.tabCloseVisibility = undefined
      }
    })
    safely('doc-view-menu', () => {
      if (this.docViewMenu) {
        this.docViewMenu.dispose()
        this.docViewMenu = undefined
      }
    })
    safely('document-utilities', () => {
      if (this.documentUtilities) {
        this.documentUtilities.dispose()
        this.documentUtilities = undefined
      }
    })
    safely('numbering-service', () => {
      if (this.numberingService) {
        this.numberingService.dispose()
        this.numberingService = undefined
      }
    })
    safely('caption-context-menu', () => {
      if (this.captionContextMenu) {
        this.captionContextMenu.dispose()
        this.captionContextMenu = undefined
      }
    })
    safely('caption-service', () => {
      if (this.captionService) {
        this.captionService.dispose()
        this.captionService = undefined
      }
    })
    safely('image-context-menu-download', () => {
      if (this.imageContextMenuDownload) {
        this.imageContextMenuDownload.dispose()
        this.imageContextMenuDownload = undefined
      }
    })
    safely('image-asset-service', () => {
      if (this.imageAssetService) {
        this.imageAssetService.dispose()
        this.imageAssetService = undefined
      }
    })
    safely('forensic-sink', () => shutdownForensicSink())
    console.log('[InkChapter] 插件已卸载')
  }
}
