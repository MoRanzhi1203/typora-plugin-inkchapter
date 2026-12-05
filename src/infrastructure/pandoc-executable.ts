/**
 * Locate the Pandoc executable for InkChapter's own DOCX export.
 *
 * Typora does NOT bundle Pandoc; a normal install on Windows lives under
 * `C:\Program Files\Pandoc` but may be missing from the Typora process PATH.
 * The plugin's own export command resolves it explicitly instead of relying on
 * the host environment.
 *
 * Pure path resolution: no process is started here.
 */

import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

export interface PandocEnvironment {
  platform?: string
  env?: Record<string, string | undefined>
  home?: string
}

/** Every candidate path, in priority order. `PANDOC_PATH` always wins. */
export function pandocCandidates(input: PandocEnvironment = {}): string[] {
  const platform = input.platform ?? process.platform
  const env = input.env ?? process.env
  const home = input.home ?? os.homedir()
  const separator = platform === 'win32' ? ';' : ':'
  const exe = platform === 'win32' ? 'pandoc.exe' : 'pandoc'
  const candidates: string[] = []

  const explicit = (env.PANDOC_PATH ?? '').trim()
  if (explicit !== '') candidates.push(explicit)

  const pathDirs = (env.PATH ?? env.Path ?? '').split(separator)
  for (const dir of pathDirs) {
    const trimmed = dir.trim().replace(/^"|"$/g, '')
    if (trimmed !== '') candidates.push(path.join(trimmed, exe))
  }

  if (platform === 'win32') {
    const programFiles = env.ProgramFiles ?? env.PROGRAMFILES ?? 'C:\\Program Files'
    const programFilesX86 = env['ProgramFiles(x86)'] ?? env.PROGRAMFILES_X86 ?? 'C:\\Program Files (x86)'
    const localAppData = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local')
    const appData = env.APPDATA ?? path.join(home, 'AppData', 'Roaming')
    candidates.push(
      path.join(programFiles, 'Pandoc', exe),
      path.join(programFilesX86, 'Pandoc', exe),
      path.join(localAppData, 'Pandoc', exe),
      path.join(appData, 'Pandoc', exe),
      path.join(home, 'AppData', 'Local', 'Pandoc', exe),
    )
  } else {
    candidates.push(
      '/usr/local/bin/pandoc',
      '/opt/homebrew/bin/pandoc',
      '/usr/bin/pandoc',
      path.join(home, '.local', 'bin', 'pandoc'),
    )
  }

  return [...new Set(candidates)]
}

/** First existing executable path, or null. */
export function resolvePandocExecutable(input: PandocEnvironment = {}): string | null {
  for (const candidate of pandocCandidates(input)) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
    } catch {
      // try the next candidate
    }
  }
  return null
}
