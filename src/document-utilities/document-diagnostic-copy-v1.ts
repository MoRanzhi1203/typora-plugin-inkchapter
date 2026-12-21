/**
 * Document Diagnostics — Presentation COPY authority V1.
 *
 * ONE read-only text authority for every published diagnostic the user sees.
 * It answers, deterministically and without touching business facts:
 *
 *   - `title`       — the canonical, normalized heading of a rule;
 *   - `description` — what the rule means (说明);
 *   - `suggestion`  — the concrete fix advice (修复建议);
 *   - `severityLabel` — 错误 / 警告 / 提示 (the ONE user-visible severity label);
 *   - `rulePriority`  — a STABLE semantic ordinal used as the ordering tie-break.
 *
 * HARD BOUNDARIES (never violated by this module):
 *   - It NEVER changes a diagnostic's severity / category / code / id / location.
 *   - It NEVER merges two rules into one: the table is keyed by the EXACT rule id.
 *   - It NEVER rewrites Markdown or business content.
 *   - It NEVER recomputes a count or a number — dynamic values (a name, a path,
 *     a level, an occurrence) stay exactly as the producer emitted them.
 *
 * The producer (`computeDocumentDiagnostics`) keeps emitting the factual
 * `message` / `detail`; this layer produces the NORMALIZED user-facing copy that
 * the Drawer renders. That separation is what lets wording be unified without
 * mutating rule semantics or identity.
 *
 * Pure contract: no DOM, no host state, no imports from the overlay host.
 */

import { linkRules } from './object-link-diagnostics'

// ── §1 — terminology normalization ──────────────────────────────────────────

/**
 * §1 — the canonical object terminology. Every user-facing copy uses these exact
 * words so the same concept never appears under two different names (图名/图片名称,
 * 表名/表格名称, …).
 */
export const DOCUMENT_DIAGNOSTIC_TERM = Object.freeze({
  figure: '图片',
  figureName: '图名',
  table: '表格',
  tableName: '表名',
  code: '代码块',
  codeName: '代码块名称',
  formula: '公式',
  heading: '标题',
  link: '链接',
  footnote: '脚注',
  referenceLink: '引用式链接',
  anchor: '锚点',
  caption: '题注',
  frontMatter: 'Front Matter',
  document: '文档',
})

/** §1 — the severity glyph / classification prefixes that must never lead copy. */
const SEVERITY_PREFIX_RE = /^\s*(?:[⚠❌⛔🔴🟡]\s*)?(?:错误|警告|提示|Error|Warning)[：:]\s*/u

/**
 * §1 — normalize ONE piece of diagnostic text for user display:
 *   - strip an embedded severity prefix (`⚠ 标题结构错误：` keeps the sentence
 *     but drops the glyph; `警告：` is removed entirely);
 *   - collapse any newline/indent into a single space (Drawer copy is single-line);
 *   - trim.
 *
 * It deliberately does NOT rewrite the substance of the sentence or any dynamic
 * value inside it.
 */
export function normalizeDiagnosticText(text: string | null | undefined): string {
  let t = String(text ?? '')
  t = t.replace(/^\s*[⚠❌⛔🔴🟡]\s*/u, '')
  t = t.replace(SEVERITY_PREFIX_RE, '')
  t = t.replace(/\s*\r?\n\s*/g, ' ')
  t = t.replace(/\s{2,}/g, ' ')
  return t.trim()
}

// ── §2 — the stable rule PRIORITY (ordering tie-break) ──────────────────────

/**
 * §2 — the STABLE semantic priority of every rule family.
 *
 * It is used ONLY as a tie-break at an identical document position + severity
 * (`compareDiagnosticTargetProjections`). Lower number sorts first. The bands
 * mirror the internal areas (document-state < format < heading < objects <
 * numbering < anchor < cross-reference) so the order is meaningful and STABLE
 * across runs — never derived from object key order or alphabetical codes.
 *
 * Unknown codes get {@link DOCUMENT_DIAGNOSTIC_RULE_PRIORITY_FALLBACK}.
 */
