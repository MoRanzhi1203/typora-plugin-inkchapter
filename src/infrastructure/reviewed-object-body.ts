import { parseLineSpans, unsafeSourceText } from './markdown-source-lines'
import { applySourcePatches } from './source-patches'
import { sourceBlocks } from './markdown-source-blocks'

/** Internal witness for one locally reviewed body. Never accepted as a wire argument. */
export interface ReviewedBody {
  readonly line:number
  readonly kind:'code' | 'formula'
  /** Local object manager only. The transaction rechecks the complete closed block. */
  readonly identities?: readonly import('./source-patches').SourcePatch[]
  readonly removal?: {start:number;end:number}
  /** Generated internally for an explicit first reference, never accepted from a client. */
  readonly binding?: { id:string; reference?: { at:number; token:string } }
}

export function equationLabelPatch(markdown:string, line:number, id:string) {
  const rows = parseLineSpans(markdown), block = sourceBlocks(rows.map(row => row.text)).get(line)
  if (!block?.closed || block.nested || block.kind !== 'formula' || !/^eq-ic-[a-f0-9]{24}$/.test(id)) throw Error('UNSAFE_OBJECT_METADATA')
  const raw = markdown.slice(rows[line].start,rows[block.end].contentEnd)
  if (/\\(?:label|tag)\b/.test(raw) || markdown.includes(id)) throw Error('UNSAFE_OBJECT_METADATA')
  const last = raw.lastIndexOf('$$')
  if (last < 2) throw Error('UNSAFE_OBJECT_METADATA')
  const eol = raw.match(/\r\n?|\n/)?.[0] ?? markdown.match(/\r\n?|\n/)?.[0] ?? '\n'
  const separate = /[\r\n]$/.test(raw.slice(0,last)) ? '' : eol
  return { start:rows[line].start + last, before:'', after:separate + '\\label{' + id + '}' + eol }
}

/** Only replace duplicate standalone managed labels; preserve every equation byte around them. */
function matchesIdentities(source:string,next:string,target:ReviewedBody) {
  if (target.kind!=='formula' || target.binding || target.removal || !target.identities?.length) return false
  const rows=parseLineSpans(source), blocks=sourceBlocks(rows.map(r=>r.text))
  const original=target.identities[0].before
  if (!/^eq-ic-[a-z0-9_-]{1,57}$/.test(original)) return false
  const locations=new Set<number>()
  let retained=false
  for (const block of blocks.values()) {
    if (block.kind!=='formula' || !block.closed || block.nested) continue
    const labels=rows.slice(block.start,block.end+1).filter(row=>row.text.includes('\\label{'))
    if (labels.length!==1 || labels[0].text.trim()!=='\\label{'+original+'}') continue
    if (block.start===target.line) retained=true
    else locations.add(labels[0].start+labels[0].text.indexOf(original))
  }
  const ids=new Set<string>()
  if (!retained || locations.size!==target.identities.length) return false
  for (const {start,before,after} of target.identities) {
    if (before!==original || !locations.delete(start) || !/^eq-ic-[a-f0-9]{24}$/.test(after) || ids.has(after) || source.includes(after)) return false
    ids.add(after)
  }
  return applySourcePatches(source,target.identities)===next
}

function matchesBinding(source:string,next:string,target:ReviewedBody) {
  if (target.kind !== 'formula' || !target.binding) return false
  try {
    const {id,reference} = target.binding
    const patches = [equationLabelPatch(source,target.line,id)]
    if (reference) {
      const {at,token} = reference
      const match = /^\[([^\[\]<>\r\n\\]{1,1024})\]\(#(eq-ic-[a-f0-9]{24}) "ic:(?:ref|eqref|number)"\)$/.exec(token)
      if (!match || match[2] !== id || unsafeSourceText.test(token) || !Number.isSafeInteger(at) || at<0 || at>source.length) return false
      const rows = parseLineSpans(source)
      if (Array.from(sourceBlocks(rows.map(r => r.text)).values()).some(b => at >= rows[b.start].start && at <= rows[b.end].contentEnd)) return false
      patches.push({ start:at,before:'',after:token })
    }
    return applySourcePatches(source,patches.sort((a,b) => a.start-b.start)) === next
  } catch { return false }
}

export function bodyRange(markdown:string, target:ReviewedBody) {
  const rows = parseLineSpans(markdown), lines = rows.map(row => row.text)
  const block = sourceBlocks(lines).get(target.line)
  if (!block?.closed || block.nested || block.kind !== target.kind || block.end <= block.start + 1) return
  if (block.kind === 'code') {
    if (!block.fence || /^(?:mermaid|flow|sequence|plantuml)(?:\s|$)/i.test(block.fence.info)) return
  } else if (block.kind !== 'formula' || lines[block.start].trim() !== '$$') return
  const start = rows[block.start].end, end = rows[block.end-1].contentEnd
  const text = markdown.slice(start,end)
  if (unsafeSourceText.test(text) || block.kind === 'formula' && (/\$\$|\\(?:tag|label|href|url|html\w*|includegraphics|require|class|style|cssId)\b/i.test(text) || /[<>]/.test(text))) return
  return { start,end,text,eol:markdown.slice(rows[block.start].contentEnd,start) }
}

/** Reparse both buffers. Even one changed fence character or byte outside the body fails. */
export function matchesReviewedBody(source:string,next:string,target:ReviewedBody) {
  if (target.removal) return false
  if (target.identities) return matchesIdentities(source,next,target)
  if (target.binding) return matchesBinding(source,next,target)
  const a = bodyRange(source,target), b = bodyRange(next,target)
  return !!a && !!b && !!b.text.trim() && a.text !== b.text && a.text.length + b.text.length <= 12000 &&
    source.slice(0,a.start) === next.slice(0,b.start) && source.slice(a.end) === next.slice(b.end) &&
    !b.text.split(a.eol).some(part => /[\r\n]/.test(part))
}
