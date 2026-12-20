export function normalizedCompare(p: string): string {
  return p.replace(/\\+$/, '').toLowerCase()
}

function treeNodes(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('#file-library-tree .file-library-node'))
}

export function findTreeNodeByExactPath(root: ParentNode, absolutePath: string): HTMLElement | null {
  const wanted = normalizedCompare(absolutePath)
  for (const node of treeNodes(root)) {
    const p = node.getAttribute('data-path')
    if (p && normalizedCompare(p) === wanted) return node
  }
  return null
}
