/** Body attribute that changes the rendered width of real heading prefixes. */
export const HIDE_SOURCE_HEADING_PREFIXES_ATTRIBUTE = 'data-inkchapter-hide-heading-prefixes'

/** A code example or hidden template is not part of the document outline. */
export function isBodyHeading(el: Element): boolean {
  return !el.closest('pre, code, .md-codeblock') && !el.closest('[hidden], template')
}

/** Typora exposes source delimiters and both TeX and MathML in heading.textContent.
 * Its outline may use TeX or the rendered MathJax text. Read only host-owned markup;
 * never strip punctuation from plain headings or rewrite the editable subtree. */
export function nativeHeadingText(heading: Element, surface: 'outline' | 'toc' | 'source'): string | null {
  function visit(node: Node): string | null {
    // Typora 1.6.7 shadows the global Node constructor (Node.TEXT_NODE is undefined).
    if (node.nodeType === 3) return node.textContent ?? ''
    if (!(node instanceof Element)) return ''
    if (surface === 'source' && node.matches('mjx-container, .MathJax')) return ''
    if (surface !== 'source' && node.matches('[md-inline="inline_math"]')) {
      // Tab restoration can remove md-math-tex while retaining the native
      // inline container. Do not accept arbitrary scripts or stale glyph text.
      const box = node.querySelector('.md-math-tex, .md-inline-math-container')
      const part = box?.querySelector(surface === 'outline' ? 'script[type="math/tex"]' : 'mjx-container, .MathJax')
      // An unfinished MathJax redraw is not proof of a match.
      return part?.textContent || null
    }
    if (surface !== 'source' && node.matches('.md-meta, .md-url, .md-link-title')) return ''
    let text = ''
    for (const child of node.childNodes) {
      const value = visit(child)
      if (value == null) return null
      text += value
    }
    return text
  }
  return visit(heading)?.trim() ?? null
}

export function matchesNativeHeading(heading: Element, text: string, surface: 'outline' | 'toc'): boolean {
  if (!text) return false
  if (heading.textContent?.trim() === text) return true
  const native = nativeHeadingText(heading, surface)
  if (native === text) return true
  // On 1.6.7 either surface may be rebuilt before or after MathJax. Require
  // the complete alternate representation of the same live math heading.
  return native !== null && !!heading.querySelector('[md-inline="inline_math"]') &&
    nativeHeadingText(heading, surface === 'outline' ? 'toc' : 'outline') === text
}
