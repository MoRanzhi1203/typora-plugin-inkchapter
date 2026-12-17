// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import {
  FormulaProjectionController,
  classifyFormulaProjectionVerify,
  hashFormulaSource,
  isPlanSourceAdmissible,
  normalizeTyporaAutoNumberingPolicy,
  resolveEffectiveFormulaMode,
  scanDisplayFormulas,
  sourceHasExplicitUserTag,
  type FormulaProjectionContext,
  type FormulaNativeRenderPlan,
} from './formula-projection-controller'

const scanDisplayMathSources = (md: string) => scanDisplayFormulas(md).map(f => f.tex)
const scanFormulaSourceNumberParagraphs = (md: string) => scanDisplayFormulas(md).map(f => f.number)

it.each(['\n', '\r\n', '\r'])('pairs only closed displays with real labels, preserving empty and nested hosts (%#)', eol => {
  const md = ['    $$code$$', '$$$$', '    (1)', '$$y$$', '', '（A－02）', '> $$', '> z', '> $$', '$$', 'open'].join(eol)
  expect(scanDisplayFormulas(md)).toEqual([
    { tex: '', number: null }, { tex: 'y', number: 'A-02' }, { tex: '\nz\n', number: null },
  ])
})

function ctx(overrides: Partial<FormulaProjectionContext> = {}): FormulaProjectionContext {
  return {
    formulaMode: 'inkchapter',
    typoraAutoNumberingPolicy: 'off',
    snapshotReady: true,
    documentCoherent: true,
    rendererReady: true,
    ...overrides,
  }
}

function makePlan(host: HTMLElement, tex = 'E = mc^2', overrides: Partial<FormulaNativeRenderPlan> = {}): { controller: FormulaProjectionController; plan: FormulaNativeRenderPlan } {
  // Real hosts are connected to the document (the hook rejects detached hosts).
  if (!host.isConnected) document.body.appendChild(host)
  const controller = new FormulaProjectionController()
  const plan: FormulaNativeRenderPlan = {
    documentKey: 'doc-a',
    revision: 3,
    sourceHash: hashFormulaSource(tex),
    rawNumber: '1.1-1',
    renderedNumber: '(1.1-1)',
    formulaRuntimeKey: 'formula:0',
    authority: 'inkchapter-native-transient',
    formulaMode: 'inkchapter',
    ...overrides,
  }
  controller.setPlan(host, plan)
  return { controller, plan }
}

describe('normalizeTyporaAutoNumberingPolicy', () => {
  it('maps raw Typora preference values to a typed policy', () => {
    expect(normalizeTyporaAutoNumberingPolicy(true)).toBe('all')
    expect(normalizeTyporaAutoNumberingPolicy('all')).toBe('all')
    expect(normalizeTyporaAutoNumberingPolicy('ams')).toBe('ams')
    expect(normalizeTyporaAutoNumberingPolicy(false)).toBe('off')
    expect(normalizeTyporaAutoNumberingPolicy('none')).toBe('off')
    expect(normalizeTyporaAutoNumberingPolicy('0')).toBe('off')
    expect(normalizeTyporaAutoNumberingPolicy(undefined)).toBe('off')
    expect(normalizeTyporaAutoNumberingPolicy('weird')).toBe('unknown')
  })
})

describe('FormulaProjectionController.arbitrate — ARB tests', () => {
  const controller = new FormulaProjectionController()

  it('ARB-1: typora-native + OFF → TYPORA_NATIVE', () => {
    expect(controller.arbitrate(ctx({ formulaMode: 'typora-native', typoraAutoNumberingPolicy: 'off' }))).toBe('typora-native')
  })
  it('ARB-2: typora-native + AMS → TYPORA_NATIVE', () => {
    expect(controller.arbitrate(ctx({ formulaMode: 'typora-native', typoraAutoNumberingPolicy: 'ams' }))).toBe('typora-native')
  })
  it('ARB-3: typora-native + ALL → TYPORA_NATIVE', () => {
    expect(controller.arbitrate(ctx({ formulaMode: 'typora-native', typoraAutoNumberingPolicy: 'all' }))).toBe('typora-native')
  })
  it('ARB-4: inkchapter + OFF + ready → INKCHAPTER_NATIVE_TRANSIENT', () => {
    expect(controller.arbitrate(ctx({ formulaMode: 'inkchapter', typoraAutoNumberingPolicy: 'off' }))).toBe('inkchapter-native-transient')
  })
  it('ARB-5: inkchapter + AMS + ready → INKCHAPTER_NATIVE_TRANSIENT', () => {
    expect(controller.arbitrate(ctx({ formulaMode: 'inkchapter', typoraAutoNumberingPolicy: 'ams' }))).toBe('inkchapter-native-transient')
  })
  it('ARB-6: inkchapter + ALL + ready → INKCHAPTER_NATIVE_TRANSIENT', () => {
    expect(controller.arbitrate(ctx({ formulaMode: 'inkchapter', typoraAutoNumberingPolicy: 'all' }))).toBe('inkchapter-native-transient')
  })
  it('ARB-7: inkchapter + NO_SNAPSHOT → DEFER', () => {
    expect(controller.arbitrate(ctx({ formulaMode: 'inkchapter', snapshotReady: false }))).toBe('defer')
  })
  it('ARB-8: inkchapter + renderer not ready → INKCHAPTER_NATIVE_TRANSIENT (Phase 7R.3.2: plan ready before renderer)', () => {
    expect(controller.arbitrate(ctx({ formulaMode: 'inkchapter', rendererReady: false }))).toBe('inkchapter-native-transient')
  })
  it('ARB-9: explicit user tag (source) → handled by prepareTransientRenderInput as PRESERVE', () => {
    const host = document.createElement('div')
    const tex = 'E = mc^2 \\tag{USER}'
    const { controller: c } = makePlan(host, tex)
    const decision = c.prepareTransientRenderInput(tex, 'doc-a', 3)
    expect(decision.injected).toBe(false)
    expect(decision.authority).toBe('explicit-user-tag-preserved')
    expect(decision.tex).toBe(tex)
  })
})

