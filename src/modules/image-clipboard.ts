import { editor } from 'typora'
import { createContentBlockClipboard, type ElectronLike } from '../infrastructure/content-block-clipboard'
import {
  isAnimatedGif,
  planImageCopy,
  resolveImageResource,
} from '../image-management/content-block-image-resource'

export function imageClipboard(activeFile: () => string | null) {
  return createContentBlockClipboard({
    getEditor: () => editor,
    getElectron: () => {
      const globalScope = globalThis as { reqnode?: unknown }
      if (typeof globalScope.reqnode !== 'function') return null
      try {
        return (globalScope.reqnode as (id: string) => unknown)('electron') as ElectronLike
      } catch {
        return null
      }
    },
    getActiveFilePath: activeFile,
    resolveImageResource,
    planImageCopy,
    isAnimatedGif,
  })
}
