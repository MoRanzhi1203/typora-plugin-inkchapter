import { isAlias, isMap, isScalar, parseDocument, stringify, visit } from 'yaml'
import { academic, typography } from './document-typography'
import { checkedLayout, layoutDefaults } from './layout-options'

const caption = { enabled:true, maintainNumbering:true, showNumbering:true, checkNumbering:true,
  prefix:'', startAt:1, minDigits:1, numberStyle:'arabic' as import('./object-numbering-engine').NumberStyle,
  numberingMode:'continuous' as import('./object-numbering-engine').NumberingMode }
export const propertyDefaults = {
  heading: { enabled:true, headingNumberingVisible:true, numberingStart:'h2' as 'h1'|'h2' },
  checks: { enabled:true, requireTitle:false, elevateHeadingIssues:true },
  figure:{ ...caption, prefix:'图' }, table:{ ...caption, prefix:'表' }, code:{ ...caption, prefix:'代码' },
  formula:{ enabled:true }, typography:academic, export:layoutDefaults,
}
export type PropertyGroup = keyof typeof propertyDefaults
export type DocumentProperties = { [K in PropertyGroup]?: Partial<typeof propertyDefaults[K]> }
export const groups = Object.keys(propertyDefaults) as PropertyGroup[]
export type PropertyChanges = Partial<Record<PropertyGroup, Record<string, unknown> | null>>
export interface PropertyRead { values:DocumentProperties; problem?:string; source:string; line:number }
const limit = 128 * 1024
const invalid = (message='文档属性格式无效'):never => { throw Error(message) }
const own = (value:object, key:string) => Object.prototype.hasOwnProperty.call(value,key)
const options:Record<string,string[]> = {
  numberingStart:['h1','h2'], numberingMode:['continuous','reset-h1','reset-h2','reset-h3','chapter-linked'],
  numberStyle:['arabic','arabic-padded','chinese','chinese-financial','roman-lower','roman-upper','alpha-lower','alpha-upper'],
}
function validate(group:PropertyGroup, key:string, value:unknown) {
  const defaults:Record<string,unknown> = propertyDefaults[group]
  if (!own(defaults,key) || typeof value !== typeof defaults[key]) return invalid()
  if (group === 'typography' && (typography({[key]:value})[key as keyof typeof academic] !== value ||
      key === 'tocDepth' && !Number.isInteger(value))) return invalid()
  if (own(options,key) && !options[key].includes(String(value))) return invalid()
  if (key === 'prefix' && !/^[\p{L}\p{N} ._-]{0,24}$/u.test(String(value))) return invalid()
  if (key === 'startAt' || key === 'minDigits') {
    if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > (key === 'minDigits' ? 9 : 99999)) return invalid()
  }
}

