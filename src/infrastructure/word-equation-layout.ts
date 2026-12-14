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
function chapterScope(doc: Document) {
  const paragraphs = Array.from(doc.getElementsByTagNameNS(w,'body')[0]?.children ?? [])
  const candidates = []
  // Resolve the actual outline level from the complete heading/label sequence.
  // Do not turn literal source numbers into another list, or guess across gaps.
  for (let level=1; level<=6; level++) {
    const headings: { run: Element; text: Element; number: string }[] = []
    let serial=0, count=0, valid=true
    for (const p of paragraphs) {
      if (p.namespaceURI!==w || p.localName!=='p') continue
      const id=p.getElementsByTagNameNS(w,'pStyle')[0]?.getAttributeNS(w,'val') ?? ''
      if (id===`Heading${level}`) {
        const text=p.getElementsByTagNameNS(w,'t')[0]
        const run=text?.parentElement
        const prefix=/^([1-9]\d*)[.、](?:\s|$)/.exec(text?.textContent ?? '')
        if (!prefix || Number(prefix[1])!==headings.length+1 || !run || run.localName!=='r' ||
          run.parentElement!==p || run.getElementsByTagNameNS(w,'rStyle').length ||
          run.getElementsByTagNameNS(w,'t').length!==1 || p.getElementsByTagNameNS(w,'numPr').length) {
          valid=false; break
        }
        headings.push({run,text,number:prefix[1]})
        serial=0
      } else if (/^Heading[1-6]$/.test(id) && Number(id.slice(-1))<level && headings.length) {
        valid=false; break
      }
      const instructions=p.getElementsByTagNameNS(w,'instrText')
      if (!p.getElementsByTagNameNS(m,'oMath').length || !instructions.length) continue
      if (instructions.length!==1 || !/^ SEQ eq (?:\\r [1-9]\d* )?\\\* ARABIC $/.test(instructions[0].textContent ?? '') ||
        p.getElementsByTagNameNS(w,'ptab').length!==2 || p.getElementsByTagNameNS(w,'fldChar').length!==3) {
        valid=false; break
      }
      const parts=Array.from(p.getElementsByTagNameNS(w,'t'),el=>el.textContent)
      const label=/^[（(]([1-9]\d*)[.-]$/.exec(parts[0] ?? '')
      if (!label || parts.length!==3 || Number(label[1])!==headings.length || Number(parts[1])!==++serial) {
        valid=false; break
      }
      count++
    }
    if (valid && count && headings.length) candidates.push({headings,level})
  }
  if (candidates.length!==1) return
  const {headings,level}=candidates[0]
  for (const {run,text,number} of headings) {
    const prefix=doc.createElementNS(w,'w:r')
    const properties=doc.createElementNS(w,'w:rPr')
    const style=doc.createElementNS(w,'w:rStyle')
    style.setAttributeNS(w,'w:val','ICChapterNumber')
    properties.appendChild(style)
    prefix.appendChild(properties)
    const digits=doc.createElementNS(w,'w:t')
    digits.textContent=number
    prefix.appendChild(digits)
    text.textContent=text.textContent!.slice(number.length)
    run.before(prefix)
  }
  return level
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

export function formatEquationLayout(doc: Document) {
  const level=chapterScope(doc)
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
    if (!/^[（(](?:[A-Z0-9]+(?:[.-]\d+)*[.-])?$/.test(label) ||
      tail !== (label[0] === '(' ? ')' : '）') || !/^[1-9]\d*$/.test(number) ||
      !/^ SEQ eq (?:\\r [1-9]\d* )?\\\* ARABIC $/.test(instruction)) continue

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
    if (level && label.length>1) {
      dynamicField(result,' STYLEREF ICChapterNumber ',label.slice(1,-1))
      run(result,label.slice(-1))
    } else if (label.length > 1) run(result,label.slice(1))
    math(result,'r').appendChild(payload(begin)!)
    run(result,level ? ` SEQ eq \\s ${level} \\* ARABIC ` : instruction)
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
}
