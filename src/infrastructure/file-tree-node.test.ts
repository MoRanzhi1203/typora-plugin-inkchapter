// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { bindFileListSummaries } from './file-tree-node'

function fixture(summary: string) {
  document.body.innerHTML = '<div id="file-library-list-children"><div class="file-list-item" data-path="note.md"><span class="file-list-item-summary"></span></div></div>'
  const row = document.querySelector<HTMLElement>('.file-list-item')!
  const target = row.firstElementChild!
  const item = { path: 'note.md', summary }
  const list = {
    getItem: () => item,
    findElemFromPath: () => [row],
    appendItemToView(entry: typeof item) { target.textContent = entry.summary; return row },
    update(_path: string, text: string) { target.textContent = text },
  }
  list.appendItemToView(item)
  const original = { ...list }
  const file = { option: { appVersion: '1.6.7' }, editor: { library: { fileList: list } }, bundle: { filePath: item.path, savedContent: summary } }
  return { list, original, target, item, row, file }
}

it('uses the Markdown heading and first paragraph for existing, inserted and edited rows', () => {
  const input = '\uFEFF---\r\ntitle: Secret\r\ndescription: Hidden\r\n...\r\n\r\n# **正文标题**\r\n\r\n[第一段](link) <img src=x>'
  const { list, original, target, item, row, file } = fixture(input)
  const release = bindFileListSummaries(file)
  expect(target.innerHTML).toBe('正文标题<br>第一段 &lt;img src=x&gt;')
  expect(list.appendItemToView(item)).toBe(row)
  expect(item.summary).toBe(input)
  expect(target.innerHTML).toBe('正文标题<br>第一段 &lt;img src=x&gt;')
  list.update(item.path, '---\ntitle: Other\n---\n# 修改后\n\n正文')
  expect(target.innerHTML).toBe('修改后<br>正文')
  release()
  expect(list.update).toBe(original.update)
  expect(list.appendItemToView).toBe(original.appendItemToView)
  expect(target.textContent).toBe(input)
})

it('uses matching saved text for a short save notice, never a stale body', () => {
  const text = '---\nfield: ' + 'x'.repeat(650) + '\n---\n# 标题\n正文'
  const { item, file, target, list } = fixture(text)
  item.summary = text.slice(0, 200)
  const release = bindFileListSummaries(file)
  expect(target.innerHTML).toBe('标题<br>正文')
  file.bundle.savedContent = text.replace('x'.repeat(650), 'short')
  list.update(item.path, file.bundle.savedContent.slice(0, -3))
  expect(target.textContent).toBe('标题')
  list.appendItemToView({ ...item, summary: '---\nfield: not the same' })
  expect(target.textContent).toBe('')
  release()
})

it('does not treat body rules as metadata or invent a title for body-only notes', () => {
  const { file, list, target, item } = fixture('Plain\n---\ntext')
  const release = bindFileListSummaries(file)
  expect(target.textContent).toBe(item.summary)
  list.update(item.path, '---\ntitle: Hidden\n---\n第一段\n\n第二段')
  expect(target.innerHTML).toBe('第一段<br>第二段')
  list.update(item.path, '---\ntitle: Hidden\n---')
  expect(target.textContent).toBe('')
  list.update(item.path, '# no metadata\nbody')
  expect(target.textContent).toBe('# no metadata\nbody')
  release()
})
