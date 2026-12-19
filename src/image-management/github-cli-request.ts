import { execFile } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import type { githubContentsRequest, GitHubJsonResponse } from './github-connection-test'

type Input = Omit<Parameters<typeof githubContentsRequest>[0], 'token'>
/** Explicit local choice only. Do not resolve a command from the vault or PATH. */
export function githubCli() {
  if (process.platform !== 'win32' || !process.env.ProgramFiles) return
  const exe = path.join(process.env.ProgramFiles, 'GitHub CLI', 'gh.exe')
  try {
    if (path.isAbsolute(exe) && fs.statSync(exe).isFile() && !path.relative(fs.realpathSync.native(exe), exe)) return exe
  } catch { /* optional installation */ }
}
export function cliRequest(input: Input): Promise<GitHubJsonResponse> {
  const exe = githubCli()
  if (!exe || input.signal?.aborted || !/^\/repos\/[\w-]+\/[\w.-]+(?:\/|$)/.test(input.path) || /[{}\r\n]/.test(input.path))
    throw Error('ACCESS_UNVERIFIED')
  const args = ['api', '--hostname', 'github.com', '--include', '--method', input.create ? 'PUT' : 'GET', input.path]
  if (input.create) args.push('--input', '-')
  const env: NodeJS.ProcessEnv = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' }
  for (const key of ['SystemRoot','USERPROFILE','APPDATA','LOCALAPPDATA','GH_CONFIG_DIR','HTTPS_PROXY','NO_PROXY','TEMP','TMP']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return new Promise((resolve,reject) => {
    const fail = () => reject(Error('ACCESS_UNVERIFIED'))
    const child = execFile(exe, args, { cwd: path.dirname(exe), env, windowsHide: true, signal: input.signal,
      timeout: 25000, maxBuffer: (input.maxBytes ?? 512 * 1024) + 32768, encoding: 'utf8' }, (error, stdout) => {
      const status = Number(/^HTTP\/[\d.]+ (\d{3})\b/.exec(stdout)?.[1])
      if (error && status === 404 && !input.create) return resolve({ status, json: null })
      if (error || status !== (input.create ? 201 : 200)) return fail()
      const start = stdout.search(/\r?\n\r?\n/)
      if (start < 0) return fail()
      try { resolve({ status, json: JSON.parse(stdout.slice(start)) }) } catch { fail() }
    })
    child.stdin?.on('error', fail)
    child.stdin?.end(input.create ? JSON.stringify(input.create) : undefined)
  })
}
