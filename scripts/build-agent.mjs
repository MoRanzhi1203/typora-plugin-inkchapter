import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { connectorVersion, protocol } from '../src/agent-bridge/protocol.ts'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

if (process.platform !== 'win32') throw Error('The local connector requires Windows')
const read = async name => JSON.parse(await readFile(path.join('tools','inkchapter-mcp',name),'utf8'))
const [pkg,lock] = await Promise.all([read('package.json'),read('package-lock.json')])
if ([pkg.version,lock.version,lock.packages?.['']?.version].some(v => v !== connectorVersion)) throw Error('VERSION_INCOMPATIBLE')
// Restricted launchers can omit folders that NuGet uses to resolve its settings.
const env = {...process.env}
const windowsFolders = [['APPDATA','ApplicationData'],['ProgramFiles(x86)','ProgramFilesX86']]
const missingFolders = windowsFolders.filter(([key])=>!process.env[key] &&
  (key!=='ProgramFiles(x86)' || !process.env.ProgramFiles && !process.env.ProgramW6432))
if (missingFolders.length) {
  if (!path.isAbsolute(process.env.SystemRoot ?? '')) throw Error('Windows system folder is unavailable')
  const powershell = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
  for (const [key,folder] of missingFolders) {
    const value = execFileSync(powershell,['-NoProfile','-NonInteractive','-Command',
      "[Environment]::GetFolderPath('"+folder+"')"],{encoding:'utf8',timeout:10000,windowsHide:true}).trim()
    if (!path.isAbsolute(value)) throw Error('Windows known folder is unavailable: '+folder)
    env[key] = value
  }
}
const out = path.resolve('artifacts/agent')
await mkdir(out, { recursive: true })
execFileSync('dotnet', ['publish', 'tools/inkchapter-broker', '-c', 'Release', '-o', out], { env, stdio: 'inherit', windowsHide: true })
execFileSync('dotnet', ['publish', 'tools/inkchapter-review', '-c', 'Release', '-o', out], { env, stdio: 'inherit', windowsHide: true })
await build({ entryPoints: ['tools/inkchapter-mcp/index.mjs'], bundle: true, platform: 'node', target: 'node20',
  format: 'cjs', outfile: path.join(out, 'inkchapter-mcp.cjs'), legalComments: 'eof' })
await build({ entryPoints: ['tools/inkchapter-mcp/setup.mjs'], bundle: true, platform: 'node', target: 'node20',
  format: 'cjs', outfile: path.join(out, 'inkchapter-setup.cjs'), legalComments: 'eof' })
await writeFile(path.join(out, 'connector.json'), JSON.stringify({ version: connectorVersion, protocol }) + '\n')