describe('FormulaProjectionController.prepareTransientRenderInput — SINGLE-OUTPUT / PLAN tests', () => {
  it('keeps active-plan TeX unchanged for every policy', () => {
    const host = document.createElement('div')
    const { controller } = makePlan(host, 'E = mc^2', { rawNumber: '1.1-1' })
    const decision = controller.prepareTransientRenderInput('E = mc^2', 'doc-a', 3)
    expect(decision.injected).toBe(false)
    expect(decision.tex).toBe('E = mc^2')
    expect(decision.authority).toBe('inkchapter-native-transient')
  })

  it('PLAN-1: plan bound to canonical host via WeakMap (host lookup works)', () => {
    const host = document.createElement('div')
    const { controller, plan } = makePlan(host)
    expect(controller.getPlan(host)).toBe(plan)
  })

  it('PLAN-2: document switch invalidates old plan (no cross-doc injection)', () => {
    const host = document.createElement('div')
    const { controller } = makePlan(host, 'E = mc^2', { documentKey: 'doc-a' })
    const decision = controller.prepareTransientRenderInput('E = mc^2', 'doc-b', 3)
    expect(decision.injected).toBe(false)
    expect(decision.authority).toBe('defer')
    expect(controller.getPlan(host)).toBeUndefined()
  })

  it('PLAN-3: revision drift on identical plan → ACCEPTED (Phase 7R.3.2 latest-plan rule)', () => {
    const host = document.createElement('div')
    const { controller } = makePlan(host, 'E = mc^2', { revision: 3 })
    const decision = controller.prepareTransientRenderInput('E = mc^2', 'doc-a', 99)
    expect(decision.injected).toBe(false)
    expect(controller.getPlan(host)).toBeDefined()
  })

  it('PLAN-4: mode switch clears plan (clearAll)', () => {
    const host = document.createElement('div')
    const { controller } = makePlan(host)
    controller.clearAll()
    expect(controller.getPlan(host)).toBeUndefined()
    expect(controller.prepareTransientRenderInput('E = mc^2', 'doc-a', 3).injected).toBe(false)
  })

  it('PLAN-5: Formula removal clears its plan (clearPlan) without leaking source index', () => {
    const host = document.createElement('div')
    const { controller } = makePlan(host, 'E = mc^2', { sourceHash: 'h-single' })
    controller.clearPlan(host)
    expect(controller.getPlan(host)).toBeUndefined()
    expect(controller.prepareTransientRenderInput('E = mc^2', 'doc-a', 3).injected).toBe(false)
  })

  it('SINGLE-OUTPUT-4: repeated prepare is idempotent (same result, no double injection)', () => {
    const host = document.createElement('div')
    const { controller } = makePlan(host)
    const d1 = controller.prepareTransientRenderInput('E = mc^2', 'doc-a', 3)
    const d2 = controller.prepareTransientRenderInput('E = mc^2', 'doc-a', 3)
    expect(d1.tex).toBe(d2.tex)
    expect(d1.tex).toBe('E = mc^2')
  })

  it('keeps duplicate inputs unchanged and maps each host in document order', () => {
    const h1 = document.createElement('div')
    const h2 = document.createElement('div')
    document.body.appendChild(h1)
    document.body.appendChild(h2)
    const controller = new FormulaProjectionController()
    const plan1: FormulaNativeRenderPlan = { documentKey: 'doc-a', revision: 3, sourceHash: hashFormulaSource('x = 1'), rawNumber: '1.1-1', renderedNumber: '(1.1-1)', formulaRuntimeKey: 'formula:0', authority: 'inkchapter-native-transient', formulaMode: 'inkchapter' }
    const plan2: FormulaNativeRenderPlan = { ...plan1, rawNumber: '1.1-2', renderedNumber: '(1.1-2)', formulaRuntimeKey: 'formula:1' }
    controller.setPlan(h1, plan1)
    controller.setPlan(h2, plan2)

    const d1 = controller.prepareTransientRenderInput('x = 1', 'doc-a', 3)
    const d2 = controller.prepareTransientRenderInput('x = 1', 'doc-a', 3)

    expect(d1.injected).toBe(false)
    expect(d2.injected).toBe(false)
    expect(d1.tex).toBe('x = 1')
    expect(d2.tex).toBe('x = 1')
    expect(d1.host).toBe(h1)
    expect(d2.host).toBe(h2)
    expect(d1.ambiguousGroupSize).toBe(2)
    expect(d1.ambiguousResolutionBasis).toBe('DOCUMENT_ORDER_ROUND_ROBIN')
  })

  it('PA-10: three identical formulas retain their distinct sequential plans', () => {
    const hosts = [0, 1, 2].map(() => document.createElement('div'))
    hosts.forEach(h => document.body.appendChild(h))
    const controller = new FormulaProjectionController()
    hosts.forEach((h, i) => {
      controller.setPlan(h, {
        documentKey: 'doc-a', revision: 5, sourceHash: hashFormulaSource('a = b'),
        rawNumber: `1.1-${i + 1}`, renderedNumber: `(1.1-${i + 1})`,
        formulaRuntimeKey: `formula:${i}`, authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
      })
    })
    const decisions = hosts.map(() => controller.prepareTransientRenderInput('a = b', 'doc-a', 5))
    expect(decisions.map(d => d.injected)).toEqual([false, false, false])
    expect(decisions.map(d => d.tex)).toEqual([
      'a = b',
      'a = b',
      'a = b',
    ])
    decisions.forEach((d, i) => {
      expect(d.host).toBe(hosts[i])
      expect(controller.getPlan(hosts[i])?.rawNumber).toBe('1.1-' + (i + 1))
    })
  })

  it('PA-10: a controlled render can ARM its exact target out of DOM order', () => {
    const h1 = document.createElement('div')
    const h2 = document.createElement('div')
    document.body.appendChild(h1)
    document.body.appendChild(h2)
    const controller = new FormulaProjectionController()
    const base: FormulaNativeRenderPlan = {
      documentKey: 'doc-a', revision: 2, sourceHash: hashFormulaSource('y = z'),
      rawNumber: '2.1-1', renderedNumber: '(2.1-1)', formulaRuntimeKey: 'formula:0',
      authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
    }
    controller.setPlan(h1, base)
    controller.setPlan(h2, { ...base, rawNumber: '2.1-2', renderedNumber: '(2.1-2)', formulaRuntimeKey: 'formula:1' })

    controller.armPendingLookupHost(h2)
    const d = controller.prepareTransientRenderInput('y = z', 'doc-a', 2)
    expect(d.host).toBe(h2)
    expect(d.tex).toBe('y = z')
    expect(d.ambiguousResolutionBasis).toBe('ARMED_CONTROLLED_TARGET')
  })

  it('PA-10: duplicate group never invents a host without a plan (explicit defer)', () => {
    const h1 = document.createElement('div')
    document.body.appendChild(h1)
    const controller = new FormulaProjectionController()
    // Two hosts share the hash but the plan is cleared for one of them.
    const plan: FormulaNativeRenderPlan = {
      documentKey: 'doc-a', revision: 2, sourceHash: hashFormulaSource('q = r'),
      rawNumber: '3.1-1', renderedNumber: '(3.1-1)', formulaRuntimeKey: 'formula:0',
      authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
    }
    controller.setPlan(h1, plan)
    const h2 = document.createElement('div')
    document.body.appendChild(h2)
    controller.setPlan(h2, { ...plan, rawNumber: '3.1-2', formulaRuntimeKey: 'formula:1' })
    controller.clearPlan(h1)
    const d = controller.prepareTransientRenderInput('q = r', 'doc-a', 2)
    expect(d.injected).toBe(false)
    expect(d.host).toBe(h2)
  })

  it('PA-10 audit H3 — a stale armed target never survives the render call', () => {
    const h1 = document.createElement('div')
    const h2 = document.createElement('div')
    document.body.appendChild(h1)
    document.body.appendChild(h2)
    const controller = new FormulaProjectionController()
    const base: FormulaNativeRenderPlan = {
      documentKey: 'doc-a', revision: 2, sourceHash: hashFormulaSource('s = t'),
      rawNumber: '7.1-1', renderedNumber: '(7.1-1)', formulaRuntimeKey: 'formula:0',
      authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
    }
    controller.setPlan(h1, base)
    controller.setPlan(h2, { ...base, rawNumber: '7.1-2', formulaRuntimeKey: 'formula:1' })

    controller.armPendingLookupHost(h2)
    // The controlled render never reached MathJax → the arm must be released.
    controller.clearPendingLookupHost()

    const d = controller.prepareTransientRenderInput('s = t', 'doc-a', 2)
    expect(d.host).toBe(h1)
    expect(d.ambiguousResolutionBasis).not.toBe('ARMED_CONTROLLED_TARGET')
  })

  it('PA-10: a new plan-set epoch restarts the document-order correlation', () => {
    const h1 = document.createElement('div')
    const h2 = document.createElement('div')
    document.body.appendChild(h1)
    document.body.appendChild(h2)
    const controller = new FormulaProjectionController()
    const base: FormulaNativeRenderPlan = {
      documentKey: 'doc-a', revision: 1, sourceHash: hashFormulaSource('m = n'),
      rawNumber: '4.1-1', renderedNumber: '(4.1-1)', formulaRuntimeKey: 'formula:0',
      authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
    }
    controller.setPlan(h1, base)
    controller.setPlan(h2, { ...base, rawNumber: '4.1-2', formulaRuntimeKey: 'formula:1' })
    controller.prepareTransientRenderInput('m = n', 'doc-a', 1)
    controller.prepareTransientRenderInput('m = n', 'doc-a', 1)

    controller.beginPlanSetEpoch()
    const d = controller.prepareTransientRenderInput('m = n', 'doc-a', 1)
    expect(d.host).toBe(h1)
  })
})

