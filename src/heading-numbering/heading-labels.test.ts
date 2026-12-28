// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('keeps projected numbers in title typography without overriding the native badge elsewhere', () => {
  const style = document.createElement('style')
  style.textContent = readFileSync('src/heading-numbering/heading-labels.scss', 'utf8')
  document.head.append(style)
  try {
    const selector = 'body:not(.typora-sourceview-on) #write > :is(h1,h2,h3,h4,h5,h6).inkchapter-numbered-heading[data-inkchapter-heading-number]::before'
    const number = Array.from(style.sheet!.cssRules).find((rule): rule is CSSStyleRule =>
      rule instanceof CSSStyleRule && rule.selectorText === selector,
    )!
    expect(number).toBeDefined()
    for (const [property, value] of Object.entries({
      font: 'inherit', border: '0', padding: '0', float: 'none',
      position: 'static', 'vertical-align': 'baseline',
    })) expect(number.style.getPropertyValue(property).replace(/^0px$/, '0')).toBe(value)
  } finally { style.remove() }
})
