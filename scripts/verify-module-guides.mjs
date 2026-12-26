// Keep the user-facing module table in sync with the installable catalog.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = rel => readFileSync(new URL('../' + rel, import.meta.url), 'utf8')
const catalog = JSON.parse(read('src/modules/catalog.json'))
const rows = read('docs/features/README.md').split(/\r?\n/).filter(line => line.startsWith('|['))
const list = keys => keys.join('、') || '—'
assert.equal(rows.length, catalog.length, 'module guide count')
const pages = new Map()
for (const { id, name, required, optional, settings, provides, resources } of catalog) {
  const entry = 'src/modules/' + id + '-entry.ts'
  assert.ok(resources.includes(entry), entry)
  const hits = rows.filter(row => row.split('|')[3] === '[' + id + '](../../' + entry + ')')
  assert.equal(hits.length, 1, id)
  const [, guide, action, , deps, config, services] = hits[0].split('|')
  const match = /^\[([^\]]+)\]\(([a-z-]+\.md)\)$/.exec(guide)
  assert.equal(match?.[1], name, id)
  assert.ok(action.trim(), id + ': entry point')
  assert.equal(deps, list(Object.keys(required)) + (optional.length ? '（' + list(optional) + '）' : ''), id)
  assert.equal(config, list(settings), id)
  assert.equal(services, list(provides), id)
  const page = match[2]
  if (!pages.has(page)) pages.set(page, [])
  pages.get(page).push(id)
}
for (const [page, ids] of pages) {
  const text = read('docs/features/' + page)
  assert.match(text, /^# .+/)
  if (ids.length > 1) {
    for (const id of ids) assert.ok(text.split(/\r?\n/).some(line => line.startsWith('### ') && line.endsWith(' · ' + id)), id)
  }
}
console.log(catalog.length + ' modules, ' + pages.size + ' linked guides verified')
