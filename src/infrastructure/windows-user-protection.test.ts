import { expect,it } from 'vitest'
import { randomUUID } from 'crypto'
import { defaultDpapiRunner,clientTrustProtection } from './windows-user-protection'

it.runIf(process.platform==='win32')('round-trips synthetic Unicode only in the matching CurrentUser purpose',async()=>{
  const sample=JSON.stringify({sample:'合成授权记录',id:randomUUID()})
  const old=await defaultDpapiRunner.protect(sample)
  const trust=await clientTrustProtection.protect(sample)
  expect(trust).not.toContain(sample)
  expect(await clientTrustProtection.unprotect(trust)).toBe(sample)
  expect(await defaultDpapiRunner.unprotect(old)).toBe(sample)
  await expect(clientTrustProtection.unprotect(old)).rejects.toThrow('DPAPI_UNPROTECT_FAILED')
  await expect(defaultDpapiRunner.unprotect(trust)).rejects.toThrow('DPAPI_UNPROTECT_FAILED')
  await expect(clientTrustProtection.unprotect(trust.slice(0,-8))).rejects.toThrow('DPAPI_UNPROTECT_FAILED')
},30000)
