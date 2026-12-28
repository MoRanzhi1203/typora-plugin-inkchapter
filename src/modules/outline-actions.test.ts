// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { outlineActions } from './outline-actions'
import { OutlineLabelController, type OutlineNumberCache } from '../heading-numbering/outline-label-controller'
import { CapabilityRegistry } from '../core/capability-registry'

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks() })
function setup() {
  const heading = (i: number) => '<h2 cid="n' + i + '">private title</h2>'
  const label = (i: number) => '<div class="outline-item-wrapper outline-h2"><span class="outline-label" data-ref="n' + i + '">private title</span></div>'
  document.body.innerHTML = '<div id="write">' + heading(1) + heading(2) + '</div><div id="typora-sidebar"><div id="file-library-search"></div><div id="outline-content">' + label(1) + label(2) + '</div></div>'
  vi.spyOn(HTMLElement.prototype,'offsetParent','get').mockImplementation(function(this: HTMLElement) { return this.closest('[hidden]') ? null : this.parentElement })
  const frame: OutlineNumberCache = { documentKey:'private path', revision:1,headings:[1,2].map(i => ({ key:'k' + i,level:2,text:'private title' })),
    labels:['1.','2.'],labelGaps:[' ',''],projections:[] }
  const controller = new OutlineLabelController()
  Object.assign(controller,{ cache:frame,currentDocumentKey:frame.documentKey })
  const actions = new CapabilityRegistry(), stop = new AbortController()
  const live = frame.headings.map(h => ({ ...h }))
  actions.bind({ id:'headings',version:'1',required:{} },outlineActions(() => true,() => controller.currentFrame('private path',live)),stop.signal)
  const run = (kind: string,input = {}) => actions.invoke('outline.' + kind,1,actions.generation,input,() => true)
  const items = Array.from(document.querySelectorAll<HTMLElement>('.outline-label'))
  return { run,items,live,frame,stop,root:document.getElementById('outline-content')! }
}
it('inspects without probe markup or raw titles, distinguishes repeated titles and verifies the visible result', () => {
  const { run,items } = setup(), before = document.body.innerHTML
  expect(run('inspect')).toMatchObject({ settled:true,matched:2,byId:2,labelMismatch:2 })
  const page = run('dump')
  expect(page.items).toMatchObject([{ ordinal:0,occurrence:1,level:2 },{ ordinal:1,occurrence:2,level:2 }])
  expect(JSON.stringify(page)).not.toContain('private'); expect(document.body.innerHTML).toBe(before)
  expect(run('sync')).toMatchObject({ settled:true,labelMismatch:0,gapMismatch:0 })
  expect(items.map(i => i.getAttribute('data-inkchapter-number'))).toEqual(['1.','2.'])
  expect(run('sync')).toMatchObject({ settled:true,labelMismatch:0,gapMismatch:0 })
  items[1].hidden = true
  expect(() => run('dump',{ offset:1,snapshot:page.snapshot })).not.toThrow()
  items[1].parentElement!.hidden = true
  expect(() => run('dump',{ offset:1,snapshot:page.snapshot })).toThrow('STALE_PLAN')
})
it.each(['hidden','recycled','changed','reordered','extra'])('refuses an unsettled outline without writing: %s', event => {
  const { run,items,live,root } = setup()
  if (event === 'hidden') root.hidden = true
  if (event === 'recycled') items[1].dataset.ref = 'n1'
  if (event === 'changed') live[1].text = 'changed'
  if (event === 'reordered') root.prepend(items[1].parentElement!)
  if (event === 'extra') root.append(items[1].parentElement!.cloneNode(true))
  const before = document.body.innerHTML
  expect(() => run('sync')).toThrow('CAPABILITY_UNAVAILABLE')
  expect(document.body.innerHTML).toBe(before)
})
it('does not certify a host that discards labels', () => {
  const { run,items } = setup()
  vi.spyOn(items[0],'setAttribute').mockImplementation(() => {})
  expect(() => run('sync')).toThrow('READBACK_FAILED')
})
