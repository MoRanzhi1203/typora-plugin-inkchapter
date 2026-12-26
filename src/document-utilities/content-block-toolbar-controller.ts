import { CodeFenceToolbar, type CodeFenceOptions } from './code-fence-toolbar'
import { ImageToolbar, type ImageToolbarOptions } from './image-toolbar'

export { CONTENT_TOOLBAR_CLASS, CONTENT_TOOLBAR_ATTR, type ContentBlockToolbarCopyResult } from './toolbar-controls'
export {
  CODE_FOLD_CLASS, CODE_FOLD_ATTR, CODE_FOLD_SUMMARY_ATTR, CODE_LANGBAR_ATTR, CODE_FOLD_PREVIEW_ATTR,
  CODE_FOLD_CONTROL_ATTR, CODE_FOLD_HEIGHT_VAR, CODE_FOLD_DIAG_ATTR, type CodeDiagnosticMark,
} from './code-fence-toolbar'
export {
  IMAGE_ANCHOR_CLASS, IMAGE_SELECTED_CLASS, IMAGE_BAR_VISIBLE_ATTR, imageCopyFailureText, isImageLoadFailed,
  type ContentBlockToolbarImageAssetActions, type ImageAssetMenuDestination,
} from './image-toolbar'

export type ContentBlockToolbarActions = CodeFenceOptions['actions'] & ImageToolbarOptions['actions']
export type ContentBlockToolbarOptions = CodeFenceOptions & ImageToolbarOptions

/** Full installation: the editor overlay still owns one geometry pass for both surfaces. */
export class ContentBlockToolbarController {
  private readonly code: CodeFenceToolbar
  private readonly image: ImageToolbar

  constructor(root: HTMLElement, options: ContentBlockToolbarOptions) {
    this.code = new CodeFenceToolbar(root, options)
    this.image = new ImageToolbar(root, options)
  }

  mount(): void { this.image.mount(); this.code.mount() }
  dispose(): void { try { this.image.dispose() } finally { this.code.dispose() } }
  resetForDocument(reason: string): void { this.image.resetForDocument(); this.code.resetForDocument(reason) }
  rebindEditorSurface(): void { this.image.rebindEditorSurface(); this.code.rebindEditorSurface() }
  syncGeometry(): void { this.code.syncGeometry(); this.image.syncGeometry() }
  onEditorScroll(): void { this.image.onEditorScroll(); this.code.onEditorScroll() }
  isVisible(): boolean { return this.image.isVisible() || this.code.isVisible() }
  getActiveKey(): string | null { return this.image.getActiveKey() ?? this.code.getActiveKey() }
  captureObjectEditFolds() { return this.code.captureObjectEditFolds() }
  foldState() { return this.code.foldState() }
  codeBlock(index: number) { return this.code.codeBlock(index) }
  setCodeFolded(index: number, fence: HTMLElement, folded: boolean) { return this.code.setCodeFolded(index,fence,folded) }
  getFoldKeys(): string[] { return this.code.getFoldKeys() }
  setAllCodeFolded(folded: boolean): void { this.code.setAllCodeFolded(folded) }
  refreshDiagnosticMarks(): void { this.code.refreshDiagnosticMarks() }
  expandFoldedBlockForLocate(element: HTMLElement): boolean { return this.code.expandFoldedBlockForLocate(element) }
  openImageEditor(img: HTMLImageElement, caption?: HTMLElement): void { this.image.openImageEditor(img, caption) }
  dropImageBar(): void { this.image.dropImageBar() }
}
