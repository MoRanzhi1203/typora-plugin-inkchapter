import type { HeadingNumberPersistencePlan } from './heading-number-persistence'

export function exportHeadingPrefixes(headingPlan: HeadingNumberPersistencePlan) {
  return headingPlan.headings.map(item => {
    const marker = /^ {0,3}#{1,6}[ \t]+/.exec(item.before)?.[0] ?? ''
    const prefix = item.action === 'write' && item.after.endsWith(item.before.slice(marker.length))
      ? item.after.slice(marker.length, marker.length + item.after.length - item.before.length) : ''
    return { level: item.level, prefix }
  })
}
