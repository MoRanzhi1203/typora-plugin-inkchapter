import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { connectorVersion, protocol } from '../src/agent-bridge/protocol.ts'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

if (process.platform !== 'win32') throw Error('The local connector requires Windows')
const read = async name => JSON.parse(await readFile(path.join('tools','inkchapter-mcp',name),'utf8'))
const [pkg,lock] = await Promise.all([read('package.json'),read('package-lock.json')])
if ([pkg.version,lock.version,lock.packages?.['']?.version].some(v => v !== connectorVersion)) throw Error('VERSION_INCOMPATIBLE')
const out = path.resolve('artifacts/agent')
await mkdir(out, { recursive: true })
execFileSync('dotnet', ['publish', 'tools/inkchapter-broker', '-c', 'Release', '-o', out], { stdio: 'inherit', windowsHide: true })
await build({ entryPoints: ['tools/inkchapter-mcp/index.mjs'], bundle: true, platform: 'node', target: 'node20',
  format: 'cjs', outfile: path.join(out, 'inkchapter-mcp.cjs'), legalComments: 'eof' })
await build({ entryPoints: ['tools/inkchapter-mcp/setup.mjs'], bundle: true, platform: 'node', target: 'node20',
  format: 'cjs', outfile: path.join(out, 'inkchapter-setup.cjs'), legalComments: 'eof' })
await writeFile(path.join(out, 'connector.json'), JSON.stringify({ version: connectorVersion, protocol }) + '\n')
