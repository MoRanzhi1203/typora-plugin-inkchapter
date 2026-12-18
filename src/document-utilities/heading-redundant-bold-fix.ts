import { splitFixLines, type Fixer } from './document-diagnostic-fix-v1'
import { boldHeadingMatches, planHeadingBold } from './heading-redundant-bold'

export const headingBoldFix: Fixer = {
  code: 'HEADING_REDUNDANT_BOLD', support: 'AUTO', label: '移除冗余加粗',
  build(diagnostic, ctx) {
    const { headingLine, headingLevel, boldBefore } = diagnostic.metadata ?? {}
    const row = typeof headingLine === 'number' && splitFixLines(ctx.markdown)[headingLine]
    if (!row || row.text !== boldBefore || typeof headingLevel !== 'number') {
      return { blockers: [{ code: 'STALE_SOURCE', message: '标题内容已变化，请重新检测。' }] }
    }
    const plan = planHeadingBold(row.text, headingLevel)
    if (!plan || !boldHeadingMatches(diagnostic.locator?.targetElement ?? null, plan.count)) {
      return { blockers: [{ code: 'NOT_APPLICABLE', message: '无法确认标题格式，已跳过该标题。' }] }
    }
    return { patches: [{ kind: 'replace-line', lineStart: row.index, lineEnd: row.index,
      start: row.start, end: row.start + row.text.length, before: row.text, after: plan.after }] }
  },
}
