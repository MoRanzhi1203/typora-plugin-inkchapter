/** Local installer dialog only. Not part of the developer or document command tables. */
import { workspace } from './development-workspace.mjs'
import { issueAuthority,reviewAuthority,revokeAuthority } from './installation-grant.mjs'

try {
  const chunks = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    bytes += chunk.length
    if (bytes > 32768) throw Error('INVALID_REQUEST')
    chunks.push(chunk)
  }
  const request = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  let result
  if (request.action === 'revoke') result = await revokeAuthority(request.grant)
  else if (request.action === 'review') result = await reviewAuthority(await workspace(),request)
  else if (request.action === 'authorize' && ['action,allowRollback,config,instance,jobs','action,allowRollback,config,future,instance,jobs'].includes(Object.keys(request).sort().join())) {
    result = await issueAuthority(await workspace(),request)
  }
  else throw Error('INVALID_REQUEST')
  console.log(JSON.stringify({result}))
} catch (error) {
  const reason = /^[A-Z_]{3,64}$/.test(error.message) ? error.message : 'INSTALLATION_AUTHORITY_UNAVAILABLE'
  console.log(JSON.stringify({error:reason}))
  process.exitCode = 1
}