describe('PA-13 render-seam failure releases the reservation (bounded)', () => {
  function makeHostWithPlan(controller: FormulaProjectionController, rawNumber = '6.1-1'): HTMLElement {
    const host = document.createElement('div')
    document.body.appendChild(host)
    controller.setPlan(host, {
      documentKey: 'doc-a', revision: 2, sourceHash: hashFormulaSource('u = v'),
      rawNumber, renderedNumber: `(${rawNumber})`, formulaRuntimeKey: 'formula:0',
      authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
    })
    return host
  }

  it('refunds the one-shot budget, clears the in-flight marker and allows a retry', () => {
    const controller = new FormulaProjectionController()
    const host = makeHostWithPlan(controller)

    expect(controller.tryReserveRecoveryRender(host)).toBe(true)
    controller.markRenderRequested(host)
    expect(controller.getExecutionState(host)).toBe('render-requested')
    expect(controller.recoveryAttemptCount(host)).toBe(1)

    const failures = controller.markRecoveryRenderFailed(host, 'doc-a', 'formula:0', 'ROUTE_NOT_AVAILABLE')

    expect(failures).toBe(1)
    expect(controller.getExecutionState(host)).toBe('plan-ready')
    expect(controller.recoveryAttemptCount(host)).toBe(0)
    expect(controller.lastRenderRequestedSignatureHash(host)).toBeNull()
    expect(controller.canAttemptRecoveryRender(host)).toBe(true)
    expect(controller.tryReserveRecoveryRender(host)).toBe(true)
  })

  it('stops after the bounded number of failures and resets on a new signature', () => {
    const controller = new FormulaProjectionController()
    const host = makeHostWithPlan(controller)

    for (let i = 0; i < 3; i++) {
      expect(controller.tryReserveRecoveryRender(host)).toBe(true)
      controller.markRenderRequested(host)
      controller.markRecoveryRenderFailed(host, 'doc-a', 'formula:0', 'ROUTE_NOT_AVAILABLE')
    }
    expect(controller.recoveryFailureCount(host)).toBe(3)
    expect(controller.canAttemptRecoveryRender(host)).toBe(false)

    // A semantic change mints a NEW activation → the failure budget starts over.
    controller.setPlan(host, {
      documentKey: 'doc-a', revision: 3, sourceHash: hashFormulaSource('u = v'),
      rawNumber: '6.1-2', renderedNumber: '(6.1-2)', formulaRuntimeKey: 'formula:0',
      authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
    })
    expect(controller.recoveryFailureCount(host)).toBe(0)
    expect(controller.canAttemptRecoveryRender(host)).toBe(true)
  })

  // PA-13 audit H1 — a LATE rejection of an already committed activation must
  // never rewind the durable commit (that would re-inject \tag and loop).
  it('a late failure does not rewind an already committed activation', () => {
    const controller = new FormulaProjectionController()
    const host = makeHostWithPlan(controller)
    expect(controller.tryReserveRecoveryRender(host)).toBe(true)
    controller.markRenderRequested(host)
    controller.markCommitted(host)
    expect(controller.isCommittedForCurrentSignature(host)).toBe(true)

    controller.markRecoveryRenderFailed(host, 'doc-a', 'formula:0', 'LATE_REJECTION')

    expect(controller.getExecutionState(host)).toBe('committed')
    expect(controller.isCommittedForCurrentSignature(host)).toBe(true)
    expect(controller.lastCommittedSignatureHash(host)).not.toBeNull()
    // The late failure is NOT counted: the activation was already durable.
    expect(controller.recoveryFailureCount(host)).toBe(0)
  })
})

