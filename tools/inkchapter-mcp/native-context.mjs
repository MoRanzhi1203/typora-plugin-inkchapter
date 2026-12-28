import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { RootsListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'

const rootsChangedMethod = RootsListChangedNotificationSchema.shape.method.value
const rootsTimeoutMs = 1000
const maxRoots = 8
const maxUriBytes = 4096
const windows = process.platform === 'win32'

function localRoot(uri) {
  // Inspect the raw path before a URL parser can collapse dot segments or reinterpret separators.
  if (typeof uri !== 'string' || !uri.startsWith('file:///') || Buffer.byteLength(uri) > maxUriBytes) return
  const raw = uri.slice('file:///'.length)
  if (/[^a-z\d._~!$&'()*+,;=:@%/-]/i.test(raw)) return
  const parts = raw.split('/')
  if (parts.at(-1) === '') parts.pop()
  let drive = ''
  if (windows) {
    if (!/^[a-z]:\//i.test(raw)) return
    drive = parts.shift().toUpperCase()
  }

  let segments
  try {
    segments = parts.map(part => decodeURIComponent(part))
  } catch {
    return
  }
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || /[:/\\\x00-\x1f\x7f]|%[\da-f]{2}/i.test(segment)) return
    if ((windows ? segment.length : Buffer.byteLength(segment)) > 255) return
    if (windows && (/[*?"<>|]|[. ]$/.test(segment) ||
        /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(segment))) return
  }
  return drive + path.sep + segments.join(path.sep)
}

function localRoots(result) {
  if (!Array.isArray(result?.roots) || result.roots.length > maxRoots) return []
  const seen = new Set()
  const roots = []
  for (const { uri } of result.roots) {
    const root = localRoot(uri)
    if (!root) return []
    const key = windows ? root.toLowerCase() : root
    if (seen.has(key)) return []
    seen.add(key)
    roots.push(root)
  }
  return roots.sort()
}

function contextError(code) {
  return Object.assign(new Error(code), { code })
}

export function createNativeContext(server, onChanged) {
  const association = randomBytes(16).toString('hex')
  let generation = 1
  let epoch = new AbortController()
  let issued = 0n
  let applied = 0n
  let current
  let availability='unsupported'
  let closed = false

  function invalidate() {
    const previous = epoch
    if (generation === Number.MAX_SAFE_INTEGER) {
      dispose()
    } else {
      generation += 1
      current = undefined
      epoch = new AbortController()
      previous.abort()
    }
    onChanged()
  }

  server.setNotificationHandler(RootsListChangedNotificationSchema, () => {
    if (!closed && server.getClientCapabilities()?.roots) invalidate()
  })

  async function snapshot(client, signal) {
    if (closed) throw contextError('CONTEXT_CLOSED')
    if (signal?.aborted) throw contextError('CANCELLED')
    if (client !== 'codex' && client !== 'trae' && client !== 'dsh') throw contextError('CONTEXT_UNSUPPORTED')

    const request = ++issued
    const started = epoch
    let roots = []
    let result='unsupported'
    if (server.getClientCapabilities()?.roots) {
      const requestSignal = AbortSignal.any(signal ? [started.signal, signal] : [started.signal])
      try {
        const reply=await server.listRoots(undefined, { signal: requestSignal, timeout: rootsTimeoutMs })
        roots = localRoots(reply)
        result=roots.length?'available':Array.isArray(reply?.roots) && !reply.roots.length?'empty':'invalid'
      } catch {
        result='unavailable'
        // A missing or unusable roots response supplies no project context.
      }
    }

    if (closed) throw contextError('CONTEXT_CLOSED')
    if (signal?.aborted) throw contextError('CANCELLED')
    if (started !== epoch) throw contextError('CONTEXT_CHANGED')

    const changed = current && (current.client !== client || current.roots.length !== roots.length ||
      current.roots.some((root, index) => root !== roots[index]))
    if (changed) invalidate()
    if (closed) throw contextError('CONTEXT_CLOSED')
    if (request < applied) throw contextError('CONTEXT_CHANGED')

    applied = request
    availability=result
    current = { client, association, generation, source: roots.length ? 'roots' : 'local', roots }
    return { ...current, roots: [...roots] }
  }

  function dispose() {
    if (closed) return
    closed = true
    current = undefined
    epoch.abort()
    server.removeNotificationHandler(rootsChangedMethod)
  }

  return { snapshot, dispose, availability:()=>availability }
}
