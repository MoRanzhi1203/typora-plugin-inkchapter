/** Typora exposes source delimiters and both TeX and MathML in heading.textContent.
 * Its outline uses the TeX and its TOC uses MathJax. Read only host-owned markup;
 * never strip punctuation from plain headings or rewrite the editable subtree. */
export function nativeHeadingText(heading: Element, surface: 'outline' | 'toc' | 'source'): string | null {
  function visit(node: Node): string | null {
    // Typora 1.6.7 shadows the global Node constructor (Node.TEXT_NODE is undefined).
    if (node.nodeType === 3) return node.textContent ?? ''
    if (!(node instanceof Element)) return ''
    if (surface === 'source' && node.matches('mjx-container, .MathJax')) return ''
    if (surface !== 'source' && node.matches('[md-inline="inline_math"]')) {
      const part = node.querySelector(surface === 'outline'
        ? '.md-math-tex script[type="math/tex"]'
        : '.md-math-tex mjx-container, .md-math-tex .MathJax')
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
  return text !== '' && (heading.textContent?.trim() === text || nativeHeadingText(heading, surface) === text)
}
