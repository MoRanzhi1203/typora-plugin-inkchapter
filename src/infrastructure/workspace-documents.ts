import * as path from 'path'

export interface OpenDocumentSnapshot {
  complete: boolean
  paths: readonly string[]
}

type WorkspaceNode = {
  type?: string
  state?: { path?: unknown }
  parent?: WorkspaceNode | null
  children?: unknown
}

/** Read the workspace tree without assuming that activeFile lists every open tab. */
export function collectOpenDocumentSnapshot(workspace: unknown): OpenDocumentSnapshot {
  const source = workspace as {
    activeFile?: unknown
    activeLeaf?: WorkspaceNode | null
    rootSplit?: WorkspaceNode | null
  } | null
  const paths = new Set<string>()
  const add = (value: unknown) => {
    if (typeof value === 'string' && path.isAbsolute(value) && /\.(?:md|markdown|mdown)$/i.test(value)) {
      paths.add(path.resolve(value))
    }
  }
  add(source?.activeFile)
  let root = source?.rootSplit ?? source?.activeLeaf ?? null
  const ancestry = new Set<WorkspaceNode>()
  while (root?.parent && !ancestry.has(root.parent)) {
    ancestry.add(root)
    root = root.parent
  }
  if (!root) return { complete: source?.activeFile == null, paths: [...paths] }
  let complete = true
  const seen = new Set<WorkspaceNode>()
  const visit = (value: unknown) => {
    if (!value || typeof value !== 'object') return
    const node = value as WorkspaceNode
    if (seen.has(node)) return
    seen.add(node)
    add(node.state?.path)
    if (node.children === undefined) {
      if (node.type === 'tabs' || node.type === 'split') complete = false
      return
    }
    if (!Array.isArray(node.children)) {
      complete = false
      return
    }
    for (const child of node.children) visit(child)
  }
  visit(root)
  return { complete, paths: [...paths] }
}
