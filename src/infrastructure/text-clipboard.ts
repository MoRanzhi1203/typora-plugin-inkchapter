export interface TyporaCodeMirrorLike {
  getValue(): string
}

export interface TyporaEditorLike {
  fences?: { queue?: Record<string, TyporaCodeMirrorLike | undefined> }
  UserOp?: {
    setClipboard?: (
      html: string | null,
      markhtml: string | null,
      text: string,
      shouldClear?: boolean,
    ) => void
  }
}

export interface NavigatorClipboardLike {
  writeText?(text: string): Promise<void>
  write?(items: unknown[]): Promise<void>
}

export type ClipboardFailureReason =
  | 'NO_CODE_MIRROR_INSTANCE'
  | 'NO_MARKDOWN_SOURCE'
  | 'CLIPBOARD_UNAVAILABLE'
  | 'CLIPBOARD_WRITE_FAILED'
  | 'CLIPBOARD_VERIFY_FAILED'
  | 'IMAGE_ELEMENT_MISSING'
  | 'IMAGE_NOT_LOADED'
  | 'RESOURCE_UNRESOLVED'
  | 'REMOTE_FETCH_FAILED'
  | 'IMAGE_DECODE_FAILED'
  | 'CANVAS_TAINTED'
  | 'CANVAS_UNAVAILABLE'
  | 'CLIPBOARD_ITEM_UNAVAILABLE'
  | 'UNKNOWN_ERROR'

export interface TextCopyResult {
  ok: boolean
  /** 是否经过真实回读校验。 */
  verified: boolean
  reason: ClipboardFailureReason | null
}

export interface TextClipboardDeps {
  getEditor: () => TyporaEditorLike | null
  getElectron: () => { clipboard?: { readText(): string } } | null
  getNavigatorClipboard?: () => NavigatorClipboardLike | null
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

/**
 * 回读比较：Windows 剪贴板常常在文本末尾追加一个系统换行，
 * 这属于平台规范化，不构成内容差异。除此之外必须逐字符相同。
 */
function clipboardTextMatches(readBack: string, written: string): boolean {
  const a = normalizeNewlines(readBack)
  const b = normalizeNewlines(written)
  return a === b || a === `${b}\n`
}

// ── 代码源文本 ──────────────────────────────────────────────────────────

/**
 * 读取规范围栏的真实源文本。
 * 只使用 `editor.fences.queue[cid].getValue()`；没有实例时返回 null，
 * 由调用方回退到 Markdown 围栏解析（绝不使用渲染 DOM 的 innerText）。
 */
export function readCodeSourceFromCodeMirror(
  fence: HTMLElement,
  editor: TyporaEditorLike | null,
): string | null {
  const cid = fence.getAttribute?.('cid') ?? ''
  if (!cid || !editor?.fences?.queue) return null
  const cm = editor.fences.queue[cid]
  if (!cm || typeof cm.getValue !== 'function') return null
  try {
    return cm.getValue()
  } catch {
    return null
  }
}

// ── 文本写入 ────────────────────────────────────────────────────────────

/** 写入纯文本；成功必须来自真实写调用（必要时回读校验）。 */
export async function writePlainText(
  text: string,
  deps: TextClipboardDeps,
): Promise<TextCopyResult> {
  const editor = deps.getEditor()
  const electron = deps.getElectron()

  // 1) Typora 官方通道（与编辑器复制一致）。
  let wrote = false
  try {
    const setClipboard = editor?.UserOp?.setClipboard
    if (typeof setClipboard === 'function') {
      setClipboard.call(editor?.UserOp, null, null, text, true)
      wrote = true
    }
  } catch {
    wrote = false
  }

  // 2) 浏览器通道（返回真实 Promise 结果）。
  if (!wrote) {
    const clipboard = deps.getNavigatorClipboard?.() ?? readNavigatorClipboard()
    try {
      if (!clipboard?.writeText) {
        return { ok: false, verified: false, reason: 'CLIPBOARD_UNAVAILABLE' }
      }
      await clipboard.writeText(text)
      wrote = true
    } catch {
      return { ok: false, verified: false, reason: 'CLIPBOARD_WRITE_FAILED' }
    }
  }

  // 3) 回读校验（Electron 可用时）；Windows 剪贴板会把 \n 规范化为 \r\n，
  //    且首次写入后立即回读可能仍是旧内容 → 有界轮询（最多 150ms）。
  try {
    const readText = electron?.clipboard?.readText
    if (typeof readText === 'function') {
      for (let attempt = 0; attempt < 6; attempt++) {
        const readBack = readText.call(electron?.clipboard)
        if (typeof readBack !== 'string') break
        if (clipboardTextMatches(readBack, text)) {
          return { ok: true, verified: true, reason: null }
        }
        if (attempt < 5) {
          await new Promise<void>((resolve) => { setTimeout(resolve, 25) })
        }
      }
      return { ok: false, verified: true, reason: 'CLIPBOARD_VERIFY_FAILED' }
    }
  } catch {
    // 回读失败不改变写入结论，只标记未校验。
  }
  return { ok: wrote, verified: false, reason: wrote ? null : 'CLIPBOARD_WRITE_FAILED' }
}

export function readNavigatorClipboard(): NavigatorClipboardLike | null {
  try {
    const nav = (globalThis as { navigator?: { clipboard?: NavigatorClipboardLike } }).navigator
    return nav?.clipboard ?? null
  } catch {
    return null
  }
}

/** Electron is optional; writePlainText reports unverified writes as such. */
export function readClipboardHost(): ReturnType<TextClipboardDeps['getElectron']> {
  const host = globalThis as { reqnode?: (name: string) => ReturnType<TextClipboardDeps['getElectron']> }
  try { return host.reqnode?.('electron') ?? null } catch { return null }
}
