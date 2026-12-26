import { parseMarkdownImageTokens } from './figure-token-locator'
import { figureRole, objectLinkText, type ObjectMode } from './object-links'
import type { SourceRange } from '../infrastructure/markdown-source-lines'

/** A single direct image, including the host's existing styled <img> representation. */
export function figureFields(raw:string) {
  if (raw.startsWith('![')) {
    const [token] = parseMarkdownImageTokens(raw)
    if (!token || token.start || token.end !== raw.length || /[\r\n]/.test(raw)) return
    const start = token.titleRaw ? raw.lastIndexOf(token.titleRaw) : raw.length - 1
    return { html:false, a:token.altStart, b:token.altEnd, start, end:start + (token.titleRaw?.length ?? 0),
      title:token.titleRaw?.slice(1,-1), src:token.destinationRaw }
  }
  if (!/^<img\s/i.test(raw) || !/\/?\s*>$/.test(raw)) return
  const attrs = new Map<string,{ value:string; start:number; end:number }>()
  for (const m of raw.matchAll(/\s+([\w:-]+)\s*=\s*("[^"]*"|'[^']*'|[^\s"'<>]+)/g)) {
    const key = m[1].toLowerCase(), start = m.index! + m[0].length - m[2].length
    if (attrs.has(key) || !/^['"]/.test(m[2]) && ['alt','title','src'].includes(key)) return
    attrs.set(key,{value:m[2].slice(1,-1),start,end:start+m[2].length})
  }
  const alt = attrs.get('alt'), title = attrs.get('title'), src = attrs.get('src')?.value
  if (!alt || !src) return
  const start = title?.start ?? raw.search(/\s*\/?\s*>$/)
  return { html:true, a:alt.start+1, b:alt.end-1, start, end:title?.end ?? start, title:title?.value, src }
}

export function figureTitle(id:string,mode:ObjectMode) {
  const title = 'ic:figure' + (mode === 'auto' ? '' : ':' + mode) + '#' + id
  if (!figureRole(title)) throw Error('INVALID_OBJECT_ID')
  return title
}

export function figureText(text:string) {
  return objectLinkText(text).replace(/["']/g,c => '&#' + c.charCodeAt(0) + ';')
}

/** Preserve destination spelling, attributes, and layout byte-for-byte. */
export function figurePatch(md:string, range:Readonly<SourceRange>, label:string, id:string, mode:ObjectMode, current?:string) {
  const before = md.slice(range.start,range.end), fields = figureFields(before)
  if (!fields) throw Error('FIGURE_ATTRIBUTES')
  if (fields.title !== current || (current && !figureRole(current))) throw Error('FIGURE_TITLE')
  const {a,b,start,end,html} = fields
  const title = (current ? '' : html ? ' title=' : ' ') + '"' + figureTitle(id,mode) + '"'
  const edits = [{a,b,value:figureText(label)},{a:start,b:end,value:title}].sort((x,y)=>y.a-x.a)
  const after = edits.reduce((s,e)=>s.slice(0,e.a)+e.value+s.slice(e.b),before)
  return {start:range.start,before,after}
}

/** Remove only the verified managed attribute, never a native tooltip or a resource. */
export function detachFigure(md:string, range:Readonly<SourceRange>, current:string, name?:string) {
  const before = md.slice(range.start,range.end), f = figureFields(before)
  if (!f || !figureRole(current) || f.title !== current) throw Error('FIGURE_ATTRIBUTES')
  const prefix = before.slice(0,f.start)
  const gap = prefix.match(f.html ? /[ \t]+title\s*=\s*$/i : /[ \t]+$/)?.[0]
  if (!gap) throw Error('FIGURE_ATTRIBUTES')
  const edits = [{a:f.start-gap.length,b:f.end,value:''}]
  if (name !== undefined) edits.push({a:f.a,b:f.b,value:name ? figureText(name) : ''})
  const after = edits.sort((x,y)=>y.a-x.a).reduce((s,e)=>s.slice(0,e.a)+e.value+s.slice(e.b),before)
  return {start:range.start,before,after}
}
