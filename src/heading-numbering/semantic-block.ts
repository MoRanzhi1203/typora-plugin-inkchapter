export type FirstSemanticBlockType =
  | 'heading'
  | 'paragraph'
  | 'quote'
  | 'list'
  | 'code'
  | 'table'
  | 'math'
  | 'image'
  | 'html'
  | 'hr'
  | 'front-matter'

export interface FirstSemanticBlock {
  type: FirstSemanticBlockType
  /** Present when type === 'heading'. */
  headingLevel?: number
  text?: string
  element: HTMLElement | null
}

const BOM_AND_WHITESPACE = /[\s\uFEFF\u200B\u00A0]/g

/** True when text is empty or only whitespace / BOM / zero-width characters. */
function isBlankText(text: string): boolean {
  return text.replace(BOM_AND_WHITESPACE, '') === ''
}

/** Whether an element counts as "empty" (skip it when locating the first block). */
function isVisuallyEmpty(el: HTMLElement): boolean {
  const tag = el.tagName.toUpperCase()
  // Media / structural blocks are never "empty" even with no text content.
  if (tag === 'HR' || tag === 'IMG' || tag === 'TABLE' || tag === 'FIGURE') return false
  if (el.querySelector('img, hr, table, mjx-container, svg')) return false
  return isBlankText(el.textContent ?? '')
}

/**
 * Classify a top-level DOM element into a semantic block type.
 *
 * Exported as the canonical business-block classifier so other modules
 * (e.g. the paragraph-indent eligibility gate) reuse ONE classification
 * instead of inventing `tagName === 'P'` shortcuts.
 */
export function classifySemanticBlock(el: HTMLElement): FirstSemanticBlock {
  const tag = el.tagName.toUpperCase()
  const text = (el.textContent ?? '').trim()

  if (/^H[1-6]$/.test(tag)) {
    return { type: 'heading', headingLevel: parseInt(tag.charAt(1), 10), text, element: el }
  }

  // Front matter (YAML metadata) — Typora renders it with a metadata block class.
  if (
    el.classList.contains('md-meta-block') ||
    el.classList.contains('md-yaml-block') ||
    el.getAttribute('data-type') === 'yaml' ||
    el.getAttribute('data-fm') === 'true'
  ) {
    return { type: 'front-matter', text, element: el }
  }

  if (tag === 'BLOCKQUOTE') return { type: 'quote', text, element: el }
  if (tag === 'UL' || tag === 'OL' || tag === 'LI') return { type: 'list', text, element: el }

  if (tag === 'PRE' || el.classList.contains('md-codeblock')) {
    return { type: 'code', text, element: el }
  }

  if (tag === 'TABLE' || tag === 'FIGURE') return { type: 'table', text, element: el }
  if (tag === 'HR') return { type: 'hr', text, element: el }

  // Block math — either a dedicated math block container or a paragraph hosting
  // a display math root.
  if (
    el.classList.contains('md-math-block') ||
    (tag === 'P' && !!el.querySelector('mjx-container[display="true"], mjx-container'))
  ) {
    return { type: 'math', text, element: el }
  }

  if (tag === 'IMG' || !!el.querySelector('img')) {
    return { type: 'image', text, element: el }
  }

  if (tag === 'P') return { type: 'paragraph', text, element: el }

  // Any other non-empty block (raw HTML, unknown container) → html.
  return { type: 'html', text, element: el }
}

/**
 * Resolve the first semantic block of a document (Typora editor root).
 *
 * Ignores BOM, pure whitespace, and empty placeholders. Returns null for an
 * empty document.
 */
export function resolveFirstSemanticBlock(root: HTMLElement): FirstSemanticBlock | null {
  if (!root) return null

  for (let i = 0; i < root.children.length; i++) {
    const child = root.children[i] as HTMLElement
    if (isVisuallyEmpty(child)) continue
    return classifySemanticBlock(child)
  }

  return null
}
