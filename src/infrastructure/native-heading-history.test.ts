// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { reconcileNativeHeadings } from './native-heading-history'

function fixture() {
  document.body.innerHTML = '<div id="write"><h1 cid="a">A</h1><h2 cid="b">B</h2></div>'
  const root = document.getElementById('write')!
  const refresh = vi.fn()
  const toc = { headers: [{ cid: 'a', get: () => 1 }, { cid: 'b', get: () => 2 }], refresh, refreshTimeout: null as number | null }
  const watch = new MutationObserver(() => {})
  watch.observe(root, { childList: true })
  const replay = () => {
    const records = watch.takeRecords()
    watch.disconnect()
    reconcileNativeHeadings({ nodeMap: { toc } }, root, records)
  }
  return { root, toc, refresh, replay }
}

it('refreshes a stale Typora heading list on undo of a block conversion without a separate edit', () => {
  const { root, replay, refresh } = fixture()
  root.lastElementChild!.outerHTML = '<p cid="b">B</p>'
  replay()
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(refresh).toHaveBeenCalledWith(true)
  expect(root.lastElementChild!.outerHTML).toBe('<p cid="b">B</p>')
})
it.each(['level', 'move'])('detects equal-count %s changes by depth and ordered identity', change => {
  const { root, replay, refresh } = fixture()
  if (change === 'level') root.lastElementChild!.outerHTML = '<h3 cid="b">B</h3>'
  else root.prepend(root.lastElementChild!)
  replay()
  expect(refresh).toHaveBeenCalledTimes(1)
})
it.each(['pending', 'current', 'detached', 'paragraph'])('does not disturb a %s host update', state => {
  const { root, toc, replay, refresh } = fixture()
  if (state === 'paragraph') root.append(document.createElement('p'))
  else root.lastElementChild!.remove()
  if (state === 'current' || state === 'paragraph') toc.headers.pop()
  if (state === 'detached') root.remove()
  if (state === 'pending') toc.refreshTimeout = 42
  replay()
  expect(refresh).not.toHaveBeenCalled()
})


it('leaves an incompatible native cache alone', () => {
  const { root, toc, refresh, replay } = fixture()
  Object.assign(toc.headers[0], { get: undefined })
  root.lastElementChild!.outerHTML = '<h3 cid="b">B</h3>'
  replay()
  expect(refresh).not.toHaveBeenCalled()
})