export const DOCUMENT_DIAGNOSTIC_RULE_PRIORITY: Readonly<Record<string, number>> = Object.freeze({
  // ── document state / boundary ─────────────────────────────────────────────
  DOCUMENT_INACTIVE: 100,
  DOCUMENT_SOURCE_UNAVAILABLE: 110,
  DOCUMENT_EMPTY: 120,
  STRICT_SINGLE_H1_NO_H1: 130,
  STRICT_FIRST_H1_POSITION: 140,
  STRICT_SINGLE_H1_MULTIPLE_H1: 150,
  // ── document format (blank-space policy) ──────────────────────────────────
  DOCUMENT_TERMINAL_NEWLINE_MISSING: 200,
  DOCUMENT_LEADING_BLANK_LINES_EXCESSIVE: 205,
  DOCUMENT_TRAILING_BLANK_LINES_EXCESSIVE: 210,
  EXCESSIVE_INTERNAL_BLANK_LINES: 220,
  // ── format integrity (source-level) ───────────────────────────────────────
  LIST_EMPTY_ITEM: 230,
  FORMULA_SINGLE_LINE_BLOCK: 235,
  // ── document completeness ─────────────────────────────────────────────────
  DOCUMENT_HEADING_ONLY_NO_BODY: 250,
  DOCUMENT_HEADINGS_ONLY_NO_BODY: 251,
  LIST_INDENTATION_INVALID: 255,
  SECTION_EMPTY: 260,
  SECTION_ONLY_SUBHEADINGS: 261,
  // ── heading structure ─────────────────────────────────────────────────────
  HEADING_LEVEL_GAP: 300,
  HEADING_REDUNDANT_BOLD: 315,
  HEADING_EMPTY_TEXT: 310,
  HEADING_DUPLICATE_TEXT: 320,
  HEADING_DUPLICATE_IDENTITY: 330,
  HEADING_NUMBER_SEQUENCE_INVALID: 335,
  LATENT_ATX_HEADING_MARKER: 340,
  // ── numbering (heading / objects) ─────────────────────────────────────────
  HEADING_MANUAL_NUMBER_PREFIX: 400,
  HEADING_AUTO_NUMBER_CONFLICT: 410,
  // R09 — unified heading-number rules (specific first).
  HEADING_DOUBLE_NUMBER_PREFIX: 411,
  HEADING_NUMBER_MISMATCH: 412,
  HEADING_NUMBER_ORDER_ANOMALY: 413,
  HEADING_NUMBER_MISSING: 414,
  HEADING_NUMBER_FORMAT_INCONSISTENT: 415,
  HEADING_NUMBER_OWNERSHIP_CONFLICT: 416,
  FIGURE_MANUAL_NUMBER_PREFIX: 420,
  TABLE_MANUAL_NUMBER_PREFIX: 421,
  CODE_MANUAL_NUMBER_PREFIX: 422,
  FIGURE_NUMBER_DUPLICATE: 430,
  TABLE_NUMBER_DUPLICATE: 431,
  CODE_NUMBER_DUPLICATE: 432,
  FIGURE_NUMBER_ORDER_INVALID: 440,
  TABLE_NUMBER_ORDER_INVALID: 441,
  CODE_NUMBER_ORDER_INVALID: 442,
  FORMULA_NUMBER_ORDER_INVALID: 443,
  FORMULA_NUMBER_SECTION_MISMATCH: 444,
  // R10 — source-caption lifecycle (same priority band as the number rules).
  OBJECT_NUMBER_CHAPTER_MISMATCH: 445,
  OBJECT_SOURCE_RENDER_CONFLICT: 446,
  OBJECT_DUPLICATE_CAPTION: 447,
  OBJECT_NUMBER_SCOPE_MISSING_LEVEL: 448,
  FIGURE_CAPTION_UNMANAGED: 450,
  TABLE_CAPTION_UNMANAGED: 451,
  CODE_CAPTION_UNMANAGED: 452,
  FORMULA_CAPTION_UNMANAGED: 453,
  ...Object.fromEntries(linkRules.map(({ code }, i) => [code, 460 + i])),
  // ── figure ────────────────────────────────────────────────────────────────
  FIGURE_MISSING_NAME: 500,
  FIGURE_DUPLICATE_NAME: 510,
  FIGURE_LOCAL_IMAGE_MISSING: 520,
  FIGURE_IMAGE_FORMAT_UNSUPPORTED: 525,
  FIGURE_EMPTY_SOURCE: 526,
  FIGURE_SYNTAX_IN_HEADING: 528,
  FIGURE_IN_HEADING: 529,
  // Structure classes: illegal container first, then composition, then inline.
  FIGURE_IN_LIST: 530,
  FIGURE_IN_QUOTE: 531,
  FIGURE_IN_TABLE: 532,
  FIGURE_MULTIPLE_SAME_BLOCK: 533,
  FIGURE_TEXT_MIXED: 534,
  FIGURE_INLINE_FORMAT: 535,
  FIGURE_BLOCK_STRUCTURE_INVALID: 536,
  // V3 — image syntax completeness (after the structure classes).
  FIGURE_UNCLOSED_DESTINATION: 537,
  FIGURE_UNCLOSED_ALT: 538,
  FIGURE_MALFORMED_SYNTAX: 539,
  FIGURE_INVALID_DESTINATION: 540,
  // ── table ─────────────────────────────────────────────────────────────────
  TABLE_MISSING_NAME: 600,
  TABLE_DUPLICATE_NAME: 610,
  TABLE_BLOCK_STRUCTURE_INVALID: 620,
  TABLE_EMPTY_CONTENT: 630,
  TABLE_HEADER_EMPTY: 640,
  TABLE_HEADER_DUPLICATE: 650,
  TABLE_COLUMN_COUNT_MISMATCH: 660,
  TABLE_ALIGNMENT_INVALID: 665,
  // ── code ──────────────────────────────────────────────────────────────────
  CODE_MISSING_NAME: 700,
  CODE_MISSING_LANGUAGE: 710,
  CODE_DUPLICATE_NAME: 720,
  CODE_EMPTY_BLOCK: 730,
  CODE_FENCE_UNCLOSED: 740,
  // Code Block V4 (read-only lint) — stable 750+ band, after the code basics.
  CB001: 750,
  CB002: 751,
  CB003: 752,
  CB004: 753,
  CB005: 754,
  CB006: 755,
  CB007: 756,
  CB008: 757,
  CB009: 758,
  CB010: 759,
  CB101: 760,
  CB102: 761,
  CB103: 762,
  CB104: 763,
  CB105: 764,
  // ── formula ───────────────────────────────────────────────────────────────
  FORMULA_DUPLICATE_VISIBLE_TAG: 800,
  FORMULA_BLOCK_STRUCTURE_INVALID: 810,
  FORMULA_EMPTY_CONTENT: 820,
  FORMULA_SOURCE_LENGTH_EXCEEDING: 825,
  FORMULA_SOURCE_LINE_TOO_LONG: 826,
  FORMULA_RENDER_WIDTH_OVERFLOW: 840,
  FORMULA_LATEX_RENDER_FAILED: 850,
  FORMULA_BLOCK_UNCLOSED: 830,
  // ── blockquote ────────────────────────────────────────────────────────────
  BLOCKQUOTE_EMPTY: 900,
  // ── link / anchor ─────────────────────────────────────────────────────────
  LINK_TEXT_EMPTY: 1000,
  LINK_TARGET_EMPTY: 1010,
  LINK_LOCAL_TARGET_MISSING: 1020,
  LINK_LOCAL_ANCHOR_MISSING: 1030,
  LINK_LOCAL_FILE_ANCHOR_MISSING: 1040,
  HEADING_ANCHOR_COLLISION: 1050,
  // ── reference / footnote ──────────────────────────────────────────────────
  FOOTNOTE_REFERENCE_TARGET_MISSING: 1100,
  FOOTNOTE_DEFINITION_DUPLICATE: 1110,
  FOOTNOTE_DEFINITION_UNUSED: 1120,
  FOOTNOTE_DEFINITION_EMPTY: 1130,
  LINK_REFERENCE_DEFINITION_MISSING: 1140,
  LINK_REFERENCE_DEFINITION_DUPLICATE: 1150,
  FRONTMATTER_UNCLOSED: 1160,
  FRONTMATTER_MALFORMED: 1170,
  FIGURE_REFERENCE_TARGET_MISSING: 1180,
  TABLE_REFERENCE_TARGET_MISSING: 1181,
  FORMULA_REFERENCE_TARGET_MISSING: 1182,
  // ── captions ──────────────────────────────────────────────────────────────
  FIGURE_ORPHAN_CAPTION: 1200,
  TABLE_ORPHAN_CAPTION: 1201,
  CODE_ORPHAN_CAPTION: 1202,
  FIGURE_MULTIPLE_CAPTIONS: 1210,
  TABLE_MULTIPLE_CAPTIONS: 1211,
  CODE_MULTIPLE_CAPTIONS: 1212,
  FIGURE_CAPTION_FORMAT_INVALID: 1220,
  TABLE_CAPTION_FORMAT_INVALID: 1221,
  CODE_CAPTION_FORMAT_INVALID: 1222,
})

