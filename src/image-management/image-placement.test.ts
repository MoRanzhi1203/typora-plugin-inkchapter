import { expect, it } from 'vitest'
import { resolveImagePlacement } from './image-path-policy'
import { resolveImageSettings, DEFAULT_IMAGE_SETTINGS } from './image-settings'
import { relativeMarkdownImagePath } from './image-reference-rewrite'
import { decideInsertionAction } from './image-insertion-policy'

const doc = 'D:/研究 组/notes/论文.v2.md'
const settings = resolveImageSettings({ placement: 'project', projectRoot: 'd:/研究 组' })
it('requires a saved document inside the selected project, ignoring drive case', () => {
  expect(resolveImagePlacement(doc, settings)?.replace(/\\/g, '/')).toBe('d:/研究 组/assets/images')
  for (const other of [null, 'untitled', 'D:/研究 组2/a.md', 'E:/研究 组/a.md']) {
    expect(resolveImagePlacement(other, settings)).toBeNull()
  }
})
it('preserves old relative placement and distinguishes document and global libraries', () => {
  expect(resolveImagePlacement(doc, DEFAULT_IMAGE_SETTINGS)).toBe('D:\\研究 组\\notes\\assets\\images')
  expect(resolveImagePlacement(doc, { ...settings, placement: 'document' })).toBe('D:\\研究 组\\notes\\论文.v2.assets')
  expect(resolveImagePlacement(doc, { ...settings, placement: 'global' })).toBeNull()
  expect(resolveImagePlacement(doc, { ...settings, placement: 'global', globalLibrary: {
    root: 'E:/图片', mode: 'archive',
  } })).toBe('E:\\图片')
})
it('routes explicit workbench conversions to the requested store without a silent fallback', () => {
  const configured = resolveImageSettings({ globalLibrary: { mode: 'archive', root: 'E:/图库' } })
  expect(resolveImagePlacement(doc, configured, 'library')).toBe('E:\\图库')
  expect(resolveImagePlacement(doc, DEFAULT_IMAGE_SETTINGS, 'library')).toBeNull()
  expect(resolveImagePlacement(doc, { ...configured, placement: 'global' }, 'project')).toBe('D:\\研究 组\\notes\\assets\\images')
  expect(resolveImagePlacement(doc, settings, 'project')).toBe(resolveImagePlacement(doc, settings))
  expect(resolveImagePlacement('D:/elsewhere/a.md', settings, 'project')).toBeNull()
  expect(resolveImagePlacement(doc, { ...configured, placement: 'preserve' }, 'library')).toBeNull()
})
it('does not auto-transfer under preserve mode even with a prior auto-download setting', () => {
  const preserved = resolveImageSettings({ enabled: true, placement: 'preserve', autoLocalizeOnInsert: true })
  expect(resolveImagePlacement(doc, preserved)).toBeNull()
  expect(decideInsertionAction({ settings: preserved, reference: {
    rawToken: '![](https://example.org/x.png)', rawDestination: 'https://example.org/x.png',
  } }).action).toBe('NONE')
})
it('uses escaped file URLs across drives and shares', () => {
  expect(relativeMarkdownImagePath(doc, 'E:/A B/#1.png')).toBe('file:///E:/A%20B/%231.png')
  expect(relativeMarkdownImagePath(doc, '\\\\nas\\share\\a b.png')).toBe('file://nas/share/a%20b.png')
})

it('produces safe file URLs for a gallery containing quotes and unmatched brackets across volumes', () => {
  expect(relativeMarkdownImagePath('C:/docs/a.md', "D:/O'Brien) %/A(1).png"))
    .toBe('file:///D:/O%27Brien%29%20%25/A%281%29.png')
})