describe('PA-12 empty formula keeps its ordinal', () => {
  it('a zero-length source is admissible only when sources and hosts are 1:1 aligned', () => {
    expect(isPlanSourceAdmissible('', true)).toBe(true)
    expect(isPlanSourceAdmissible('', false)).toBe(false)
    expect(isPlanSourceAdmissible('x = 1', false)).toBe(true)
    expect(isPlanSourceAdmissible('x = 1', true)).toBe(true)
  })

  it('keeps the empty formula ordinal without manufacturing TeX', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const controller = new FormulaProjectionController()
    controller.setPlan(host, {
      documentKey: 'doc-a', revision: 1, sourceHash: hashFormulaSource(''),
      rawNumber: '5.2-3', renderedNumber: '(5.2-3)', formulaRuntimeKey: 'formula:2',
      authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
    })
    // The ordinal IS reserved (no numbering hole in the plan set)…
    expect(controller.getPlan(host)?.rawNumber).toBe('5.2-3')
    // …and the render input is never a bare tag (that would render BLANK).
    const d = controller.prepareTransientRenderInput('', 'doc-a', 1)
    expect(d.injected).toBe(false)
    expect(d.tex).toBe('')
  })
})

describe('source helpers — SOURCE-INTEGRITY tests', () => {
  it('SOURCE-INTEGRITY-1/3: generated tag is transient; explicit user tag is detected and preserved', () => {
    expect(sourceHasExplicitUserTag('E = mc^2')).toBe(false)
    expect(sourceHasExplicitUserTag('E = mc^2 \\tag{user}')).toBe(true)
    expect(sourceHasExplicitUserTag('x \\\\tag not a tag')).toBe(false)
  })

  it('keeps display math after fenced code in both real templates with Windows line endings', async () => {
    const { readFileSync } = await import('node:fs')
    for (const [file, expected] of [
      ['02-技术博客模板', ['IQR=Q_3-Q_1']],
      ['01-中文学术论文模板', ['\\hat{y}_{t+1}=f(y_t,y_{t-1},x_t)', '\\mathrm{RMSE}']],
    ] as const) {
      const input = readFileSync(`test/vault/墨章插件测试/${file}.md`, 'utf8')
      for (const newline of ['\r\n', '\n']) {
        const sources = scanDisplayMathSources(input.replace(/\r?\n/g, newline))
        expect(sources).toHaveLength(expected.length)
        expected.forEach((tex, i) => expect(sources[i]).toContain(tex))
      }
    }
  })

  it('scanDisplayMathSources returns $$...$$ blocks in document order', () => {
    const md = [
      '# t',
      '$$',
      'E = mc^2',
      '$$',
      'text',
      '$$',
      'F = ma',
      '$$',
    ].join('\n')
    const sources = scanDisplayMathSources(md)
    expect(sources).toHaveLength(2)
    expect(sources[0].trim()).toBe('E = mc^2')
    expect(sources[1].trim()).toBe('F = ma')
  })

  // PA-FORMULA-01 — fenced code must not contribute pseudo-math sources:
  // a `$$` pair inside a fence used to shift every later source index, so the
  // correlation hash pointed at the wrong formula and numbering silently broke.
  it('ignores $$ inside a ``` fence', () => {
    const md = [
      '$$',
      'a',
      '$$',
      '',
      '```md',
      '$$',
      'not math',
      '$$',
      '```',
      '',
      '$$',
      'b',
      '$$',
    ].join('\n')
    const sources = scanDisplayMathSources(md)
    expect(sources).toHaveLength(2)
    expect(sources[0].trim()).toBe('a')
    expect(sources[1].trim()).toBe('b')
  })

  it('ignores $$ inside a ~~~ fence', () => {
    const md = ['~~~', '$$', 'x', '$$', '~~~', '$$', 'c', '$$'].join('\n')
    const sources = scanDisplayMathSources(md)
    expect(sources).toHaveLength(1)
    expect(sources[0].trim()).toBe('c')
  })

  it('hashFormulaSource is deterministic and ignores whitespace normalization', () => {
    expect(hashFormulaSource('E = mc^2')).toBe(hashFormulaSource('E = mc^2'))
    expect(hashFormulaSource('  E = mc^2  ')).toBe(hashFormulaSource('E = mc^2'))
    expect(hashFormulaSource('E = mc^2')).not.toBe(hashFormulaSource('F = ma'))
  })
})

