export function markdownColumns(markdown:string | readonly string[], plan:{ objects: readonly { kind: string; startLine: number }[] }) {
  const lines=typeof markdown === 'string' ? markdown.split(/\r\n?|\n/) : markdown
  return plan.objects.filter(o=>o.kind==='table').map(o=>{
    const row=lines[o.startLine]?.trim().replace(/^\||\|$/g,'') ?? ''
    return row.split('|').map(part=>{
      const cell=part.trim()
      if (!/^:?-+:?$/.test(cell)) return ''
      return cell.endsWith(':') ? cell.startsWith(':')?'center':'right' : cell.startsWith(':')?'left':''
    })
  })
}
