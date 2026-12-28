import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { createNativeContext } from '../tools/inkchapter-mcp/native-context.mjs'

const require = createRequire(new URL('../tools/inkchapter-mcp/package.json', import.meta.url))
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { Server } = require('@modelcontextprotocol/sdk/server/index.js')
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js')
const { ListRootsRequestSchema } = require('@modelcontextprotocol/sdk/types.js')

const windows = process.platform === 'win32'
const base = windows ? 'C:\\inkchapter-synthetic' : '/inkchapter-synthetic'
const project = name => path.join(base, name)
const root = name => pathToFileURL(project(name)).href
const rootList = (...uris) => ({ roots: uris.map(uri => ({ uri })) })
const info = name => ({ name, version: '0.0.0-synthetic' })

async function withPeer(name, capabilities, test) {
  const client = new Client(info(name), { capabilities })
  const server = new Server(info('inkchapter-context-test'))
  let changes = 0
  const context = createNativeContext(server, () => { changes += 1 })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    return await test({ client, context, changes: () => changes })
  } finally {
    context.dispose()
    await client.close()
    await server.close()
  }
}

function expectLocal(snapshot) {
  assert.equal(snapshot.source, 'local')
  assert.deepEqual(snapshot.roots, [])
}

function gate() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

const associations = []
for (const product of ['codex', 'trae', 'dsh']) {
  await withPeer(product, { roots: {} }, async ({ client, context, changes }) => {
    let reply = rootList(root('B') + '/', root('A # 中'))
    let requests = 0
    client.setRequestHandler(ListRootsRequestSchema, () => {
      requests += 1
      return reply
    })
    const first = await context.snapshot(product)
    assert.equal(first.client, product)
    assert.match(first.association, /^[0-9a-f]{32}$/)
    assert.ok(Number.isSafeInteger(first.generation) && first.generation > 0)
    assert.equal(first.source, 'roots')
    assert.deepEqual(first.roots, [project('A # 中'), project('B')])
    associations.push(first.association)
    first.roots.length = 0
    reply = rootList(root('A # 中'), root('B'))
    const same = await context.snapshot(product)
    assert.equal(requests, 2)
    assert.deepEqual(same.roots, [project('A # 中'), project('B')])
    assert.equal(same.generation, first.generation)
    assert.equal(changes(), 0)

    reply = rootList(root('C'))
    const changed = await context.snapshot(product)
    assert.equal(changed.generation, same.generation + 1)
    assert.equal(changed.association, same.association)
    assert.equal(changes(), 1)
    assert.deepEqual(changed.roots, [project('C')])

    reply = rootList()
    const empty = await context.snapshot(product)
    expectLocal(empty)
    assert.equal(empty.generation, changed.generation + 1)
    assert.equal(changes(), 2)
  })
}
assert.equal(new Set(associations).size, 3)

await withPeer('dsh', {}, async ({ client, context, changes }) => {
  let requests = 0
  client.fallbackRequestHandler = () => {
    requests += 1
    return rootList(root('unused'))
  }
  expectLocal(await context.snapshot('dsh'))
  expectLocal(await context.snapshot('dsh'))
  assert.equal(requests, 0)
  assert.equal(changes(), 0)
  await assert.rejects(context.snapshot('ide'), { code: 'CONTEXT_UNSUPPORTED' })
})

await withPeer('codex', { roots: {} }, async ({ client, context, changes }) => {
  const prefix = windows ? 'file:///C:/inkchapter-synthetic/' : 'file:///inkchapter-synthetic/'
  const rejected = [
    'https://example.invalid/project',
    'file://server/share/project',
    'file://localhost/inkchapter-synthetic/project',
    'file:////server/share/project',
    'file://user@server/share/project',
    'file:///C:relative',
    prefix + 'project?ignored',
    prefix + 'project#ignored',
    prefix + 'project raw space',
    prefix + 'nested//project',
    prefix + 'nested/../project',
    prefix + '%2e/project',
    prefix + 'nested/%2E./project',
    prefix + '%252e%252e/project',
    prefix + 'project%2Fother',
    prefix + 'project%5cother',
    prefix + 'project\\other',
    prefix + 'project%00',
    prefix + 'project%0a',
    prefix + 'project%C0%AF',
    prefix + 'project%zz',
    prefix + 'a'.repeat(256),
    prefix + ('a'.repeat(240) + '/').repeat(18),
  ]
  if (windows) rejected.push(prefix + 'nul.txt', prefix + 'trailing%20', prefix + 'trailing.', prefix + 'file:stream')

  let reply = rootList(...Array.from({ length: 8 }, (_, index) => root('project-' + index)))
  client.setRequestHandler(ListRootsRequestSchema, () => reply)
  assert.equal((await context.snapshot('codex')).roots.length, 8)
  for (const uri of rejected) {
    reply = rootList(root('valid'), uri)
    expectLocal(await context.snapshot('codex'))
  }
  reply = rootList(root('same'), root('same') + '/')
  expectLocal(await context.snapshot('codex'))
  if (windows) {
    reply = rootList(root('same'), root('SAME'))
    expectLocal(await context.snapshot('codex'))
  }
  reply = rootList(...Array.from({ length: 9 }, (_, index) => root('project-' + index)))
  expectLocal(await context.snapshot('codex'))
  assert.equal(changes(), 1)
})

