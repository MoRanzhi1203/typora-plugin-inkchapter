/**
 * Typora 内部操作适配器
 *
 * 所有对 Typora DOM 和内部 API 的直接访问必须集中在本文件中，
 * 业务模块不得直接散布 DOM 选择器或 Typora 内部调用。
 */

/** Bind only the current renderer's native Markdown opener. Callers verify the resulting binding. */
export function markdownOpener(editor:unknown) {
  const library = (editor as { library?:{ openFile?:(file:string) => unknown } })?.library
  const open = library?.openFile
  if (library && typeof open === 'function') return (file:string) => open.call(library,file)
}

/** Native Save As already has its bytes on disk here. The normal library opener
 * may autosave the outgoing draft; the host loader only binds the verified copy.
 * Never use this for an arbitrary open, a bundle, or while another save is active. */
export function verifiedCopyLoader(host:unknown) {
  const file = host as { loadFile?:(name:string,switching:boolean)=>unknown; isNode?:boolean; isWin?:boolean;
    isTextBundle?:()=>boolean; isFileLoading?:()=>unknown; inSavingProcess?:boolean; _onFileSwitching?:boolean; _onInitParse?:boolean;
    editor?:{library?:{_onSwitchDocumentTarget?:unknown}};
    bundle?:{ filePath?:string;unsupported?:boolean;originalPath?:string } }
  const load = file?.loadFile
  if (typeof load!=='function' || !file.isNode || !file.isWin || !file.bundle?.filePath || file.bundle.unsupported ||
      file.bundle.originalPath || file.inSavingProcess || file._onFileSwitching || file._onInitParse || !file.editor?.library ||
      file.editor.library._onSwitchDocumentTarget || file.isTextBundle?.()!==false || typeof file.isFileLoading!=='function') return
  // In 1.6.7 the idle expression returns the library's unset switch target.
  const loading = file.isFileLoading()
  if (loading!==false && loading!=null) return
  return (target:string)=>load.call(file,target,true)
}

/** 已插入但尚未挂载 CodeMirror 的代码块。 */
const PENDING_FENCE_SELECTOR = 'pre.md-fences.mock-cm'

/**
 * Typora 1.6.7 的真实撤销栈形状（来源：`<TYPORA_HOME>\resources\appsrc\window\frame.js`）。
 *
 * - `File.editor.undo` 是 UndoManager 实例，`undo()` / `redo()` 是它的原型方法，
 *   也是 Edit→Undo/Redo 与 Ctrl+Z / Ctrl+Y 最终调用的同一入口；
 * - `undo.UndoManager.commandStack` 是注册过的命令栈（`File.reloadContent` 会
 *   注册一条 tag 为 `reload` 的命令），`index` 为当前游标。
 *
 * 这些访问只用于验收/证据读取，不改写文档。
 */
export interface TyporaUndoApi {
  undo?: {
    undo?: (event?: unknown) => unknown
    redo?: (event?: unknown) => unknown
    /** UndoManager internals (shape differs between 1.6.x builds). */
    commandStack?: unknown[]
    index?: number
    UndoManager?: { commandStack?: unknown[]; index?: number }
    /** Documented-by-code snapshot accessor on the SAME instance. */
    storeToJson?: () => { index?: number; commandStackJson?: string }
  }
}

export interface TyporaUndoResult {
  ok: boolean
  reason?: string
}

function invokeUndoEntry(
  api: TyporaUndoApi | null | undefined,
  entry: 'undo' | 'redo',
): TyporaUndoResult {
  const fn = api?.undo?.[entry]
  if (typeof fn !== 'function') return { ok: false, reason: 'UNDO_API_UNAVAILABLE' }
  try {
    fn.call(api?.undo, undefined)
    return { ok: true }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'UNDO_THREW' }
  }
}


/** Preserve an existing editor caret only when the original block and text can be
 * identified unambiguously after a native reload. Never focus a different tab. */
export function captureEditorView() {
  const root = document.getElementById('write'), selection = document.getSelection()
  const node = selection?.anchorNode, pos = selection?.anchorOffset
  if (!root || !root.contains(document.activeElement) || !node || !root.contains(node) || !selection?.isCollapsed ||
      node.nodeType !== Node.TEXT_NODE || pos === undefined) return
  const block = node.parentElement?.closest('[cid]'), scroller = root.closest('content')
  if (!block || !root.contains(block)) return
  const index = Array.from(root.querySelectorAll('[cid]')).indexOf(block)
  const text = block.textContent, value = node.nodeValue, tag = block.tagName, scroll = scroller?.scrollTop
  return () => {
    if (!root.isConnected || !document.hasFocus() || document.hidden || document.querySelector('dialog[open]')) return
    if (document.activeElement !== document.body && !root.contains(document.activeElement)) return
    const live = root.querySelectorAll('[cid]')[index]
    if (!live || live.tagName !== tag || live.textContent !== text) return
    const walker = document.createTreeWalker(live, NodeFilter.SHOW_TEXT)
    let target: Node | undefined
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (t.nodeValue !== value) continue
      if (target) return
      target = t
    }
    if (!target || !target.isConnected) return
    root.focus({ preventScroll: true })
    document.getSelection()?.collapse(target, pos)
    if (scroller && scroll != null) scroller.scrollTop = scroll
  }
}

