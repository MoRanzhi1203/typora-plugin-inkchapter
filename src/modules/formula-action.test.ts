import { it, expect } from 'vitest'
import { hashFormulaSource } from '../heading-numbering/display-formula-source'
import { formulaAction } from './formula-action'

it('rejects stale or partial projections without treating literal examples as formulas', () => {
  const markdown = '~~~\n$$z$$\n~~~\n\n$$x$$\n\n$$y$$'
  const plans = ['x','y'].map((tex,i) => ({ sourceHash: hashFormulaSource(tex), renderedNumber: '(' + (i+1) + ')' }))
  const action = formulaAction(() => markdown,() => plans)
  expect(action.execute({}).items).toMatchObject([{ projected: '(1)', aligned: true },{ projected: '(2)', aligned: true }])
  plans[0].sourceHash = hashFormulaSource('edited')
  expect(action.execute({}).items).toMatchObject([{ projected: '', aligned: false },{ projected: '', aligned: false }])
  plans.shift()
  expect(action.execute({}).items).toMatchObject([{ projected: '' },{ projected: '' }])
})
