export const MATH_HOST_SELECTOR = [
  '.md-math-block',
  '.mathjax-block',
  '.MathJax',
  'mjx-container',
  '.md-math',
  '.math-block',
  '.math-display',
].join(',')

/** Read only: inline math and native auto-numbering remain Typora preferences. */
export function readTyporaAutoNumberingForMath(): string | boolean | undefined {
  const g = globalThis as { File?: { option?: { autoNumberingForMath?: string | boolean } } }
  return g.File?.option?.autoNumberingForMath
}