/** Typora 1.6.7 stores blocks in reload commands, but finalNewline is a
 * separate native option. Bind its two values to this exact reload only. */
export function captureReloadOptions(file: { finalNewline?: boolean }, api: TyporaUndoApi) {
  const manager = api.undo as { lastRegisteredOperationCommand?(): {
    tag?: string; undo: ({ type: string } | null)[]; redo: ({ type: string } | null)[]
  } | null } | undefined
  if (typeof manager?.lastRegisteredOperationCommand !== 'function' || typeof file.finalNewline !== 'boolean') {
    throw Error('SOURCE_WRITE_DENIED')
  }
  const previous = manager.lastRegisteredOperationCommand(), before = file.finalNewline
  return () => {
    const command = manager.lastRegisteredOperationCommand?.()
    if (!command || command === previous || command.tag !== 'reload' || !command.undo.some(c => c?.type === 'reload') ||
        !command.redo.some(c => c?.type === 'reload')) throw Error('SOURCE_READBACK_FAILED')
    const after = file.finalNewline
    if (before === after) return command
    const option = (value: boolean) => ({ type: 'option', option: 'finalNewline', value })
    if (typeof after !== 'boolean') throw Error('SOURCE_READBACK_FAILED')
    command.undo.push(option(before))
    command.redo.unshift(option(after))
    return command
  }
}

/** Only live object identities can witness a reload. Serialized snapshots are insufficient. */
export function nativeCursor(api: TyporaUndoApi) {
  const manager = api.undo
  if (!manager?.undo || !manager.redo) return
  const cursor = Array.isArray(manager.commandStack) ? manager : manager.UndoManager
  const stack = cursor?.commandStack, index = cursor?.index
  if (!Array.isArray(stack) || typeof index !== 'number' || !Number.isSafeInteger(index) || index < -1 || index >= stack.length) return
  return { manager, stack, index }
}

/** Guard only witnessed reloads. Unrelated native edits keep their synchronous return value. */
export function guardReloadRedo(api: TyporaUndoApi, warn: () => void) {
  type Check = (current: () => boolean) => Promise<boolean>
  const checks = new WeakMap<object,Check>()
  const manager = api.undo, original = manager?.redo
  if (!manager || !original || !nativeCursor(api)) throw Error('SOURCE_WRITE_DENIED')
  const own = Object.prototype.hasOwnProperty.call(manager,'redo')
  let pending = false
  const redo = function(this:typeof manager, event?:unknown) {
    const cursor = nativeCursor(api), command = cursor?.stack[cursor.index+1] as object | undefined
    const check = command && checks.get(command)
    if (!check || !cursor) return original.call(this,event)
    if (pending) return
    pending = true
    const current = () => {
      const next = nativeCursor(api)
      return manager.redo === redo && next?.manager === manager && next.stack === cursor.stack &&
        next.index === cursor.index && next.stack[next.index+1] === command
    }
    void check(current).then(ok => {
      if (ok && current()) original.call(manager,event)
      else if (current()) warn()
    }).catch(() => { if (current()) warn() }).finally(() => { pending = false })
  }
  manager.redo = redo
  return {
    commit(write:()=>void, check:Check) {
      const before = nativeCursor(api)
      if (!before || before.manager !== manager || manager.redo !== redo) throw Error('SOURCE_WRITE_DENIED')
      const previous = before.stack[before.index+1]
      write()
      const after = nativeCursor(api), command = after?.stack[after.index] as {tag?:string} | undefined
      if (after?.manager === manager && command?.tag === 'reload' && command !== previous && after.index === after.stack.length-1)
        checks.set(command,check)
    },
    dispose() {
      if (manager.redo !== redo) return
      if (own) manager.redo = original
      else delete manager.redo
    },
  }
}

/** A failed synchronous reload may already have landed. Only undo that one
 * new native reload, never a previous command, intervening edit or old redo. */
export function captureReloadRollback(api: TyporaUndoApi) {
  const before = nativeCursor(api)
  if (!before) return
  const redo = before.stack[before.index + 1]
  return () => {
    const now = nativeCursor(api)
    if (!now || now.manager !== before.manager || now.stack !== before.stack ||
        now.index !== before.index + 1 || now.index !== now.stack.length - 1) return false
    const command = now.stack[now.index] as { tag?:string; undo?:unknown[]; redo?:unknown[] } | undefined
    const reload = (ops:unknown) => Array.isArray(ops) && ops.some(op => op?.type === 'reload')
    if (!command || command === redo || command.tag !== 'reload' || !reload(command.undo) || !reload(command.redo)) return false
    if (!invokeEditorUndo(api).ok) return false
    const after = nativeCursor(api)
    return after?.manager === before.manager && after.stack === before.stack && after.index === before.index &&
      after.stack[now.index] === command
  }
}

