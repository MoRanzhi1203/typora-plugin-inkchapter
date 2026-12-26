import { spawn } from 'child_process'
import * as path from 'path'

// ── DPAPI 子进程 ─────────────────────────────────────────────────────

const entropy = '$entropy = if ($payload.trust -eq "migration") { [Text.Encoding]::ASCII.GetBytes("InkChapter/SettingsMigration/v1") } elseif ($payload.trust -eq "installer") { [Text.Encoding]::ASCII.GetBytes("InkChapter/InstallationGrant/v1") } elseif ($payload.trust) { [Text.Encoding]::ASCII.GetBytes("InkChapter/ClientTrust/v1") } else { $null }'
const PROTECT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)',
  '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
  'Add-Type -AssemblyName System.Security',
  '$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json',
  entropy,
  '$plain = [Text.Encoding]::UTF8.GetBytes([string]$payload.secret)',
  '$cipher = [Security.Cryptography.ProtectedData]::Protect($plain, $entropy, "CurrentUser")',
  '[Console]::Out.Write([Convert]::ToBase64String($cipher))',
].join('; ')

const UNPROTECT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)',
  '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
  'Add-Type -AssemblyName System.Security',
  '$payload = [Console]::In.ReadToEnd() | ConvertFrom-Json',
  entropy,
  '$cipher = [Convert]::FromBase64String([string]$payload.cipher)',
  '$plain = [Security.Cryptography.ProtectedData]::Unprotect($cipher, $entropy, "CurrentUser")',
  '[Console]::Out.Write([Convert]::ToBase64String($plain))',
].join('; ')

const DPAPI_TIMEOUT_MS = 10_000
const MAX_CIPHER_CHARS = 256 * 1024

export interface DpapiRunner {
  protect(secret: string): Promise<string>
  unprotect(cipher: string): Promise<string>
}

interface PowerShellResult {
  code: number | null
  stdout: string
}

function runPowerShell(script: string, payload: Record<string, string>): Promise<PowerShellResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      path.join(process.env.SystemRoot || 'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    )
    let stdout = ''
    let settled = false
    const finish = (code: number | null): void => {
      if (settled) return
      settled = true
      resolve({ code, stdout })
    }
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      child.kill()
      reject(error)
    }
    const timer = setTimeout(() => fail(new Error('DPAPI_TIMEOUT')), DPAPI_TIMEOUT_MS)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length + chunk.length > (payload.trust === 'migration' ? 12 * 1024 * 1024 : MAX_CIPHER_CHARS)) {
        fail(new Error('DPAPI_OUTPUT_TOO_LARGE'))
        return
      }
      stdout += chunk
    })
    // stderr 只丢弃：DPAPI 错误信息不包含 Token，但也不回传给上层，避免任何泄露面。
    child.stderr.resume()
    child.stdin.on('error',()=>fail(new Error('DPAPI_STDIN_FAILED')))
    child.on('error', () => fail(new Error('DPAPI_SPAWN_FAILED')))
    child.on('close', code => {
      clearTimeout(timer)
      finish(code)
    })
    try {
      child.stdin.end(JSON.stringify(payload))
    } catch {
      fail(new Error('DPAPI_STDIN_FAILED'))
    }
  })
}

/** 默认 DPAPI 执行器；非 Windows 或缺少 PowerShell 时抛错，由 store 映射为不可用。 */
function windowsProtection(trust:string):DpapiRunner {
  return {
    async protect(secret: string): Promise<string> {
      if (process.platform !== 'win32') throw new Error('DPAPI_PLATFORM_UNSUPPORTED')
      const result = await runPowerShell(PROTECT_SCRIPT, { secret,trust })
      const cipher = result.stdout.trim()
      if (result.code !== 0 || !cipher) throw new Error('DPAPI_PROTECT_FAILED')
      return cipher
    },
    async unprotect(cipher: string): Promise<string> {
      if (process.platform !== 'win32') throw new Error('DPAPI_PLATFORM_UNSUPPORTED')
      const result = await runPowerShell(UNPROTECT_SCRIPT, { cipher,trust })
      const encoded = result.stdout.trim()
      if (result.code !== 0 || !encoded) throw new Error('DPAPI_UNPROTECT_FAILED')
      const bytes = Buffer.from(encoded, 'base64')
      try {
        return bytes.toString('utf8')
      } finally {
        bytes.fill(0)
      }
    },
  }
}

export const defaultDpapiRunner=windowsProtection('')
export const clientTrustProtection=windowsProtection('client-trust')
export const installationProtection=windowsProtection('installer')
export const migrationProtection=windowsProtection('migration')
