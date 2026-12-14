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
export function formatEquationLayout(doc: Document) {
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
    if (label.length > 1) run(result,label.slice(1))
    math(result,'r').appendChild(payload(begin)!)
    run(result,instruction)
    math(result,'r').appendChild(payload(sep)!)
    run(result,number)
    math(result,'r').appendChild(payload(end)!)
    for (const el of children) el.remove()
    const pr = props ?? doc.createElementNS(w,'w:pPr')
    if (!props) p.appendChild(pr)
    if (!pr.getElementsByTagNameNS(w,'keepLines').length) {
      const keep = doc.createElementNS(w,'w:keepLines')
      pr.insertBefore(keep,Array.from(pr.children).find(el => !['pStyle','keepNext'].includes(el.localName)) ?? null)
    }
    p.appendChild(display)
  }
}