/** 调用 Typora 自身的撤销命令（与 Ctrl+Z / 菜单 Undo 同一条命令栈）。 */
export function invokeEditorUndo(api: TyporaUndoApi | null | undefined): TyporaUndoResult {
  return invokeUndoEntry(api, 'undo')
}

/** 调用 Typora 自身的重做命令（与 Ctrl+Y / 菜单 Redo 同一条命令栈）。 */
export function invokeEditorRedo(api: TyporaUndoApi | null | undefined): TyporaUndoResult {
  return invokeUndoEntry(api, 'redo')
}

/** 撤销栈长度（null = 不可读）。只读证据。 */
export function readEditorUndoStackLength(api: TyporaUndoApi | null | undefined): number | null {
  const undo = api?.undo
  if (undo == null) return null
  // Real Typora 1.6.7 exposes the stack on the UndoManager INSTANCE itself
  // (verified by a runtime acceptance run: `undo.UndoManager` is undefined).
  if (Array.isArray(undo.commandStack)) return undo.commandStack.length
  if (Array.isArray(undo.UndoManager?.commandStack)) return undo.UndoManager.commandStack.length
  if (typeof undo.storeToJson === 'function') {
    try {
      const snapshot = undo.storeToJson.call(undo)
      const parsed = JSON.parse(snapshot?.commandStackJson ?? '[]') as unknown
      return Array.isArray(parsed) ? parsed.length : null
    } catch {
      return null
    }
  }
  return null
}

/**
 * 本适配器真正依赖的 Typora 能力（由调用方注入 `editor`，便于单测）。
 */
export interface TyporaFenceApi {
  writingArea?: HTMLElement | null
  fences?: { addCodeBlock?: (cid: string) => unknown }
}

function writingArea(api: TyporaFenceApi): HTMLElement | null {
  const area = api.writingArea as HTMLElement | null | undefined
  return area && area.isConnected !== false ? area : null
}

/**
 * 同步挂载 `#write` 内所有待挂载的代码块（`pre.md-fences.mock-cm`）。
 *
 * `editor.fences.addCodeBlock(cid)` 是社区类型定义中的文档化 API；失败时保持
 * 原状，Typora 自己的延迟挂载仍是兜底路径。
 *
 * @returns 本次成功挂载的数量
 */
function mountPendingFences(api: TyporaFenceApi, root: HTMLElement): number {
  const addCodeBlock = api.fences?.addCodeBlock
  if (typeof addCodeBlock !== 'function') return 0
  let mounted = 0
  const pending = Array.from(root.querySelectorAll<HTMLElement>(PENDING_FENCE_SELECTOR))
  for (const fence of pending) {
    if (fence.querySelector('.CodeMirror')) continue
    const cid = fence.getAttribute('cid')
    if (!cid) continue
    try {
      addCodeBlock.call(api.fences, cid)
      mounted++
    } catch {
      /* 交给 Typora 的延迟挂载 */
    }
  }
  return mounted
}

/**
 * 整篇 reload 后立刻把代码块的 CodeMirror 挂上去，避免出现“空代码块”帧。
 *
 * 背景（真实取证 `runtime/gui-acceptance/snap-X.json`）：Typora 收到
 * `File.reloadContent` 后先把区块渲染为 `pre.md-fences.mock-cm`（只有纯文本、
 * 没有行内编号），CodeMirror 要到后续任务才挂载。中间会有一帧被绘制，
 * 用户看到的就是代码块行内编号（以及代码本身）闪一下。
 *
 * 本函数在代码块插入的同一个任务里同步挂载，使 reload 后的第一帧就是最终形态。
 * 调用方须在 `File.reloadContent(...)` 之后立即调用。
 *
 * @returns 取消函数（正常情况会自动在挂载成功或超时后解除观察）
 */
export function mountPendingFencesSynchronously(api: TyporaFenceApi, windowMs = 1500): () => void {
  const root = writingArea(api)
  if (!root) return () => {}

  let stopped = false
  const observer = new MutationObserver(() => {
    if (stopped) return
    if (mountPendingFences(api, root) > 0) stop()
  })
  const timer: ReturnType<typeof setTimeout> = setTimeout(stop, windowMs)

  function stop(): void {
    if (stopped) return
    stopped = true
    observer.disconnect()
    clearTimeout(timer)
  }

  observer.observe(root, { childList: true, subtree: true })
  if (mountPendingFences(api, root) > 0) stop()
  return stop
}