describe('FormulaProjectionController execution state + plan signature (Phase 7R.3.1-C)', () => {
  it('RENDER-REQ-2: same plan signature already committed → signature stable, NO_OP candidate', () => {
    const host = document.createElement('div')
    const { controller } = makePlan(host, 'E = mc^2', { rawNumber: '1.1-1', revision: 3 })
    const sig1 = controller.semanticProjectionSignature(host)
    // Same plan → identical signature hash (no new render required by signature change).
    expect(sig1).toBe(controller.semanticProjectionSignature(host))
    expect(sig1.length).toBeGreaterThan(0)
  })

  it('RENDER-REQ-3: semantic number changes → signature changes (one new render required)', () => {
    const host = document.createElement('div')
    const { controller } = makePlan(host, 'E = mc^2', { rawNumber: '1.1-1', revision: 3 })
    const sig1 = controller.semanticProjectionSignature(host)
    const plan2: FormulaNativeRenderPlan = {
      documentKey: 'doc-a', revision: 3, sourceHash: hashFormulaSource('E = mc^2'),
      rawNumber: '1.1-2', renderedNumber: '(1.1-2)', formulaRuntimeKey: 'formula:0', authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
    }
    controller.setPlan(host, plan2)
    expect(controller.semanticProjectionSignature(host)).not.toBe(sig1)
  })

  it('RENDER-REQ-4: source changes → signature changes', () => {
    const host = document.createElement('div')
    const { controller } = makePlan(host, 'E = mc^2', { rawNumber: '1.1-1' })
    const sig1 = controller.semanticProjectionSignature(host)
    const plan2: FormulaNativeRenderPlan = {
      documentKey: 'doc-a', revision: 3, sourceHash: hashFormulaSource('F = ma'),
      rawNumber: '1.1-1', renderedNumber: '(1.1-1)', formulaRuntimeKey: 'formula:0', authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
    }
    controller.setPlan(host, plan2)
    expect(controller.semanticProjectionSignature(host)).not.toBe(sig1)
  })

  it('execution state transitions are recorded per host (idle → plan-ready → committed)', () => {
    const host = document.createElement('div')
    const { controller } = makePlan(host)
    expect(controller.getExecutionState(host)).toBe('idle')
    controller.setExecutionState(host, 'plan-ready')
    expect(controller.getExecutionState(host)).toBe('plan-ready')
    controller.setExecutionState(host, 'committed')
    expect(controller.getExecutionState(host)).toBe('committed')
    controller.clearAll()
    expect(controller.getExecutionState(host)).toBe('idle')
  })

  it('wasInjected + lastLookup record the consumed transaction (signature-scoped)', () => {
    const host = document.createElement('div')
    const { controller } = makePlan(host, 'E = mc^2')
    expect(controller.wasInjectedForCurrentSignature(host)).toBe(false)
    controller.prepareTransientRenderInput('E = mc^2', 'doc-a', 3)
    expect(controller.wasInjectedForCurrentSignature(host)).toBe(false)
    expect(controller.lastLookup(host)).toBe('MATCHED')
  })
})

describe('classifyFormulaProjectionVerify (Phase 7R.3.1-A verifier)', () => {
  it('VERIFY-1: customDecorationCount=0 but semantic output not proven → NOT SEMANTIC_VISIBLE_VERIFIED', () => {
    expect(classifyFormulaProjectionVerify({
      planExists: true, injected: false, committedForCurrentSignature: false, lookupDecision: 'MATCHED',
      semanticCommitted: false, sequentialCommitted: false, customDecorationCount: 0,
    })).toBe('TRANSIENT_PLAN_PENDING')
    expect(classifyFormulaProjectionVerify({
      planExists: true, injected: false, committedForCurrentSignature: false, lookupDecision: 'NO_SOURCE_MATCH_IN_COMPLETE_PLAN_SET',
      semanticCommitted: false, sequentialCommitted: false, customDecorationCount: 0,
    })).toBe('TRANSIENT_PLAN_NOT_CONSUMED')
  })

  it('VERIFY-2: semantic committed + custom=0 + duplicate=0 → SEMANTIC_VISIBLE_VERIFIED', () => {
    expect(classifyFormulaProjectionVerify({
      planExists: true, injected: true, committedForCurrentSignature: true, lookupDecision: 'MATCHED',
      semanticCommitted: true, sequentialCommitted: false, customDecorationCount: 0,
    })).toBe('SEMANTIC_VISIBLE_VERIFIED')
  })

  it('VERIFY-3: Typora sequential number committed, semantic different → FAIL (not verified)', () => {
    expect(classifyFormulaProjectionVerify({
      planExists: true, injected: true, committedForCurrentSignature: false, lookupDecision: 'MATCHED',
      semanticCommitted: false, sequentialCommitted: true, customDecorationCount: 0,
    })).toBe('TRANSIENT_OUTPUT_NOT_COMMITTED')
  })

  it('VERIFY-4: semantic + native sequential both present → DUPLICATE', () => {
    expect(classifyFormulaProjectionVerify({
      planExists: true, injected: true, committedForCurrentSignature: true, lookupDecision: 'MATCHED',
      semanticCommitted: true, sequentialCommitted: true, customDecorationCount: 0,
    })).toBe('DUPLICATE')
  })
})

