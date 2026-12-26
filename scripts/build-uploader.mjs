import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

/** Both package formats bind the renderer to the same standalone Node adapter. */
export async function buildUploader(production = true) {
  const result = await build({
    absWorkingDir: fileURLToPath(new URL('../',import.meta.url)),
    entryPoints:['src/image-management/upload-cli.ts'],outfile:'upload-cli.cjs',write:false,
    format:'cjs',platform:'node',target:'node18',bundle:true,minify:production,sourcemap:production ? false : 'inline',
  })
  const bytes = result.outputFiles[0].contents
  return { bytes,hash:createHash('sha256').update(bytes).digest('hex') }
}