/** §2 — the priority used when a code is not registered (sorts last in its band). */
export const DOCUMENT_DIAGNOSTIC_RULE_PRIORITY_FALLBACK = 1_000_000

/** §2 — resolve the stable priority of a rule code (prefix-aware for families). */
export function resolveRulePriority(code: string): number {
  const c = String(code ?? '')
  if (DOCUMENT_DIAGNOSTIC_RULE_PRIORITY[c] != null) return DOCUMENT_DIAGNOSTIC_RULE_PRIORITY[c]
  if (c.startsWith('LATENT_ATX_HEADING_MARKER')) return DOCUMENT_DIAGNOSTIC_RULE_PRIORITY.LATENT_ATX_HEADING_MARKER
  if (c.startsWith('STRICT_FIRST_H1_')) return DOCUMENT_DIAGNOSTIC_RULE_PRIORITY.STRICT_FIRST_H1_POSITION
  return DOCUMENT_DIAGNOSTIC_RULE_PRIORITY_FALLBACK
}

// ── §3 — the user-visible severity label authority ──────────────────────────

/** §3 — 错误 / 警告 / 提示. The 4th internal `info` level is never shown. */
export function resolveSeverityLabel(severity: string | null | undefined): string {
  const s = String(severity ?? '').toLowerCase()
  if (s === 'error') return '错误'
  if (s === 'warning') return '警告'
  return '提示'
}

// ── §4 — the canonical TITLE / DESCRIPTION / SUGGESTION table ───────────────

export interface DocumentDiagnosticCopy {
  /** Canonical single-line title (or the normalized dynamic message). */
  title: string
  /** What the rule means. */
  description: string
  /** The concrete fix advice. */
  suggestion: string
}

interface DocumentDiagnosticCopySpec {
  /** Static canonical title. Absent ⇒ the normalized dynamic message is the title. */
  title?: string
  description: string
  suggestion: string
  /**
   * §4.1 — prefer the producer's REAL detail (the concrete cause: list kind,
   * image count, container, …) over the static description. The static text is
   * only the fallback when the producer emitted no detail.
   */
  dynamicDetail?: boolean
}

/**
 * §4 — the canonical copy per rule id. Codes with a DYNAMIC title (a name, a
 * path, a level, a number) intentionally omit `title` and inherit the normalized
 * producer message, so the factual value is never lost or re-derived.
 */
