import { bindOutlineMenu } from '../heading-numbering/outline-toolbar-controller'
import type { SourceLease } from '../infrastructure/document-source-transaction'
import { TocNumberingController, type TocHeadingTarget } from '../navigation/toc-numbering-controller'
import { startTocNavigation, type TocNavigationSettings } from '../navigation/toc-numbering-lifecycle'
import { planTocInsertion } from '../navigation/insert-toc'

export interface NavigationHost {
  readSettings(): TocNavigationSettings | undefined
  documentKey(): string | null
  onDocumentChange(listener: () => void): void
  onSettingsChange(listener: (value: TocNavigationSettings | undefined) => void): void
  onHeadingLabels?(listener: (targets: readonly TocHeadingTarget[]) => void): void
  register(dispose: () => void): void
}

/** Existing native TOC projection belongs to both headings and navigation.
 * No dependency on a heading controller, gallery, export or diagnostics. */
export function activateNativeToc(host: NavigationHost): void {
  startTocNavigation({
    ...host, controller: new TocNumberingController(() => document.getElementById('write')),
    initialSettings: host.readSettings(),
  })
}

export function activateOutlineFolding(ready: () => boolean, host: Pick<NavigationHost, 'onDocumentChange' | 'register'>): void {
  const menu = bindOutlineMenu(document, 'folding', ready)
  host.register(menu.dispose)
  host.onDocumentChange(menu.documentChanged)
}

export function insertTocCommand(host: {
  read(): SourceLease
  commit(lease: SourceLease, next: string): void
  info(message: string): void
  warning(message: string): void
}) {
  return {
    id: 'inkchapter.navigation.insert-toc', title: '墨章：在文档标题后插入正文目录', scope: 'editor' as const,
    callback: () => {
      try {
        const lease = host.read()
        const next = planTocInsertion(lease.markdown)
        if (next === null) { host.info('已有正文目录或文档头未闭合，未插入目录。'); return }
        host.commit(lease, next)
      } catch (error) {
        console.warn('[InkChapter] TOC insertion refused', error instanceof Error ? error.name : 'unknown')
        host.warning('无法安全插入目录，请检查文档状态、编辑锁和外部修改。')
      }
    },
  }
}
