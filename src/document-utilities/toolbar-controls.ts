export const CONTENT_TOOLBAR_CLASS = 'inkchapter-content-toolbar'
export const CONTENT_TOOLBAR_ATTR = 'data-inkchapter-content-toolbar'
export const FEEDBACK_RESET_MS = 1600
export interface ContentBlockToolbarCopyResult {
  ok: boolean
  verified?: boolean
  reason?: string | null
  note?: string | null
}

export function iconSvg(name: string, cls: string): string {
  const body = name === 'copy'
    ? '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>'
      + '<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>'
    : name === 'more'
      ? '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"></path>'
      : name === 'chevron-down'
        ? '<polyline points="6 9 12 15 18 9"></polyline>'
        : name === 'chevron-up'
          ? '<polyline points="18 15 12 9 6 15"></polyline>'
          : '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>'
            + '<circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline>'
  return `<svg class="${cls}" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" `
    + `stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`
}
/** 按钮按下不转移焦点：编辑器光标/选区不被工具栏改写。 */
export function bindButtonFocusGuard(btn: HTMLElement): void {
  const keep = (ev: Event): void => { ev.preventDefault() }
  btn.addEventListener('pointerdown', keep)
  btn.addEventListener('mousedown', keep)
}