export const DOCUMENT_DIAGNOSTIC_COPY_TABLE: Readonly<Record<string, DocumentDiagnosticCopySpec>> = Object.freeze({
  // ── document state / boundary ─────────────────────────────────────────────
  DOCUMENT_INACTIVE: { title: '没有活动文档', description: '当前没有正在编辑的 Markdown 文档。', suggestion: '打开一个 Markdown 文档后即可进行检测。' },
  DOCUMENT_SOURCE_UNAVAILABLE: { title: '无法读取文档源码', description: '文档源码暂不可用。', suggestion: '稍后重试；部分源码相关的检查会被跳过。' },
  DOCUMENT_EMPTY: { title: '文档为空', description: '文档没有任何内容。', suggestion: '输入正文内容即可开始检测。' },
  STRICT_SINGLE_H1_NO_H1: { title: '缺少一级标题', description: '文档题目规则要求全文必须且只能包含一个一级标题（H1）。', suggestion: '在文档开头添加一个一级标题（H1）。' },
  STRICT_FIRST_H1_POSITION: { title: '首个内容块必须是一级标题', description: '文档题目规则要求一级标题（H1）位于文档首行。', suggestion: '将一级标题移动到文档首行，移除其前面的正文内容。' },
  STRICT_SINGLE_H1_MULTIPLE_H1: { title: '存在多余的一级标题', description: '文档题目规则要求全文只能包含一个一级标题（H1）。', suggestion: '删除或降级多余的 H1，只保留一个一级标题。' },
  // strict first-H1 top-line family (7 runtime codes of the ONE family)
  STRICT_FIRST_H1_LEADING_PARAGRAPH: { title: 'H1 前存在正文', description: '一级标题（H1）前存在正文内容，不符合首行标题要求。', suggestion: '删除 H1 前的正文内容，使 H1 位于文档首行。' },
  STRICT_FIRST_H1_LEADING_EMPTY_LINE: { title: 'H1 前存在空行', description: '一级标题（H1）前存在空行，不符合首行标题要求。', suggestion: '删除 H1 前的空行，使 H1 位于文档首行。' },
  STRICT_FIRST_H1_LEADING_EMPTY_BLOCK: { title: 'H1 前存在空段落', description: '一级标题（H1）前存在空段落，不符合首行标题要求。', suggestion: '删除 H1 前的空段落，使 H1 位于文档首行。' },
  STRICT_FIRST_H1_LEADING_OTHER_HEADING: { title: 'H1 不是文档首项', description: '文档首先出现的是其他级别的标题。', suggestion: '将一级标题（H1）移动到文档最前。' },
  STRICT_FIRST_H1_LEADING_OTHER_BLOCK: { title: 'H1 前存在其他内容', description: '一级标题（H1）前存在其他 Markdown 内容。', suggestion: '删除 H1 前的内容，使 H1 位于文档首行。' },
  STRICT_FIRST_H1_DOCUMENT_EMPTY: { title: '文档缺少 H1', description: '文档没有一级标题（H1）。', suggestion: '在文档开头添加一个一级标题（H1）。' },
  STRICT_FIRST_H1_SOURCE_UNAVAILABLE: { title: '无法校验 H1', description: '无法读取文档源码，无法校验首行 H1。', suggestion: '稍后重试。' },
  // ── document format (blank-space policy) ──────────────────────────────────
  DOCUMENT_TERMINAL_NEWLINE_MISSING: { title: '文档末尾缺少换行符', description: 'Markdown 文档应以一个换行符结束。', suggestion: '在文档末尾补充一个换行符。' },
  DOCUMENT_LEADING_BLANK_LINES_EXCESSIVE: { title: '文档开头空行过多', description: '文档开头存在多余空行，正文前应保持 0 个额外空行。', suggestion: '删除文档开头的多余空行，使首个内容块位于第一行。' },
  DOCUMENT_TRAILING_BLANK_LINES_EXCESSIVE: { title: '文档末尾空行过多', description: '文档末尾存在多个连续空行。', suggestion: '删除文档末尾多余的空行，仅保留一个换行符。' },
  EXCESSIVE_INTERNAL_BLANK_LINES: { title: '连续空行过多', description: '相邻内容块之间存在超过规范允许数量的额外空行：正文之间最多保留 1 个，其余块之间应为 0 个。', suggestion: '删除多余的连续空行，并保留 Markdown 必需的结构分隔。' },
  // ── document completeness ─────────────────────────────────────────────────
  DOCUMENT_HEADING_ONLY_NO_BODY: { title: '文档仅包含标题', description: '当前文档只有一个标题，尚无正文内容。', suggestion: '补充标题下的正文内容。' },
  DOCUMENT_HEADINGS_ONLY_NO_BODY: { title: '文档仅包含标题结构', description: '当前文档包含多个标题，但尚无正文内容。', suggestion: '为各级标题补充正文内容。' },
  SECTION_EMPTY: { title: '章节没有正文', description: '当前标题到下一个同级或更高级标题之间没有正文内容。', suggestion: '补充该章节的正文内容。' },
  SECTION_ONLY_SUBHEADINGS: { title: '章节仅包含子标题', description: '当前章节下只有子标题，尚未包含正文内容。', suggestion: '补充该章节的正文内容。' },
  // ── heading structure ─────────────────────────────────────────────────────
  HEADING_LEVEL_GAP: { description: '标题层级出现跳级，中间缺少的层级未出现。', suggestion: '补充缺失的中间层级标题，或调整当前标题级别。' },
  HEADING_REDUNDANT_BOLD: { title: '标题存在冗余加粗', description: '此标题已使用粗体。', suggestion: '移除重复的加粗标记。', dynamicDetail: true },
  HEADING_EMPTY_TEXT: { title: '标题为空', description: '标题没有文字内容。', suggestion: '为标题补充文字，或删除该空标题。' },
  HEADING_DUPLICATE_TEXT: { description: '多个标题使用相同文字，容易混淆。', suggestion: '修改标题文字以互相区分。' },
  HEADING_NUMBER_SEQUENCE_INVALID: { title: '标题编号序列异常', description: '标题的有效显示编号在文档顺序中出现跳号或重复。', suggestion: '检查标题自动编号/手工编号，使同级编号连续。' },
  HEADING_DUPLICATE_IDENTITY: { title: '标题规范身份重复', description: '规范身份出现多次，可能导致编号与定位不稳定。', suggestion: '修改或删除重复的标题，使每个标题身份唯一。' },
  LATENT_ATX_HEADING_MARKER: { description: '该行尚未被识别为标题，但后续重新解析时可能成为标题。', suggestion: '如需始终作为普通文本，请使用反斜杠转义该标记。' },
  // ── numbering ─────────────────────────────────────────────────────────────
  HEADING_MANUAL_NUMBER_PREFIX: { title: '标题包含手工编号', description: '标题目录已开启自动编号，标题文字中仍带有手工编号。', suggestion: '删除标题中的手工编号，或关闭该层级的自动编号。' },
  HEADING_AUTO_NUMBER_CONFLICT: { title: '标题编号冲突', description: '标题的自动编号已生效，Markdown 源码中仍带有手工编号。', suggestion: '删除标题中的手工编号，或关闭该标题级别的自动编号。' },
  HEADING_DOUBLE_NUMBER_PREFIX: { title: '标题存在重复编号', description: '标题开头出现了两套编号，通常来自旧编号与墨章编号叠加。', suggestion: '移除重复编号，只保留一套。' },
  HEADING_NUMBER_MISMATCH: { title: '标题编号与当前方案不一致', description: '源码中的标题编号与当前编号方案计算出的结果不同。', suggestion: '按当前方案同步该标题编号。' },
  HEADING_NUMBER_MISSING: { title: '标题缺少规定编号', description: '源码持久化已开启，但该标题没有写入当前方案规定的编号。', suggestion: '补齐该标题编号。' },
  HEADING_NUMBER_ORDER_ANOMALY: { title: '标题编号顺序异常', description: '标题编号重复或顺序与文档结构不一致。', suggestion: '按当前方案重新编号。' },
  HEADING_NUMBER_FORMAT_INCONSISTENT: { title: '标题编号格式不一致', description: '该标题的编号格式与文档中的主流编号格式不同。', suggestion: '转换为当前方案的编号格式。' },
  HEADING_NUMBER_OWNERSHIP_CONFLICT: { title: '标题编号管理状态异常', description: '编号归属记录与源码中的实际编号不一致。', suggestion: '重新同步编号以修正归属。' },
  FIGURE_MANUAL_NUMBER_PREFIX: { title: '图名包含手工编号', description: '图片已开启自动编号，图名中仍带有手工编号。', suggestion: '删除图名中的手工编号。' },
  TABLE_MANUAL_NUMBER_PREFIX: { title: '表名包含手工编号', description: '表格已开启自动编号，表名中仍带有手工编号。', suggestion: '删除表名中的手工编号。' },
  CODE_MANUAL_NUMBER_PREFIX: { title: '代码块名称包含手工编号', description: '代码块已开启自动编号，名称中仍带有手工编号。', suggestion: '删除代码块名称中的手工编号。' },
  FIGURE_NUMBER_DUPLICATE: { title: '图片编号重复', description: '多个图片解析出相同的有效编号，编号应当唯一。', suggestion: '调整编号顺序或命名，使图片编号唯一。' },
  TABLE_NUMBER_DUPLICATE: { title: '表格编号重复', description: '多个表格解析出相同的有效编号，编号应当唯一。', suggestion: '调整编号顺序或命名，使表格编号唯一。' },
  CODE_NUMBER_DUPLICATE: { title: '代码块编号重复', description: '多个代码块解析出相同的有效编号，编号应当唯一。', suggestion: '调整编号顺序或命名，使代码块编号唯一。' },
  FIGURE_NUMBER_ORDER_INVALID: { title: '图片编号顺序异常', description: '图片的有效编号在文档顺序中不是严格递增的。', suggestion: '按文档顺序调整图片编号。' },
  TABLE_NUMBER_ORDER_INVALID: { title: '表格编号顺序异常', description: '表格的有效编号在文档顺序中不是严格递增的。', suggestion: '按文档顺序调整表格编号。' },
  CODE_NUMBER_ORDER_INVALID: { title: '代码块编号顺序异常', description: '代码块的有效编号在文档顺序中不是严格递增的。', suggestion: '按文档顺序调整代码块编号。' },
  FORMULA_NUMBER_ORDER_INVALID: { title: '公式编号顺序异常', description: '公式的有效编号在文档顺序中不是严格递增的。', suggestion: '按文档顺序调整公式编号。' },
  FORMULA_NUMBER_SECTION_MISMATCH: { title: '公式编号章节不一致', description: '公式编号所使用的章节号与该公式实际所在章节不一致。', suggestion: '修正公式编号的章节号，或将其移动到对应章节。' },
  // ── R10 — source caption lifecycle ───────────────────────────────────────
  ...Object.fromEntries(linkRules.map(({ code, title, description, suggestion }) => [code, { title, description, suggestion }])),
  OBJECT_NUMBER_CHAPTER_MISMATCH: { title: '对象编号与所在章节不一致', description: '图/表/代码/公式题注中的章节号与标题编号计算结果不一致。', suggestion: '按当前章节重新同步该题注编号。' },
  OBJECT_SOURCE_RENDER_CONFLICT: { title: '题注编号不一致', description: '源码题注编号与当前编号方案计算出的编号不同。', suggestion: '按当前方案修复该题注编号。' },
  OBJECT_NUMBER_SCOPE_MISSING_LEVEL: { title: '对象编号作用域缺少标题层级', description: '对象编号配置的前缀层级在当前标题路径中不存在，已按缺失层级策略回退。', suggestion: '补齐对应层级标题，或改用最近上级/全文连续的前缀层级。' },
  OBJECT_DUPLICATE_CAPTION: { title: '同一对象存在重复题注', description: '同一个图/表/代码/公式对象绑定了多条题注段落。', suggestion: '删除多余的题注，只保留一条。' },
  FIGURE_CAPTION_UNMANAGED: { title: '图片题注尚未接管', description: '源码中已有图题编号，但墨章尚未接管，章节变化时不会同步。', suggestion: '接管该图题并纳入编号管理。' },
  TABLE_CAPTION_UNMANAGED: { title: '表格题注尚未接管', description: '源码中已有表题编号，但墨章尚未接管，章节变化时不会同步。', suggestion: '接管该表题并纳入编号管理。' },
  CODE_CAPTION_UNMANAGED: { title: '代码题注尚未接管', description: '源码中已有代码题注编号，但墨章尚未接管，章节变化时不会同步。', suggestion: '接管该代码题注并纳入编号管理。' },
  FORMULA_CAPTION_UNMANAGED: { title: '公式编号尚未接管', description: '源码中已有公式编号，但墨章尚未接管，章节变化时不会同步。', suggestion: '接管该公式编号并纳入编号管理。' },
  // ── figure ────────────────────────────────────────────────────────────────
  FIGURE_MISSING_NAME: { title: '图片缺少图名', description: '图片没有名称。', suggestion: '为图片补充图名。' },
  FIGURE_DUPLICATE_NAME: { description: '多张图片使用了相同的图名。', suggestion: '修改图名以互相区分。' },
  FIGURE_LOCAL_IMAGE_MISSING: { description: '图片引用的本地文件无法解析。', suggestion: '检查图片路径，或将图片重新插入文档。' },
  FIGURE_IMAGE_FORMAT_UNSUPPORTED: { title: '图片格式不支持', description: '图片语法引用的文件扩展名明确不是图片格式。', suggestion: '改为 png/jpg/gif/svg/webp 等图片文件，或修正引用路径。' },
  FIGURE_IN_HEADING: { title: '图片被插入标题', description: '标题中包含图片，图片必须移出标题并作为独立段落。', suggestion: '将图片移出标题后作为独立图片段落，保留标题层级与原有文字。', dynamicDetail: true },
  FIGURE_SYNTAX_IN_HEADING: { title: '标题中包含图片链接语法', description: '标题中残留未完成的图片链接语法，图片语法必须移出标题。', suggestion: '将图片链接语法移出标题并作为独立段落，保留标题层级与原有文字。', dynamicDetail: true },
  FIGURE_EMPTY_SOURCE: { title: '图片路径为空', description: '图片语法没有目标路径，无法显示图片。请补充路径，或明确选择删除空图片占位符。', suggestion: '补充图片路径，或点击「处理」明确删除空图片占位符；一键修复不会自动删除。' },
  FIGURE_BLOCK_STRUCTURE_INVALID: { title: '图片独立块结构异常', description: '图片块不满足独立块结构要求。', suggestion: '将图片拆成独立段落：文字一段、每张图片各一段，前后保留空行。' },
  FIGURE_MULTIPLE_SAME_BLOCK: { title: '多张图片位于同一段落', description: '同一段落中存在多张图片，图片块只能包含一张图片。', suggestion: '将每张图片拆分为独立的图片段落，按原顺序排列并保留前后空行。', dynamicDetail: true },
  FIGURE_TEXT_MIXED: { title: '图片与正文位于同一段落', description: '同一段落中同时存在图片和正文内容。', suggestion: '将图片从段落中拆出为独立图片段落，正文保留原位置。', dynamicDetail: true },
  FIGURE_IN_LIST: { title: '图片被设置为列表项', description: '图片位于列表项中，图片不能作为列表内容。', suggestion: '移除图片所在列表项（含任务列表）的列表标记，使图片成为独立段落。', dynamicDetail: true },
  FIGURE_IN_QUOTE: { title: '图片被设置为引用块', description: '图片位于引用块中，图片不能作为引用内容。', suggestion: '移除图片所在段落的全部引用层级，使图片成为独立段落。', dynamicDetail: true },
  FIGURE_IN_TABLE: { title: '图片嵌入表格单元格', description: '图片位于表格单元格中，表格结构不允许独立图片块。', suggestion: '手动将图片移出表格并作为独立段落插入，保持表格其余单元格不变。', dynamicDetail: true },
  FIGURE_INLINE_FORMAT: { title: '图片包含不允许的行内格式', description: '图片被加粗、斜体或删除线等行内格式包裹。', suggestion: '移除图片外层的行内格式标记，并将图片独立成块。', dynamicDetail: true },
  FIGURE_UNCLOSED_DESTINATION: { title: '图片链接括号未闭合', description: '图片语法的目标路径缺少右圆括号，Typora 无法把它渲染成图片。', suggestion: '在语法结尾补全 `)`；仅在段落结尾且无其他未闭合结构时自动修复，URL 内容保持不变。', dynamicDetail: true },
  FIGURE_UNCLOSED_ALT: { title: '图片描述方括号未闭合', description: '图片描述的方括号 `]` 未闭合，无法区分描述与路径。', suggestion: '在描述结束处补全 `]`；边界存在歧义时请手动修复。', dynamicDetail: true },
  FIGURE_MALFORMED_SYNTAX: { title: '图片链接语法不完整', description: '图片链接语法不完整或描述与路径之间的分隔结构不合法。', suggestion: '按 `![描述](路径)` 的完整结构手动补全缺失符号。', dynamicDetail: true },
  FIGURE_INVALID_DESTINATION: { title: '图片路径语法不合法', description: '图片路径无法解析为有效目标（例如尖括号路径缺少 `>` 或路径后存在无法解析的内容）。', suggestion: '修正图片路径语法，或重新插入图片。', dynamicDetail: true },
  // ── table ─────────────────────────────────────────────────────────────────
  TABLE_MISSING_NAME: { title: '表格缺少表名', description: '表格没有名称。', suggestion: '为表格补充表名。' },
  TABLE_DUPLICATE_NAME: { description: '多张表格使用了相同的表名。', suggestion: '修改表名以互相区分。' },
  TABLE_BLOCK_STRUCTURE_INVALID: { title: '表格必须作为独立块插入', description: '表格不能放在列表项或引用块中。', suggestion: '将表格移动到独立段落。' },
  TABLE_EMPTY_CONTENT: { title: '表格没有数据行', description: '当前表格只有表头，没有数据行。', suggestion: '为表格补充数据行，或删除空表格。' },
  TABLE_COLUMN_COUNT_MISMATCH: { title: '表格列数不一致', description: '表头、分隔行或数据行的列数不一致。', suggestion: '补齐或删除多余单元格，使每行列数一致。' },
  TABLE_ALIGNMENT_INVALID: { title: '表格对齐标记非法', description: '表格分隔行中的某个单元格不是合法的 GFM 对齐标记。', suggestion: '使用 ---、:---、---: 或 :---: 作为分隔单元格。' },
  LIST_INDENTATION_INVALID: { title: '列表缩进不一致', description: '列表项缩进与当前父级或同级缩进不一致。', suggestion: '按同一层级统一缩进，避免悬空缩进。' },
  // ── format integrity (source-level) ───────────────────────────────────────
  LIST_EMPTY_ITEM: { title: '列表项为空', description: '这一行只有列表标记，没有任何内容。', suggestion: '删除空的列表项，或补上内容。' },
  FORMULA_SINGLE_LINE_BLOCK: { title: '单行公式不会被渲染', description: '独立公式写在一行内（$$…$$），Typora 会把它当作普通文字。', suggestion: '拆成 $$、公式、$$ 三行。' },
  TABLE_HEADER_EMPTY: { title: '表头单元格为空', description: '表格存在空的表头单元格。', suggestion: '为空的表头单元格补充列名。' },
  TABLE_HEADER_DUPLICATE: { title: '表头重复', description: '同一表头文字在表格中出现多次。', suggestion: '重命名重复的表头以区分列。' },
  // ── code ──────────────────────────────────────────────────────────────────
  CODE_MISSING_NAME: { title: '代码块缺少名称', description: '代码块没有名称。', suggestion: '为代码块补充名称。' },
  CODE_MISSING_LANGUAGE: { title: '代码块缺少语言标识', description: '代码块未指定语言。', suggestion: '为代码围栏补充语言标识（如 python / ts）。' },
  CODE_DUPLICATE_NAME: { description: '多个代码块使用了相同名称。', suggestion: '修改代码块名称以互相区分。' },
  CODE_EMPTY_BLOCK: { title: '代码块为空', description: '代码块没有任何内容。', suggestion: '补充代码内容，或删除空代码块。' },
  CODE_FENCE_UNCLOSED: { title: '代码围栏未闭合', description: '未闭合的代码围栏会把后续所有内容视为代码。', suggestion: '补全代码围栏的结束标记。' },
  // Code Block V4 (read-only lint) — copy carries NO severity prefix.
  CB001: { title: '代码开头空行过多', description: '代码内容开头存在多个空白逻辑行。', suggestion: '删除代码块开头的多余空行。' },
  CB002: { title: '代码末尾空行过多', description: '代码内容末尾存在多个空白逻辑行。', suggestion: '删除代码块末尾的多余空行。' },
  CB003: { title: '代码正文空行过多', description: '代码正文中出现连续的空白行。', suggestion: '合并或删除正文中多余的连续空行。' },
  CB004: { title: '代码行尾有多余空格', description: '非空代码行的末尾存在空格或制表符。', suggestion: '删除行尾多余的空格或制表符。' },
  CB005: { title: '代码缩进混用', description: '同一行的缩进同时使用空格与制表符。', suggestion: '统一使用空格或制表符缩进。' },
  CB006: { title: '代码含不可见字符', description: '代码行内包含零宽或不可见控制字符。', suggestion: '删除不可见字符后重新输入该段内容。' },
  CB007: { title: '代码换行符混用', description: '同一代码块内混用 LF 与 CRLF 换行。', suggestion: '统一代码块的换行符。' },
  CB008: { title: '代码行过长', description: '代码行长度超过设定上限。', suggestion: '将过长的代码行拆分为多行。' },
  CB009: { title: '空代码块带有题注', description: '代码块没有任何内容，但仍带有题注。', suggestion: '补充代码内容，或删除该题注。' },
  CB010: { title: '代码块缺少语言标识', description: '代码块未指定语言。', suggestion: '为代码围栏补充语言标识（如 python / ts）。' },
  CB101: { title: '代码使用全角括号', description: '代码中出现了全角括号。', suggestion: '将全角括号替换为半角括号。' },
  CB102: { title: '代码使用全角逗号或分号', description: '代码中出现了全角逗号或分号。', suggestion: '将全角逗号、分号替换为半角标点。' },
  CB103: { title: '代码使用全角冒号', description: '代码中出现了全角冒号。', suggestion: '将全角冒号替换为半角冒号。' },
  CB104: { title: '代码使用全角运算符', description: '代码中出现了全角运算符或智能引号。', suggestion: '将全角运算符与智能引号替换为半角符号。' },
  CB105: { title: '代码含全角标点', description: '代码中疑似出现了输入法误输入的全角标点。', suggestion: '检查并替换为对应的半角标点。' },
  // ── formula ───────────────────────────────────────────────────────────────
  FORMULA_DUPLICATE_VISIBLE_TAG: { title: '公式编号重复', description: '同一公式宿主内检测到重复的可见编号标签。', suggestion: '删除重复的公式编号标签。' },
  FORMULA_BLOCK_STRUCTURE_INVALID: { title: '公式必须作为独立块插入', description: '独立公式不能放在列表项或引用块中。', suggestion: '将公式移动到独立段落。' },
  FORMULA_EMPTY_CONTENT: { title: '公式为空', description: '独立公式没有任何内容。', suggestion: '补充公式内容，或删除空公式。' },
  FORMULA_SOURCE_LENGTH_EXCEEDING: { title: '公式源码过长', description: '公式源码超出当前配置的长度上限。', suggestion: '拆分公式或精简源码。' },
  FORMULA_SOURCE_LINE_TOO_LONG: { title: '公式单行过长', description: '公式源码的某一行超出当前配置的单行长度上限。', suggestion: '在公式源码中换行，避免单行过长。' },
  FORMULA_RENDER_WIDTH_OVERFLOW: { title: '公式渲染超宽', description: '公式渲染后的自然宽度超过可用宽度。', suggestion: '拆分公式、缩小字号或调整版心/编辑器宽度。' },
  FORMULA_LATEX_RENDER_FAILED: { title: '公式渲染失败', description: '数学渲染器明确返回失败，公式无法可靠渲染。', suggestion: '检查 LaTeX 源码语法并修正。' },
  FORMULA_BLOCK_UNCLOSED: { title: '公式块未闭合', description: '未闭合的 $$ 公式块会把后续内容视为公式。', suggestion: '补全 $$ 公式块的结束标记。' },
  // ── blockquote ────────────────────────────────────────────────────────────
  BLOCKQUOTE_EMPTY: { title: '引用块为空', description: '引用块没有任何内容。', suggestion: '补充引用内容，或删除空引用块。' },
  // ── link / anchor ─────────────────────────────────────────────────────────
  LINK_TEXT_EMPTY: { title: '链接文字为空', description: '链接没有可见的文字。', suggestion: '为链接补充可见文字。' },
  LINK_TARGET_EMPTY: { title: '链接目标为空', description: '链接没有目标地址。', suggestion: '为链接补充目标地址，或删除该链接。' },
  LINK_LOCAL_TARGET_MISSING: { description: '链接指向的本地文件无法解析。', suggestion: '检查链接路径是否正确。' },
  LINK_LOCAL_ANCHOR_MISSING: { description: '链接指向的文档内锚点无法解析到任何标题。', suggestion: '检查锚点名称是否与某个标题一致。' },
  LINK_LOCAL_FILE_ANCHOR_MISSING: { description: '链接指向其他文件中的锚点，暂无法校验。', suggestion: '确认目标文件及其中的锚点存在。' },
  HEADING_ANCHOR_COLLISION: { title: '标题锚点重复', description: '多个标题生成了相同的锚点，文档内跳转将无法定位到唯一标题。', suggestion: '修改标题文字，使生成的锚点唯一。' },
  // ── reference / footnote ──────────────────────────────────────────────────
  FOOTNOTE_REFERENCE_TARGET_MISSING: { description: '存在脚注引用，但没有对应的脚注定义。', suggestion: '补充 `[^label]: 内容` 脚注定义。' },
  FOOTNOTE_DEFINITION_DUPLICATE: { description: '同一个脚注标签存在多个定义。', suggestion: '保留唯一一个脚注定义。' },
  FOOTNOTE_DEFINITION_UNUSED: { description: '该脚注定义没有对应的正文引用。', suggestion: '删除未使用的脚注定义，或在正文中引用它。' },
  FOOTNOTE_DEFINITION_EMPTY: { description: '该脚注定义没有任何内容（含续行）。', suggestion: '补充脚注内容，或删除空定义。' },
  LINK_REFERENCE_DEFINITION_MISSING: { description: '存在引用式链接引用，但没有对应的定义。', suggestion: '补充 `[label]: 目标` 链接定义。' },
  LINK_REFERENCE_DEFINITION_DUPLICATE: { description: '同一个引用标签存在多个链接定义。', suggestion: '保留唯一一个链接定义。' },
  FRONTMATTER_UNCLOSED: { title: 'Front Matter 未闭合', description: '文档开头的 `---` 缺少结束分隔符，无法解析 Front Matter。', suggestion: '在 Front Matter 末尾补全 `---` 分隔符。' },
  FRONTMATTER_MALFORMED: { title: 'Front Matter 格式不规范', description: 'Front Matter 内容不符合 YAML 格式。', suggestion: '检查并修正 Front Matter 的键值对格式。' },
  // cross-reference (DEFERRED_BY_SPEC families; reserved copy for when they ship)
  FIGURE_REFERENCE_TARGET_MISSING: { title: '图片引用目标缺失', description: '正文引用的图片编号不存在。', suggestion: '检查引用编号是否与某个图片编号一致。' },
  TABLE_REFERENCE_TARGET_MISSING: { title: '表格引用目标缺失', description: '正文引用的表格编号不存在。', suggestion: '检查引用编号是否与某个表格编号一致。' },
  FORMULA_REFERENCE_TARGET_MISSING: { title: '公式引用目标缺失', description: '正文引用的公式编号不存在。', suggestion: '检查引用编号是否与某个公式编号一致。' },
  // ── captions ──────────────────────────────────────────────────────────────
  FIGURE_ORPHAN_CAPTION: { title: '图片题注没有对应对象', description: '存在一个图片题注，但无法绑定到唯一的图片对象。', suggestion: '将题注紧邻对应图片，或删除孤立题注。' },
  TABLE_ORPHAN_CAPTION: { title: '表格题注没有对应对象', description: '存在一个表格题注，但无法绑定到唯一的表格对象。', suggestion: '将题注紧邻对应表格，或删除孤立题注。' },
  CODE_ORPHAN_CAPTION: { title: '代码块题注没有对应对象', description: '存在一个代码块题注，但无法绑定到唯一的代码块对象。', suggestion: '将题注紧邻对应代码块，或删除孤立题注。' },
  FIGURE_MULTIPLE_CAPTIONS: { title: '图片存在多个题注', description: '同一个图片对象绑定了多个题注。', suggestion: '只保留唯一一个题注。' },
  TABLE_MULTIPLE_CAPTIONS: { title: '表格存在多个题注', description: '同一个表格对象绑定了多个题注。', suggestion: '只保留唯一一个题注。' },
  CODE_MULTIPLE_CAPTIONS: { title: '代码块存在多个题注', description: '同一个代码块对象绑定了多个题注。', suggestion: '只保留唯一一个题注。' },
  FIGURE_CAPTION_FORMAT_INVALID: { title: '图片题注格式不规范', description: '题注文字不符合规范格式「图片 编号 名称」。', suggestion: '按「图片 编号 名称」格式修改题注。' },
  TABLE_CAPTION_FORMAT_INVALID: { title: '表格题注格式不规范', description: '题注文字不符合规范格式「表格 编号 名称」。', suggestion: '按「表格 编号 名称」格式修改题注。' },
  CODE_CAPTION_FORMAT_INVALID: { title: '代码块题注格式不规范', description: '题注文字不符合规范格式「代码块 编号 名称」。', suggestion: '按「代码块 编号 名称」格式修改题注。' },
})

export interface ResolveDiagnosticCopyInput {
  code: string
  message?: string | null
  detail?: string | null
  severity?: string | null
  category?: string | null
}

/**
 * §4 — resolve the canonical user-facing copy of ONE diagnostic.
 *
 * Resolution order for the TITLE:
 *   1. the static canonical title of the rule (or dynamic family);
 *   2. otherwise the NORMALIZED producer message (dynamic facts preserved).
 * The DESCRIPTION falls back to the normalized detail, the SUGGESTION to ''.
 */
export function resolveDiagnosticCopy(input: ResolveDiagnosticCopyInput): DocumentDiagnosticCopy {
  const code = String(input.code ?? '')
  const spec = DOCUMENT_DIAGNOSTIC_COPY_TABLE[code]
  const normalizedMessage = normalizeDiagnosticText(input.message)
  const normalizedDetail = normalizeDiagnosticText(input.detail)
  const title = spec?.title ?? (normalizedMessage !== '' ? normalizedMessage : code)
  const description = spec?.dynamicDetail === true && normalizedDetail !== ''
    ? normalizedDetail
    : (spec?.description ?? normalizedDetail)
  return {
    title,
    description,
    suggestion: spec?.suggestion ?? '',
  }
}