await withPeer('trae', { roots: { listChanged: true } }, async ({ client, context, changes }) => {
  const started = gate()
  const pending = gate()
  let reply = rootList(root('before'))
  client.setRequestHandler(ListRootsRequestSchema, (_request, { signal }) => {
    if (!reply) {
      started.resolve(signal)
      return pending.promise
    }
    return reply
  })
  const first = await context.snapshot('trae')
  reply = undefined
  const stale = assert.rejects(context.snapshot('trae'), { code: 'CONTEXT_CHANGED' })
  const clientSignal = await started.promise
  await client.sendRootsListChanged()
  await stale
  await setImmediate()
  assert.equal(clientSignal.aborted, true)
  assert.equal(changes(), 1)
  pending.resolve(rootList(root('stale')))

  reply = rootList(root('before'))
  const next = await context.snapshot('trae')
  assert.deepEqual(next.roots, first.roots)
  assert.equal(next.generation, first.generation + 1)
  assert.equal(changes(), 1)

  const closing = gate()
  const outstanding = gate()
  client.setRequestHandler(ListRootsRequestSchema, (_request, { signal }) => {
    closing.resolve(signal)
    return outstanding.promise
  })
  const closed = assert.rejects(context.snapshot('trae'), { code: 'CONTEXT_CLOSED' })
  const closingSignal = await closing.promise
  context.dispose()
  await closed
  await client.sendRootsListChanged()
  await setImmediate()
  assert.equal(closingSignal.aborted, true)
  outstanding.resolve(rootList(root('closed')))
  assert.equal(changes(), 1)
  await assert.rejects(context.snapshot('trae'), { code: 'CONTEXT_CLOSED' })
})

await withPeer('dsh', { roots: {} }, async ({ client, context, changes }) => {
  const pending = gate()
  const started = gate()
  client.setRequestHandler(ListRootsRequestSchema, () => {
    started.resolve()
    return pending.promise
  })
  const stale = assert.rejects(context.snapshot('dsh'), { code: 'CONTEXT_CHANGED' })
  await started.promise
  client.setRequestHandler(ListRootsRequestSchema, () => rootList(root('newer')))
  const newer = await context.snapshot('dsh')
  pending.resolve(rootList(root('ambiguous')))
  await stale
  assert.equal(changes(), 1)
  const next = await context.snapshot('dsh')
  assert.equal(next.generation, newer.generation + 1)
  assert.deepEqual(next.roots, newer.roots)
})

await withPeer('codex', { roots: {} }, async ({ client, context, changes }) => {
  client.setRequestHandler(ListRootsRequestSchema, () => rootList(root('before')))
  const first = await context.snapshot('codex')
  const abort = new AbortController()
  const started = gate()
  const pending = gate()
  client.setRequestHandler(ListRootsRequestSchema, (_request, { signal }) => {
    started.resolve(signal)
    return pending.promise
  })
  const cancelled = assert.rejects(context.snapshot('codex', abort.signal), { code: 'CANCELLED' })
  const clientSignal = await started.promise
  abort.abort()
  await cancelled
  await setImmediate()
  assert.equal(clientSignal.aborted, true)
  await assert.rejects(context.snapshot('codex', abort.signal), { code: 'CANCELLED' })
  assert.equal(changes(), 0)
  pending.resolve(rootList(root('aborted')))

  const timedOut = gate()
  client.setRequestHandler(ListRootsRequestSchema, () => timedOut.promise)
  const timeout = await context.snapshot('codex', AbortSignal.timeout(4000))
  expectLocal(timeout)
  assert.equal(timeout.generation, first.generation + 1)
  assert.equal(changes(), 1)
  timedOut.resolve(rootList(root('too-late')))

  client.setRequestHandler(ListRootsRequestSchema, () => { throw Error('synthetic roots unavailable') })
  expectLocal(await context.snapshot('codex'))
  client.setRequestHandler(ListRootsRequestSchema, () => ({ roots: [null] }))
  expectLocal(await context.snapshot('codex'))
  assert.equal(changes(), 1)
})

console.log('Native project context passed SDK roots, fallback, URI validation, cancellation, timeout, and invalidation checks')