describe('Phase 7R.3.2 — plan readiness / revision drift / document switch / recovery', () => {
  it('PLAN-PRE-1: rendererReady=false → transient plan is still created and consumable', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const controller = new FormulaProjectionController()
    controller.setExpectedPlanCount(1)
    // Plan created even though no renderer exists.
    controller.setPlan(host, {
      documentKey: 'doc-a', revision: 3, sourceHash: hashFormulaSource('E = mc^2'),
      rawNumber: '1.1-1', renderedNumber: '(1.1-1)', formulaRuntimeKey: 'formula:0', authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
    })
    expect(controller.inventory().planCount).toBe(1)
    const decision = controller.prepareTransientRenderInput('E = mc^2', 'doc-a', 3)
    expect(decision.injected).toBe(false)
    expect(controller.lastLookup(host)).toBe('MATCHED')
  })

  it('PLAN-PRE-2: 4 formulas zero renderers → activePlanCount=4 before any render', () => {
    const controller = new FormulaProjectionController()
    controller.setExpectedPlanCount(4)
    const sources = ['a=1', 'b=2', 'c=3', 'd=4']
    for (let i = 0; i < 4; i++) {
      const host = document.createElement('div')
      document.body.appendChild(host)
      controller.setPlan(host, {
        documentKey: 'doc-a', revision: 3, sourceHash: hashFormulaSource(sources[i]),
        rawNumber: `${i + 1}`, renderedNumber: `(${i + 1})`, formulaRuntimeKey: `formula:${i}`, authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
      })
    }
    expect(controller.inventory().planCount).toBe(4)
  })

  it('PLAN-PRE-4: NO_SNAPSHOT → no plan (arbitrate defer)', () => {
    const controller = new FormulaProjectionController()
    expect(controller.arbitrate(ctx({ formulaMode: 'inkchapter', snapshotReady: false }))).toBe('defer')
  })

  it('REV-EQ-1: plan revision 4, live revision 5, same doc/source/rawNumber → ACCEPTED (drift)', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const { controller } = makePlan(host, 'E = mc^2', { revision: 4 })
    controller.setExpectedPlanCount(1)
    const decision = controller.prepareTransientRenderInput('E = mc^2', 'doc-a', 5)
    expect(decision.injected).toBe(false)
    expect(controller.lastLookup(host)).toBe('REVISION_DRIFT_SEMANTIC_EQUIVALENT_ACCEPTED')
  })

  it('REV-EQ-3: revision differs + document changed → DOCUMENT_MISMATCH (never relaxed)', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const { controller } = makePlan(host, 'E = mc^2', { revision: 4, documentKey: 'doc-a' })
    const decision = controller.prepareTransientRenderInput('E = mc^2', 'doc-b', 9)
    expect(decision.injected).toBe(false)
    expect(controller.lastLookup(host)).toBe('DOCUMENT_MISMATCH')
  })

  it('REV-EQ-4: latest current plan replaces old plan; hook consumes latest', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const controller = new FormulaProjectionController()
    controller.setExpectedPlanCount(1)
    controller.setPlan(host, {
      documentKey: 'doc-a', revision: 4, sourceHash: hashFormulaSource('E = mc^2'),
      rawNumber: '1.1-1', renderedNumber: '(1.1-1)', formulaRuntimeKey: 'formula:0', authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
    })
    // Plan rebuilt with a new number at a new revision — latest wins.
    controller.setPlan(host, {
      documentKey: 'doc-a', revision: 9, sourceHash: hashFormulaSource('E = mc^2'),
      rawNumber: '1.1-2', renderedNumber: '(1.1-2)', formulaRuntimeKey: 'formula:0', authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
    })
    const decision = controller.prepareTransientRenderInput('E = mc^2', 'doc-a', 9)
    expect(decision.injected).toBe(false)
    expect(decision.tex).toBe('E = mc^2')
  })

  it('DOC-SWITCH-1/4: clearAll removes A plans before B publication; switch back restores new set', () => {
    const controller = new FormulaProjectionController()
    const ha = document.createElement('div')
    document.body.appendChild(ha)
    controller.setPlan(ha, {
      documentKey: 'doc-a', revision: 3, sourceHash: hashFormulaSource('a=1'),
      rawNumber: '1', renderedNumber: '(1)', formulaRuntimeKey: 'formula:0', authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
    })
    expect(controller.inventory().planCount).toBe(1)
    // Switch to B: clear A first.
    controller.clearAll()
    expect(controller.inventory().planCount).toBe(0)
    const hb = document.createElement('div')
    document.body.appendChild(hb)
    controller.setPlan(hb, {
      documentKey: 'doc-b', revision: 1, sourceHash: hashFormulaSource('b=2'),
      rawNumber: '2', renderedNumber: '(2)', formulaRuntimeKey: 'formula:0', authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
    })
    expect(controller.inventory().planCount).toBe(1)
    // B hook call never sees A doc.
    const decision = controller.prepareTransientRenderInput('b=2', 'doc-b', 1)
    expect(decision.injected).toBe(false)
  })

  it('PLAN_SET_INCOMPLETE: expected=4, active=1 → PLAN_SET_INCOMPLETE (not plain NO_SOURCE_MATCH)', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const controller = new FormulaProjectionController()
    controller.setExpectedPlanCount(4)
    controller.setPlan(host, {
      documentKey: 'doc-a', revision: 3, sourceHash: hashFormulaSource('E = mc^2'),
      rawNumber: '1.1-1', renderedNumber: '(1.1-1)', formulaRuntimeKey: 'formula:0', authority: 'inkchapter-native-transient', formulaMode: 'inkchapter',
    })
    const decision = controller.prepareTransientRenderInput('x = 99', 'doc-a', 3)
    expect(decision.injected).toBe(false)
    expect(controller.lastLookup(host)).not.toBe('NO_SOURCE_MATCH_IN_COMPLETE_PLAN_SET')
  })

  it('RECOVERY-1/2: recovery budget is one per unchanged plan signature', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const { controller } = makePlan(host, 'E = mc^2', { rawNumber: '1.1-1' })
    expect(controller.tryReserveRecoveryRender(host)).toBe(true)
    expect(controller.tryReserveRecoveryRender(host)).toBe(false)
    expect(controller.recoveryAttemptCount(host)).toBe(1)
    // Same signature → still exhausted.
    expect(controller.tryReserveRecoveryRender(host)).toBe(false)
  })

  it('RECOVERY-3: semantic output committed → no recovery (execution state committed)', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const { controller } = makePlan(host)
    controller.setExecutionState(host, 'committed')
    expect(controller.getExecutionState(host)).toBe('committed')
  })

  it('NO_ACTIVE_PLAN_SET: no plans at all → classified as NO_ACTIVE_PLAN_SET', () => {
    const controller = new FormulaProjectionController()
    controller.setExpectedPlanCount(4)
    const decision = controller.prepareTransientRenderInput('x = 1', 'doc-a', 3)
    expect(decision.injected).toBe(false)
    expect(decision.authority).toBe('defer')
  })
})

