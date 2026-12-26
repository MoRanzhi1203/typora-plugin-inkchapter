export const layoutDefaults = {
  width: 1200, scale: 2, horizontal: 48, vertical: 40, paper: 'A4', landscape: false,
  margin: 25, background: 'inherit', caption: 87.5, gap: 6, group: 16,
  bodyWidth: 0, bodyFont: 0,
}
export type Layout = typeof layoutDefaults
export type PageLayout = Partial<Pick<Layout,'paper'|'landscape'|'margin'>>
export const paperSizes: Record<string, number[]> = { A4: [210, 297], A3: [297, 420], Letter: [215.9, 279.4] }
export const bounds = {
  width: [400, 3200], scale: [1, 3], horizontal: [0, 160], vertical: [0, 240], margin: [5, 60],
  caption: [70, 120], gap: [0, 24], group: [8, 64],
  bodyWidth: [0, 390], bodyFont: [0, 24],
}
export function checkedLayout(input: Layout): Layout {
  const value = { ...layoutDefaults, ...input }
  for (const [key, [min, max]] of Object.entries(bounds)) {
    const n = value[key as keyof Layout]
    if (typeof n !== 'number' || !Number.isInteger(key==='caption'?n*2:n) || n < min || n > max) throw Error('排版数值超出范围')
  }
  if (typeof value.landscape !== 'boolean' || typeof value.background !== 'string' || !['inherit','light','dark'].includes(value.background) ||
    typeof value.paper !== 'string' || !Object.hasOwn(paperSizes, value.paper) || value.group <= value.gap ||
    value.width - 2 * value.horizontal < 300 || (value.bodyWidth && value.bodyWidth < 60) ||
    (value.bodyFont && value.bodyFont < 8)) throw Error('请检查纸张、正文宽度及题注间距')
  return value
}
