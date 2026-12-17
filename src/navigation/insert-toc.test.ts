import { expect, it } from 'vitest'
import { planTocInsertion } from './insert-toc'

it('keeps the BOM, YAML, code and mixed line endings byte-for-byte, and inserts once', () => {
  const top = '\uFEFF---\r\ntitle: Sample\r\n---\r\n\r\n# 标题\n'
  const rest = '\n~~~md\n[TOC]\n~~~\n'
  const next = planTocInsertion(top + rest)
  expect(next).toBe(top + '\r\n[TOC]\r\n' + rest)
  expect(planTocInsertion(next!)).toBeNull()
  expect(planTocInsertion('---\ntitle: unfinished')).toBeNull()
  expect(planTocInsertion('# Title')).toBe('# Title\n\n[TOC]')
  expect(planTocInsertion('正文')).toBe('[TOC]\n\n正文')
})