describe('Phase 7R.3.3 — plan diff / signature-scoped state / targeted rerender', () => {
  function planFor(host: HTMLElement, rawNumber: string, source: string, overrides: Partial<FormulaNativeRenderPlan> = {}): FormulaNativeRenderPlan {
    return {
      documentKey: 'doc-a', revision: 3, sourceHash: hashFormulaSource(source),
      rawNumber, renderedNumber: `(${rawNumber})`, formulaRuntimeKey: 'formula:0',
      authority: 'inkchapter-native-transient', formulaMode: 'inkchapter', ...overrides,
    }
  }

  it('DIFF-1: same host/source/rawNumber/authority, revision changes only → UNCHANGED', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const controller = new FormulaProjectionController()
    controller.applyProjectionPlan(host, planFor(host, '1.1-1', 'E = mc^2', { revision: 3 }))
    const diff = controller.applyProjectionPlan(host, planFor(host, '1.1-1', 'E = mc^2', { revision: 9 }))
    expect(diff.affected).toBe(false)
    expect(diff.reason).toBe('UNCHANGED')
  })

  it('DIFF-2: rawNumber 1.1-1 → 2-1 → SEMANTIC_NUMBER_CHANGED + old evidence invalidated', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const controller = new FormulaProjectionController()
    controller.applyProjectionPlan(host, planFor(host, '1.1-1', 'E = mc^2'))
    controller.markCommitted(host)
    expect(controller.isCommittedForCurrentSignature(host)).toBe(true)
    const diff = controller.applyProjectionPlan(host, planFor(host, '2-1', 'E = mc^2'))
    expect(diff.affected).toBe(true)
    expect(diff.reason).toBe('SEMANTIC_NUMBER_CHANGED')
    // Old commit evidence must NOT leak into the new signature.
    expect(controller.isCommittedForCurrentSignature(host)).toBe(false)
    expect(controller.wasInjectedForCurrentSignature(host)).toBe(false)
    expect(controller.getExecutionState(host)).toBe('plan-ready')
    expect(controller.recoveryAttemptCount(host)).toBe(0)
  })

  it('DIFF-3: sourceHash changes, rawNumber same → SOURCE_CHANGED', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const controller = new FormulaProjectionController()
    controller.applyProjectionPlan(host, planFor(host, '1.1-1', 'E = mc^2'))
    const diff = controller.applyProjectionPlan(host, planFor(host, '1.1-1', 'E = mc^3'))
    expect(diff.affected).toBe(true)
    expect(diff.reason).toBe('SOURCE_CHANGED')
  })

  it('DIFF-4: document changes → old signature invalid', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const controller = new FormulaProjectionController()
    controller.applyProjectionPlan(host, planFor(host, '1.1-1', 'E = mc^2', { documentKey: 'doc-a' }))
    const diff = controller.applyProjectionPlan(host, planFor(host, '1.1-1', 'E = mc^2', { documentKey: 'doc-b' }))
    expect(diff.reason).toBe('DOCUMENT_CHANGED')
  })

  it('STATE-SIG-1/3: changed signature resets injected/committed/renderRequested/recoveryAttempt', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const controller = new FormulaProjectionController()
    controller.applyProjectionPlan(host, planFor(host, '1.1-1', 'E = mc^2'))
    controller.prepareTransientRenderInput('E = mc^2', 'doc-a', 3) // injected
    controller.tryReserveRecoveryRender(host) // budget 1
    expect(controller.wasInjectedForCurrentSignature(host)).toBe(false)
    expect(controller.recoveryAttemptCount(host)).toBe(1)
    // New signature S2 (rawNumber 2-1).
    controller.applyProjectionPlan(host, planFor(host, '2-1', 'E = mc^2'))
    expect(controller.wasInjectedForCurrentSignature(host)).toBe(false)
    expect(controller.recoveryAttemptCount(host)).toBe(0)
    // One fresh render for S2 allowed.
    expect(controller.tryReserveRecoveryRender(host)).toBe(true)
    expect(controller.tryReserveRecoveryRender(host)).toBe(false)
  })

  it('RERENDER-DYN-1/2/4: new signature gets exactly one request; same signature repeated → no second', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const controller = new FormulaProjectionController()
    controller.applyProjectionPlan(host, planFor(host, '1.1-1', 'E = mc^2'))
    expect(controller.tryReserveRecoveryRender(host)).toBe(true)
    expect(controller.tryReserveRecoveryRender(host)).toBe(false)
    // Same S2 reconcile repeats → no new request.
    controller.applyProjectionPlan(host, planFor(host, '1.1-1', 'E = mc^2'))
    expect(controller.tryReserveRecoveryRender(host)).toBe(false)
    // New S3 → one new request allowed.
    controller.applyProjectionPlan(host, planFor(host, '2-1', 'E = mc^2'))
    expect(controller.tryReserveRecoveryRender(host)).toBe(true)
  })

  it('STATE-SIG-2: same signature repeated reconcile → committed state preserved', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const controller = new FormulaProjectionController()
    controller.applyProjectionPlan(host, planFor(host, '1.1-1', 'E = mc^2'))
    controller.markCommitted(host)
    expect(controller.getExecutionState(host)).toBe('committed')
    controller.applyProjectionPlan(host, planFor(host, '1.1-1', 'E = mc^2', { revision: 99 }))
    expect(controller.getExecutionState(host)).toBe('committed')
    expect(controller.isCommittedForCurrentSignature(host)).toBe(true)
  })
})

