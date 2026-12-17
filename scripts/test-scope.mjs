import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const args = process.argv.slice(2)
if (!args.length || args[0].startsWith('-') || !args[0].trim()) {
 console.error('请先指定测试文件或模块路径，再附加 Vitest 筛选条件。完整回归请使用 pnpm test:t3。')
 process.exit(2)
}
const runner = fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url))
const result = spawnSync(process.execPath, [runner, 'run', ...args], { stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
