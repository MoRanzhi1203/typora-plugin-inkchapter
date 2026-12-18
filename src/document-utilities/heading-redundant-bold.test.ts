// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { planHeadingBold } from './heading-redundant-bold'
import { computeDocumentDiagnostics } from './document-diagnostics'

it.each([
  ['# **整体**', '# 整体'],
  ['##  1.  甲 **乙**  __丙__  ', '##  1.  甲 乙  丙  '],
  ['### ***斜体*** 与 ~~**删除**~~', '### *斜体* 与 ~~删除~~'],
  ['#### [**链接**](https://example.org/a__b "**标题**")', '#### [链接](https://example.org/a__b "**标题**")'],
  ['##### **甲 $x**2$ 乙** 与 `**代码**`', '##### 甲 $x**2$ 乙 与 `**代码**`'],
  ['###### __**嵌套**__ 与 \\*转义\\*', '###### 嵌套 与 \\*转义\\*'],
  ['## 1. **甲 *乙* 丙** ###', '## 1. 甲 *乙* 丙 ###'],
  ['# 😃 **带有 `__字面__` 的文字**', '# 😃 带有 `__字面__` 的文字'],
])('removes only strong tokens from %s', (line, after) => {
  const level = line.indexOf(' ')
  expect(planHeadingBold(line, level)?.after).toBe(after)
  expect(planHeadingBold(after, level)).toBeUndefined()
})

it.each(['# **不完整', '# \\*\\*文字\\*\\*', '# abc__def__x', '# **末尾 #**',
  '# `**字面**` $a__b__c$', '# [**引用**][id]', '# **x** [bad](foo', '# **x** `未闭合',
  '# **x** $未闭合', '# <span>**内容**</span>', '# ** **', '普通 **正文**', '# **甲** **乙** $**'])('refuses ambiguous or literal %s', line => {
  expect(planHeadingBold(line, 1)).toBeUndefined()
})

it.each(['# **valid** **unfinished', '# __valid__ __unfinished', '# ~~unfinished **valid**',
  '# **valid** <!-- hidden -->', '# **valid** [label][ref]', '# **valid** <![CDATA[',
  '# **valid** \x60oops', '####### **bad**', '    # **indented**', '# **valid** $unclosed'])('skips uncertain markup in %s', line => {
  expect(planHeadingBold(line, 1)).toBeUndefined()
})

it('retains escaped delimiters, code, math and the entire link destination verbatim', () => {
  const copy = ' \\*\\* \x60**code**\x60 $x__i$ [*link*](https://example.org/**a**/b__c)'
  expect(planHeadingBold('# **safe**' + copy, 1)?.after).toBe('# safe' + copy)
})

it('requires a matching rendered bold heading, excludes literals and groups by heading identity', () => {
  const element = document.createElement('h2')
  element.innerHTML = '<strong>甲</strong> 与 <strong>乙</strong>'
  document.body.append(element)
  const markdown = '---\n# **yaml**\n---\n~~~\n## **code**\n~~~\n## **甲** 与 __乙__\n\n正文 **保留**\n'
  const read = () => computeDocumentDiagnostics({ documentKey: 'test', markdown, eofMarkdown: markdown.replace('## **甲', '\n\n## **甲'),
    headings: [{ element, level: 2, stableIdentity: 'title', text: '甲 与 乙' }],
    elevateHeadingIssues: true, vaultRoot: null, figures: [], tables: [], codes: [], formulas: [],
    links: [], canonicalDuplicateIdentities: [], captionDuplicateNames: [],
  }).diagnostics.filter(d => d.code === 'HEADING_REDUNDANT_BOLD')
  element.style.fontWeight = '400'
  expect(read()).toEqual([])
  element.style.fontWeight = '700'
  expect(read()).toMatchObject([{ message: '标题存在冗余加粗', severity: 'info',
    metadata: { headingLevel: 2, headingLine: 8, boldCount: 2 }, location: { kind: 'canonical-node', stableIdentity: 'title' } }])
  element.querySelector('strong')!.remove()
  expect(read()).toEqual([])
  element.remove()
})