/** Only consider the document prefix. Never feed the body or large data URLs to YAML. */
function header(md:string) {
  const opening = /^\uFEFF?---[ \t]*\r?\n/.exec(md)
  if (!opening) return
  const start = opening[0].length
  const prefix = md.slice(start,start+limit+8)
  const end = /^(?:---|\.\.\.)[ \t]*(?=\r?$)/m.exec(prefix)
  if (!end || end.index > limit) {
    if (/^inkchapter[ \t]*:/m.test(prefix) || !end && prefix.length > limit) invalid('文档头未闭合或超过 128 KiB')
    return
  }
  const source = prefix.slice(0,end.index)
  if (!/^\S[^\r\n]*:(?:\s|$)|^\s*\{/m.test(source) && source.trim() && !/^\s*#/m.test(source)) return
  return { start, source, end:start+end.index }
}
function parse(source:string) {
  const doc = parseDocument(source,{ schema:'core',stringKeys:true,uniqueKeys:true,prettyErrors:false })
  if (doc.errors.length || doc.warnings.length || doc.contents && !isMap(doc.contents)) invalid('YAML 无效、键重复或标签不受支持')
  let count = 0
  visit(doc, (_,node,ancestors) => {
    if (++count > 4096 || ancestors.length > 32 || isAlias(node) || node && typeof node === 'object' && 'anchor' in node && node.anchor ||
        isScalar(node) && ['__proto__','prototype','constructor','<<'].includes(String(node.value))) invalid('YAML 结构不受支持')
  })
  const values:DocumentProperties = {}
  const ns = doc.get('inkchapter',true)
  if (ns !== undefined) {
    if (!isMap(ns) || ns.get('version') !== 1) return invalid('不支持此 inkchapter 版本')
    for (const group of groups) {
      const fields = ns.get(group,true)
      if (fields === undefined) continue
      if (!isMap(fields)) return invalid()
      const result:Record<string,unknown> = {}
      for (const key of Object.keys(propertyDefaults[group])) {
        if (!fields.has(key)) continue
        const value = fields.get(key)
        validate(group,key,value)
        result[key] = value
      }
      if (Object.keys(result).length) Object.assign(values,{[group]:result})
    }
    if (values.export) checkedLayout({...layoutDefaults,...values.export})
  }
  return { doc, values, ns }
}

export function readProperties(md:string, previous?:PropertyRead):PropertyRead {
  let source = ''
  try {
    source = header(md)?.source ?? ''
    if (previous && previous.source === source && !previous.problem) return previous
    return { source, line:2, values:source ? parse(source).values : {} }
  } catch (e) {
    return { source, line:2, values:{}, problem:e instanceof RangeError ? 'YAML 嵌套过深' : (e as Error).message }
  }
}

/** Apply a sparse patch to known fields only. Null removes an override, never an unknown key. */
export function editProperties(md:string, changes:PropertyChanges) {
  const head = header(md)
  const source = head?.source ?? ''
  const { doc, ns } = parse(source)
  const eol = md.match(/\r?\n/)?.[0] ?? '\n'
  let changed = false
  for (const [group,patch] of Object.entries(changes)) {
    if (!own(propertyDefaults,group) || patch !== null && (!patch || typeof patch !== 'object' || Array.isArray(patch))) return invalid()
    const known = propertyDefaults[group as PropertyGroup]
    const entries = patch === null ? Object.keys(known).map(k=>[k,null] as const) : Object.entries(patch)
    for (const [key,value] of entries) {
      const field = ['inkchapter',group,key]
      if (!own(known,key)) return invalid()
      if (value === null) {
        if (!doc.hasIn(field)) continue
        doc.deleteIn(field)
        const fields = doc.getIn(field.slice(0,2),true)
        if (isMap(fields) && !fields.items.length) doc.deleteIn(field.slice(0,2))
      } else {
        validate(group as PropertyGroup,key,value)
        if (doc.getIn(field) === value) continue
        if (!doc.has('inkchapter')) doc.set('inkchapter',doc.createNode({version:1}))
        doc.setIn(field,value)
      }
      changed = true
    }
  }
  if (!changed) return md
  const updated = doc.get('inkchapter',true)
  if (!isMap(updated)) return invalid()
  const normalize = (s:string) => s.replace(/\r?\n/g,eol)
  let body:string
  if (isMap(doc.contents) && doc.contents.flow) {
    body = normalize(doc.toString({lineWidth:0}))
  } else if (isMap(ns) && ns.range) {
    const [start,end] = ns.range
    const indent = start - source.lastIndexOf('\n',start-1) - 1
    const text = stringify(updated,{lineWidth:0}).trimEnd()
    const fragment = ns.flow ? text : text.replace(/\n/g,'\n'+' '.repeat(indent))
    body = source.slice(0,start) + normalize(fragment) + (source[end-1]==='\n' ? eol : '') + source.slice(end)
  } else {
    body = source + normalize(stringify({inkchapter:updated},{lineWidth:0}))
  }
  const bom = md.startsWith('\uFEFF') ? '\uFEFF' : ''
  const next = head ? md.slice(0,head.start)+body+md.slice(head.end)
    : bom+'---'+eol+body+'---'+eol+md.slice(bom.length)
  const after = header(next)
  if (!after || after.source!==body) return invalid()
  const verified = parse(body)
  if (JSON.stringify(verified.doc.toJS({maxAliasCount:0})) !== JSON.stringify(doc.toJS({maxAliasCount:0}))) return invalid('YAML 写入校验失败')
  return next
}

/** Project only fields owned by this protocol. Never serialize whole settings or ownership ledgers. */
export function portableFields(input:Partial<Record<PropertyGroup,unknown>>):PropertyChanges {
  const result:PropertyChanges = {}
  for (const group of groups) {
    const layer = input[group]
    if (!layer || typeof layer !== 'object') continue
    const values:Record<string,unknown> = {}
    for (const key of Object.keys(propertyDefaults[group])) {
      if (!own(layer,key)) continue
      const value = (layer as Record<string,unknown>)[key]
      if (value === undefined) continue
      validate(group,key,value)
      values[key] = value
    }
    if (Object.keys(values).length) result[group] = values
  }
  return result
}

export function migrationPlan(current:DocumentProperties, legacy:PropertyChanges) {
  const patch:PropertyChanges = {}
  const conflicts:string[] = []
  for (const group of groups) {
    const existing:Record<string,unknown> = current[group] ?? {}
    for (const [key,value] of Object.entries(legacy[group] ?? {})) {
      if (own(existing,key)) {
        if (existing[key] !== value) conflicts.push(group+'.'+key)
      } else (patch[group] ??= {})[key] = value
    }
  }
  return {patch,conflicts}
}
