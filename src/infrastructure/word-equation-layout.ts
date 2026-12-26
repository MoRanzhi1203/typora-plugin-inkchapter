import { fromChinese, toAlpha, toChinese, toRoman } from '../heading-numbering/heading-number-style-detection'

const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const m = 'http://schemas.openxmlformats.org/officeDocument/2006/math'

function math(parent: Element, name: string, text?: string) {
  const el = parent.ownerDocument.createElementNS(m, 'm:' + name)
  if (text !== undefined) el.textContent = text
  parent.appendChild(el)
  return el
}

function run(parent: Element, text: string) {
  const t = math(math(parent,'r'),'t',text)
  if (text.trim() !== text) t.setAttributeNS('http://www.w3.org/XML/1998/namespace','xml:space','preserve')
}

// Only consume the exact Pandoc intermediate sequence written by applyEquationFields.
// Word's professional # layout stores the field inside the delimiter, in math runs.
const equationCode = /^ SEQ eq (?:\\r [1-9]\d* )?(\\\* ARABIC|\\# 0{2,6}) $/

function chapterScope(doc: Document, captions?: ReadonlyMap<Element,string>) {
  const paragraphs = Array.from(doc.getElementsByTagNameNS(w,'body')[0]?.children ?? [])
  const candidates = []
  // Resolve the actual outline level from the complete heading/label sequence.
  // Do not turn literal source numbers into another list, or guess across gaps.
  for (let level=1; level<=6; level++) {
    const headings: { run: Element; text: Element; number: string; lead: string }[] = []
    let serial=0, count=0, valid=true
    let active = '', depth = 0
    let family: 'decimal' | 'alpha' | 'roman' | 'chinese' | undefined
    let bare: boolean | undefined
    const parents = new Map<number, string>()
    const nextChild = new Map<string, number>()
    for (const p of paragraphs) {
      if (p.namespaceURI!==w || p.localName!=='p') continue
      const id=p.getElementsByTagNameNS(w,'pStyle')[0]?.getAttributeNS(w,'val') ?? ''
      const rank = /^Heading([1-6])$/.exec(id)
      if (rank && Number(rank[1]) <= level) {
        const at = Number(rank[1])
        const text=p.getElementsByTagNameNS(w,'t')[0]
        const run=text?.parentElement
        const chapter = /^第([一二三四五六七八九十百千零]+|[1-9]\d*)章(?:\s|$)/.exec(text?.textContent ?? '')
        const chinese = chapter && !/^\d/.test(chapter[1])
        const prefix=/^(附录\s*|Appendix\s+)?((?:[1-9]\d*|[A-Z]+)(?:\.[1-9]\d*)*)([.、]?)(?:\s|$)/.exec(text?.textContent ?? '')
        const number = chapter ? (chinese ? String(fromChinese(chapter[1]) ?? '') : chapter[1]) : prefix?.[2] ?? ''
        const lead = chapter ? '第' : prefix?.[1] ?? ''
        const parts = number.split('.')
        active = ''
        for (const n of parents.keys()) if (n >= at) parents.delete(n)
        if (at < level) {
          if (depth === 1) { valid=false; break }
          if (number) parents.set(at, number)
          continue
        }
        // A dotted heading must match every enclosing numeric prefix and
        // advance by one within the parent. Never infer a scope from a gap.
        const parent = parts.slice(0,-1).join('.')
        const expected = nextChild.get(parent) ?? 1
        const letters = parts.length === 1 && /^[A-Z]+$/.test(number)
        const format = chinese ? 'chinese' : letters ? (family ?? (number === 'I' && !lead ? 'roman' : 'alpha')) : 'decimal'
        const ordinal = format === 'alpha' ? toAlpha(expected) : format === 'roman' ? toRoman(expected) : String(expected)
        const unpunctuated = !chapter && parts.length === 1 && !letters && !prefix?.[3]
        if (bare !== undefined && bare !== unpunctuated) { valid=false; break }
        bare = unpunctuated
        if ((!prefix && !chapter) || (chinese && chapter[1] !== toChinese(expected)) ||
          (!chapter && lead && !letters) ||
          (family && family !== format) || (depth && depth !== parts.length) ||
          parts.some((_,i) => i < parts.length-1 && parents.get(level-parts.length+1+i) !== parts.slice(0,i+1).join('.')) ||
          parts[parts.length-1]!==ordinal || !run || run.localName!=='r' ||
          run.parentElement!==p || run.getElementsByTagNameNS(w,'rStyle').length ||
          run.getElementsByTagNameNS(w,'t').length!==1 || p.getElementsByTagNameNS(w,'numPr').length ||
          Array.from(run.children).some(el => el.localName !== 't' && el.localName !== 'rPr')) {
          valid=false; break
        }
        family = format
        nextChild.set(parent, expected+1)
        depth = parts.length
        active = number
        headings.push({run,text,number,lead})
        serial=0
      }
      const prefix = captions?.get(p)
      if (prefix) {
        if (prefix !== active) { valid = false; break }
        count++
      }
      const instructions=p.getElementsByTagNameNS(w,'instrText')
      if (!p.getElementsByTagNameNS(m,'oMath').length || !instructions.length) continue
      if (instructions.length!==1 || !equationCode.test(instructions[0].textContent ?? '') ||
        p.getElementsByTagNameNS(w,'ptab').length!==2 || p.getElementsByTagNameNS(w,'fldChar').length!==3) {
        valid=false; break
      }
      const parts=Array.from(p.getElementsByTagNameNS(w,'t'),el=>el.textContent)
      const label=/^[（(]((?:[1-9]\d*|[A-Z]+)(?:\.[1-9]\d*)*)[.－—–-]$/.exec(parts[0] ?? '')
      if (!label || parts.length!==3 || label[1]!==active || Number(parts[1])!==++serial) {
        valid=false; break
      }
      count++
    }
    if (valid && count && headings.length && ((family === 'decimal' && !bare) || headings.length > 1)) candidates.push({headings,level,family})
  }
  if (candidates.length!==1) return
  const {headings,level,family}=candidates[0]
  if (family === 'chinese') {
    // A pre-existing counter with this name belongs to the document.
    const inUse = (code: string | null) => /\bSEQ\s+ICChapter\b/i.test(code ?? '')
    if (Array.from(doc.getElementsByTagNameNS(w,'fldSimple')).some(f => inUse(f.getAttributeNS(w,'instr'))) ||
        Array.from(doc.getElementsByTagNameNS(w,'instrText')).some(f => inUse(f.textContent))) return
  }
  for (const {run,text,number,lead} of headings) {
    if (family === 'chinese') {
      // STYLEREF would return “二”, while the verified plan needs “2”.
      // Include chapters without equations in the count.
      const marker = doc.createElementNS(w,'w:fldSimple')
      marker.setAttributeNS(w,'w:instr',' SEQ ICChapter \\h ')
      run.before(marker)
      continue
    }
    if (lead) {
      // Only the letter, never the word “附录”, belongs in the STYLEREF.
      const marker = run.cloneNode(true) as Element
      marker.getElementsByTagNameNS(w,'t')[0].textContent = lead
      run.before(marker)
    }
    const prefix=doc.createElementNS(w,'w:r')
    const original = run.getElementsByTagNameNS(w,'rPr')[0]
    const properties = original ? original.cloneNode(true) as Element : doc.createElementNS(w,'w:rPr')
    const style=doc.createElementNS(w,'w:rStyle')
    style.setAttributeNS(w,'w:val','ICChapterNumber')
    properties.insertBefore(style, properties.firstChild)
    prefix.appendChild(properties)
    const digits=doc.createElementNS(w,'w:t')
    digits.textContent=number
    prefix.appendChild(digits)
    text.textContent=text.textContent!.slice(lead.length + number.length)
    run.before(prefix)
  }
  return { level, chinese: family === 'chinese', headings:new Map<Element,string>(headings.map(h => [h.run.parentElement!,h.number])) }
}

function dynamicField(parent:Element, code:string, cached:string) {
  for (const kind of ['begin','separate','end']) {
    const fld=parent.ownerDocument.createElementNS(w,'w:fldChar')
    fld.setAttributeNS(w,'w:fldCharType',kind)
    math(parent,'r').appendChild(fld)
    if (kind==='begin') run(parent,code)
    if (kind==='separate') run(parent,cached)
  }
}

export function formatEquationLayout(doc: Document, captions?: ReadonlyMap<Element,string>) {
  // Do not change the scope of an existing equation sequence to fit a different caption style.
  const scope=chapterScope(doc) ?? (captions?.size && !doc.getElementsByTagNameNS(m,'oMath').length
    ? chapterScope(doc,captions) : undefined)
  for (const equation of Array.from(doc.getElementsByTagNameNS(m,'oMath'))) {
    const p = equation.parentElement
    if (p?.namespaceURI !== w || p.localName !== 'p') continue
    const children = Array.from(p.children)
    const props = children[0]?.localName === 'pPr' ? children.shift() : undefined
    if (children.length !== 10 || children[1] !== equation) continue
    const [center,,right,open,begin,code,sep,cache,end,close] = children
    const payload = (r: Element) => r.namespaceURI === w && r.localName === 'r' && r.childElementCount === 1
      ? r.firstElementChild : null
    const tab = (r: Element, alignment: string) => payload(r)?.localName === 'ptab' &&
      payload(r)?.getAttributeNS(w,'alignment') === alignment
    const field = (r: Element, kind: string) => payload(r)?.localName === 'fldChar' &&
      payload(r)?.getAttributeNS(w,'fldCharType') === kind
    if (!tab(center,'center') || !tab(right,'right') ||
      !field(begin,'begin') || !field(sep,'separate') || !field(end,'end') ||
      payload(code)?.localName !== 'instrText' || ![open,cache,close].every(r => payload(r)?.localName === 't')) continue
    const label = open.textContent ?? '', tail = close.textContent ?? ''
    const instruction = code.textContent ?? '', number = cache.textContent ?? ''
    const format = equationCode.exec(instruction)?.[1]
    if (!/^[（(](?:[A-Z0-9]+(?:[.－—–-]\d+)*[.－—–-])?$/.test(label) ||
      tail !== (label[0] === '(' ? ')' : '）') || !/^0{0,5}[1-9]\d*$/.test(number) ||
      !format) continue

    const display = doc.createElementNS(m,'m:oMathPara')
    const body = math(display,'oMath')
    const array = math(body,'eqArr')
    math(math(array,'eqArrPr'),'maxDist').setAttributeNS(m,'m:val','1')
    const row = math(array,'e')
    while (equation.firstChild) row.appendChild(equation.firstChild)
    run(row,'#')
    const delim = math(row,'d')
    const delimProps = math(delim,'dPr')
    if (label[0] === '（') {
      math(delimProps,'begChr').setAttributeNS(m,'m:val','（')
      math(delimProps,'endChr').setAttributeNS(m,'m:val','）')
    }
    const result = math(delim,'e')
    if (scope && label.length>1) {
      dynamicField(result,scope.chinese ? ' SEQ ICChapter \\c \\* ARABIC ' : ' STYLEREF ICChapterNumber ',label.slice(1,-1))
      run(result,label.slice(-1))
    } else if (label.length > 1) run(result,label.slice(1))
    math(result,'r').appendChild(payload(begin)!)
    run(result,scope ? ` SEQ eq \\s ${scope.level} ${format} ` : instruction)
    math(result,'r').appendChild(payload(sep)!)
    run(result,number)
    math(result,'r').appendChild(payload(end)!)
    for (const el of children) el.remove()
    const pr = props ?? doc.createElementNS(w,'w:pPr')
    if (!props) p.appendChild(pr)
    const style = pr.getElementsByTagNameNS(w,'pStyle')[0] ?? doc.createElementNS(w,'w:pStyle')
    style.setAttributeNS(w,'w:val','InkChapterMath')
    pr.insertBefore(style,pr.firstChild)
    if (!pr.getElementsByTagNameNS(w,'keepLines').length) {
      const keep = doc.createElementNS(w,'w:keepLines')
      pr.insertBefore(keep,Array.from(pr.children).find(el => !['pStyle','keepNext'].includes(el.localName)) ?? null)
    }
    p.appendChild(display)
  }
  return scope
}
