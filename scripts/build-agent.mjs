import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

if (process.platform !== 'win32') throw Error('The local connector requires Windows')
const out = path.resolve('artifacts/agent')
await mkdir(out, { recursive: true })
execFileSync('dotnet', ['publish', 'tools/inkchapter-broker', '-c', 'Release', '-o', out], { stdio: 'inherit', windowsHide: true })
await build({ entryPoints: ['tools/inkchapter-mcp/index.mjs'], bundle: true, platform: 'node', target: 'node20',
  format: 'cjs', outfile: path.join(out, 'inkchapter-mcp.cjs'), legalComments: 'eof' })
await writeFile(path.join(out, 'connector.json'), JSON.stringify({ version: '1.38.0', protocol: '1.4' }) + '\n')
