import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { protocol } from '../src/agent-bridge/protocol.ts'

const exe = fileURLToPath(new URL('../artifacts/agent/InkChapterBroker.exe', import.meta.url))
const processes = []
function launch(...args) {
  const child = spawn(exe, args, { windowsHide: true, stdio: ['pipe','pipe','inherit'] })
  const closed = once(child, 'close')
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const next = async () => {
    const timeout = setTimeout(() => child.kill(), 6000)
    try {
      const result = await lines.next()
      assert.equal(result.done, false, 'Broker closed before responding')
      return result.value
    } finally { clearTimeout(timeout) }
  }
  const send = line => child.stdin.write(line + '\n')
  const item = { child, closed, send, next }
  processes.push(item)
  return item
}
async function open() {
  const broker = launch('serve')
  const [ready, version, route] = (await broker.next()).split(' ')
  assert.equal(ready, 'READY')
  assert.equal(version, protocol)
  assert.match(route, /^[0-9a-f]{32}$/)
  const client = launch('connect', route)
  client.send('{}')
  const [id, frame] = (await broker.next()).split(' ')
  assert.match(id, /^[0-9a-f]{32}$/)
  assert.equal(frame, '{}')
  return {
    broker, client, id,
    async reserve(keys, expected) {
      const key = randomBytes(16).toString('hex')
      broker.send(['RESERVE',id,key,...keys].join(' '))
      assert.equal(await broker.next(), 'RESERVED ' + key + ' ' + expected)
    },
    async release() {
      broker.send('RELEASE ' + id)
      broker.send('PING')
      assert.equal(await broker.next(), 'PONG')
    },
  }
}

try {
  const a = await open(), b = await open()
  const keys = () => [randomBytes(32).toString('hex'),randomBytes(32).toString('hex')]
  const doc = keys(), other = keys()
  await a.reserve(doc,'OK')
  await b.reserve(doc,'DENIED')
  await b.reserve([doc[0],other[1]],'DENIED')
  await b.reserve([other[0],doc[1]],'DENIED')
  await b.reserve(other,'OK')
  await b.release()
  await a.release()
  await b.reserve(doc,'OK')
  await a.reserve(doc,'DENIED')
  b.client.child.stdin.end()
  assert.equal(await b.broker.next(), b.id + ' -')
  await a.reserve(doc,'OK')
  a.broker.child.kill()
  await a.broker.closed
  const c = await open()
  await c.reserve(doc,'OK')
  console.log('PASS: route, file and path exclusion, independent target, release, disconnect and process exit')
} finally {
  for (const { child } of processes) if (child.exitCode == null && !child.signalCode) child.kill()
  await Promise.all(processes.map(p => p.closed))
}
