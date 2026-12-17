#!/usr/bin/env node
/**
 * Read-only production TypeScript dependency inventory.
 *
 * Reports file-level static imports, top-level src area edges and strongly
 * connected components. Dynamic runtime lookups and host event callbacks are
 * intentionally not claimed as statically complete.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const srcRoot = path.join(root, 'src')
const parsed = ts.parseJsonConfigFileContent(
  ts.readConfigFile(path.join(root, 'tsconfig.json'), ts.sys.readFile).config,
  ts.sys,
  root,
)

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(absolute, files)
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) files.push(absolute)
  }
  return files
}

const files = walk(srcRoot).sort()
const fileSet = new Set(files)
const graph = new Map(files.map((file) => [file, new Set()]))
const runtimeGraph = new Map(files.map((file) => [file, new Set()]))
const compilerHost = ts.createCompilerHost(parsed.options)
const details = new Map()
const trace = process.argv.includes('--inventory')

for (const file of files) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const inventory = { lines: source.getLineAndCharacterOfPosition(source.end).line + 1,
    callbacks: [], ambient: {}, dynamic: [], state: [], settings: [], resources: [] }
  if (trace) details.set(file, inventory)
  const location = node => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
  const addSpecifier = (specifier, runtime) => {
    if (!specifier || !specifier.startsWith('.')) return
    const resolved = ts.resolveModuleName(specifier, file, parsed.options, compilerHost).resolvedModule?.resolvedFileName
    if (resolved && fileSet.has(path.resolve(resolved))) {
      const target = path.resolve(resolved)
      graph.get(file).add(target)
      if (runtime) runtimeGraph.get(file).add(target)
    }
  }
  const visit = (node) => {
    if (trace && ts.isIdentifier(node) && /^(window|globalThis|document|editor|File|reqnode|localStorage|sessionStorage)$/.test(node.text)) {
      inventory.ambient[node.text] = (inventory.ambient[node.text] ?? 0) + 1
    }
    if (trace && ts.isVariableDeclaration(node) && ts.isSourceFile(node.parent.parent.parent)
        && (!(node.parent.flags & ts.NodeFlags.Const) || node.initializer && /^(?:new (?:Map|Set|WeakMap|WeakSet)|\[|\{)/.test(node.initializer.getText(source)))) {
      inventory.state.push([location(node), node.name.getText(source)])
    }
    if (ts.isCallExpression(node)) {
      const target = node.expression
      const call = ts.isPropertyAccessExpression(target) ? target.name.text : ts.isIdentifier(target) ? target.text : ''
      const arg = node.arguments[0]
      const literal = arg && ts.isStringLiteralLike(arg) ? arg.text : null
      if (call === 'require' || call === 'reqnode' || target.kind === ts.SyntaxKind.ImportKeyword) {
        if (trace) inventory.dynamic.push([location(node), call || 'import', literal])
        if (call === 'require' || call === 'reqnode') addSpecifier(literal, true)
      }
      if (trace && /^(?:on|addEventListener|subscribe\w*|register\w*|observe|setTimeout|setInterval|requestAnimationFrame)$/.test(call)) {
        inventory.callbacks.push([location(node), call, literal])
      }
      if (trace && /^(get|set|onChange)$/.test(call) && /settings/i.test(target.getText(source))) inventory.settings.push([location(node), call, literal])
    }
    if (trace && ts.isNewExpression(node) && /^(?:MutationObserver|ResizeObserver|IntersectionObserver|AbortController|Worker|Map|Set|WeakMap|WeakSet)$/.test(node.expression.getText(source))) {
      inventory.resources.push([location(node), node.expression.getText(source)])
    }
    if (ts.isImportDeclaration(node) && node.moduleSpecifier) {
      // `import type` is a compile-time dependency and cannot create a runtime
      // initialization cycle. Keep it in the complete graph for architecture
      // visibility, while reporting executable imports separately.
      addSpecifier(node.moduleSpecifier.text, !node.importClause?.isTypeOnly)
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      addSpecifier(node.moduleSpecifier.text, !node.isTypeOnly)
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) {
      addSpecifier(node.arguments[0].text, true)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}

const toRelative = (file) => path.relative(root, file).replace(/\\/g, '/')
const areaOf = (file) => {
  const rel = toRelative(file).slice('src/'.length)
  return rel.includes('/') ? rel.split('/')[0] : '(root)'
}

const areaEdges = new Map()
for (const [from, targets] of runtimeGraph) {
  const fromArea = areaOf(from)
  for (const to of targets) {
    const toArea = areaOf(to)
    if (fromArea === toArea) continue
    const key = `${fromArea} -> ${toArea}`
    const edge = areaEdges.get(key) ?? { count: 0, examples: [] }
    edge.count++
    if (edge.examples.length < 3) edge.examples.push(`${toRelative(from)} -> ${toRelative(to)}`)
    areaEdges.set(key, edge)
  }
}

function findStronglyConnectedComponents(dependencyGraph) {
  let nextIndex = 0
  const indices = new Map()
  const lowlinks = new Map()
  const stack = []
  const onStack = new Set()
  const components = []
  function strongConnect(node) {
    indices.set(node, nextIndex)
    lowlinks.set(node, nextIndex++)
    stack.push(node)
    onStack.add(node)
    for (const neighbor of dependencyGraph.get(node)) {
      if (!indices.has(neighbor)) {
        strongConnect(neighbor)
        lowlinks.set(node, Math.min(lowlinks.get(node), lowlinks.get(neighbor)))
      } else if (onStack.has(neighbor)) {
        lowlinks.set(node, Math.min(lowlinks.get(node), indices.get(neighbor)))
      }
    }
    if (lowlinks.get(node) !== indices.get(node)) return
    const component = []
    let member
    do {
      member = stack.pop()
      onStack.delete(member)
      component.push(member)
    } while (member !== node)
    if (component.length > 1 || dependencyGraph.get(node).has(node)) components.push(component.sort())
  }
  for (const file of files) if (!indices.has(file)) strongConnect(file)
  return components.map((members) => members.map(toRelative))
}

const result = {
  scope: 'src production TypeScript excluding *.test.ts',
  staticImportEdges: [...graph.values()].reduce((sum, edges) => sum + edges.size, 0),
  runtimeImportEdges: [...runtimeGraph.values()].reduce((sum, edges) => sum + edges.size, 0),
  sourceFiles: files.length,
  areaFileCounts: Object.fromEntries(
    [...new Set(files.map(areaOf))].sort().map((area) => [area, files.filter((file) => areaOf(file) === area).length]),
  ),
  runtimeCrossAreaEdges: Object.fromEntries([...areaEdges.entries()].sort(([a], [b]) => a.localeCompare(b))),
  runtimeStronglyConnectedComponents: findStronglyConnectedComponents(runtimeGraph),
  allDependencyStronglyConnectedComponents: findStronglyConnectedComponents(graph),
  architecturalViolations: [],
  limitations: [
    'Static import graph does not prove runtime service callbacks, event ownership, host globals or dynamic filesystem behavior.',
    'Runtime cycles exclude syntactic `import type` and `export type` edges; TypeScript imports used only as types without the `type` modifier may still appear as runtime edges.',
    'A strongly connected component is a file-level dependency cycle, not by itself proof of a product responsibility cycle.',
  ],
}

for (const [from, targets] of runtimeGraph) {
  const fromArea = areaOf(from)
  for (const to of targets) {
    const toArea = areaOf(to)
    if (fromArea === 'core' && toArea !== 'core') {
      result.architecturalViolations.push({
        rule: 'core-must-not-depend-on-feature-or-runtime',
        edge: `${toRelative(from)} -> ${toRelative(to)}`,
      })
    }
    if (fromArea === 'infrastructure' && toArea === 'document-utilities') {
      result.architecturalViolations.push({
        rule: 'infrastructure-must-not-depend-on-presentation',
        edge: `${toRelative(from)} -> ${toRelative(to)}`,
      })
    }
  }
}

if (trace) result.inventory = Object.fromEntries(files.map(file => [toRelative(file), {
  ...details.get(file), runtime: [...runtimeGraph.get(file)].map(toRelative).sort(),
  typeOnly: [...graph.get(file)].filter(to => !runtimeGraph.get(file).has(to)).map(toRelative).sort(),
}]))
if (trace || process.argv.includes('--json')) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
else {
  console.log(`scope=${result.scope}`)
  console.log(`sourceFiles=${result.sourceFiles}`)
  console.log(`staticImportEdges=${result.staticImportEdges}`)
  console.log(`runtimeImportEdges=${result.runtimeImportEdges}`)
  console.log(`crossAreaPairs=${Object.keys(result.runtimeCrossAreaEdges).length}`)
  console.log(`runtimeImportCycles=${result.runtimeStronglyConnectedComponents.length}`)
  console.log(`typeInclusiveDependencyCycles=${result.allDependencyStronglyConnectedComponents.length}`)
  console.log(`architecturalViolations=${result.architecturalViolations.length}`)
  for (const [edge, value] of Object.entries(result.runtimeCrossAreaEdges)) {
    console.log(`${edge}: ${value.count}`)
    for (const example of value.examples) console.log(`  ${example}`)
  }
  for (const cycle of result.runtimeStronglyConnectedComponents) {
    console.log(`RUNTIME CYCLE: ${cycle.join(' <-> ')}`)
  }
  for (const cycle of result.allDependencyStronglyConnectedComponents) {
    console.log(`TYPE-INCLUSIVE CYCLE: ${cycle.join(' <-> ')}`)
  }
  for (const violation of result.architecturalViolations) {
    console.log(`ARCHITECTURE VIOLATION: ${violation.rule}: ${violation.edge}`)
  }
  console.log('LIMITATION: dynamic callbacks, events and host-global access require manual/runtime audit.')
}

if (process.argv.includes('--check')
  && (result.runtimeStronglyConnectedComponents.length > 0 || result.architecturalViolations.length > 0)) {
  process.exitCode = 1
}