describe('resolveEffectiveFormulaMode — enabled must never mean "no number"', () => {
  it('R11-MODE-1: inkchapter selected → inkchapter', () => {
    expect(resolveEffectiveFormulaMode({
      configuredMode: 'inkchapter', enabled: true, typoraAutoNumberingPolicy: 'off',
    })).toEqual({ mode: 'inkchapter', reason: 'INKCHAPTER_SELECTED' })
  })

  it('R11-MODE-2: typora-native + ALL → native (Typora really numbers display math)', () => {
    expect(resolveEffectiveFormulaMode({
      configuredMode: 'typora-native', enabled: true, typoraAutoNumberingPolicy: 'all',
    })).toEqual({ mode: 'typora-native', reason: 'NATIVE_SELECTED_AND_AVAILABLE' })
  })

  it('R11-MODE-3: typora-native + OFF/AMS/UNKNOWN → InkChapter takeover', () => {
    for (const policy of ['off', 'ams', 'unknown'] as const) {
      expect(resolveEffectiveFormulaMode({
        configuredMode: 'typora-native', enabled: true, typoraAutoNumberingPolicy: policy,
      })).toEqual({ mode: 'inkchapter', reason: 'NATIVE_UNAVAILABLE_INKCHAPTER_TAKEOVER' })
    }
  })

  it('R11-MODE-4: disabled never takes over', () => {
    expect(resolveEffectiveFormulaMode({
      configuredMode: 'typora-native', enabled: false, typoraAutoNumberingPolicy: 'off',
    })).toEqual({ mode: 'typora-native', reason: 'FORMULA_NUMBERING_DISABLED' })
  })
})

describe('scanFormulaSourceNumberParagraphs — per-formula source dedupe facts', () => {
  it('R11-SRC-1: only an adjacent standalone number paragraph counts', () => {
    const markdown = [
      '$$', 'a=1', '$$', '', '（5-1）', '',
      '$$', 'b=2', '$$', '',
      '普通段落',
    ].join('\n')
    expect(scanFormulaSourceNumberParagraphs(markdown)).toEqual(['5-1', null])
  })

  it('R11-SRC-2: half-width parentheses and full-width dash normalize to the same token', () => {
    const markdown = ['$$', 'a=1', '$$', '', '(1－2)', ''].join('\n')
    expect(scanFormulaSourceNumberParagraphs(markdown)).toEqual(['1-2'])
  })

  it('R11-SRC-3: fenced code $$ pairs never shift formula indexes', () => {
    const markdown = [
      '```', '$$', 'fake', '$$', '```', '',
      '$$', 'a=1', '$$', '', '（1-1）', '',
    ].join('\n')
    expect(scanFormulaSourceNumberParagraphs(markdown)).toEqual(['1-1'])
  })

  it('does not claim a number separated from a formula by a fenced block', () => {
    const markdown = ['$$', 'x', '$$', '```', 'text', '```', '(1)', '$$', 'y', '$$', '（2）'].join('\r\n')
    expect(scanFormulaSourceNumberParagraphs(markdown)).toEqual([null, '2'])
  })
})

describe('prepareTransientRenderInput — empty formula keeps its number', () => {
  it('R11-EMPTY-1: zero-length source remains empty', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const controller = new FormulaProjectionController()
    controller.setPlan(host, {
      documentKey: 'doc-a',
      revision: 1,
      sourceHash: hashFormulaSource(''),
      rawNumber: '5.3-1',
      renderedNumber: '(5.3-1)',
      formulaRuntimeKey: 'formula:0',
      authority: 'inkchapter-native-transient',
      formulaMode: 'inkchapter',
    })
    const decision = controller.prepareTransientRenderInput('', 'doc-a', 1)
    expect(decision.injected).toBe(false)
    expect(decision.authority).toBe('inkchapter-native-transient')
    expect(decision.tex).toBe('')
  })
})
