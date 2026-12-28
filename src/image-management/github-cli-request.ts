import { execFile } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import { contentsBody,type ContentsWrite,type GitHubJsonResponse } from './github-connection-test'

type Input = { path:string; signal?:AbortSignal; maxBytes?:number } & ContentsWrite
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
  const body = contentsBody(input)
  const allowed = (!body && input.path === '/user') || /^\/repos\/[\w-]+\/[\w.-]+(?:\/|$)/.test(input.path)
  if (!exe || input.signal?.aborted || !allowed || /[{}\r\n]/.test(input.path)) throw Error('ACCESS_UNVERIFIED')
  const args = ['api', '--hostname', 'github.com', '--include', '--method', input.remove ? 'DELETE' : body ? 'PUT' : 'GET', input.path]
  if (body) args.push('--input', '-')
  const env: NodeJS.ProcessEnv = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1' }
  for (const key of ['SystemRoot','USERPROFILE','APPDATA','LOCALAPPDATA','GH_CONFIG_DIR','HTTPS_PROXY','NO_PROXY','TEMP','TMP']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return new Promise((resolve,reject) => {
    const fail = () => reject(Error('ACCESS_UNVERIFIED'))
    const child = execFile(exe, args, { cwd: path.dirname(exe), env, windowsHide: true, signal: input.signal,
      timeout: 25000, maxBuffer: (input.maxBytes ?? 512 * 1024) + 32768, encoding: 'utf8' }, (error, stdout) => {
      const status = Number(/^HTTP\/[\d.]+ (\d{3})\b/.exec(stdout)?.[1])
      if (status >= 400 && status < 600) {
        const header = stdout.split(/\r?\n\r?\n/, 1)[0]
        const limited = /^(?:x-ratelimit-remaining:\s*0\s*$|retry-after:)/im.test(header)
        return resolve({ status, json: null, limited })
      }
      if (error && !input.signal?.aborted && !status) {
        if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(Error('GITHUB_RESPONSE_TOO_LARGE'))
        return reject(Error(error.killed ? 'GITHUB_TIMEOUT' : 'GITHUB_NETWORK_ERROR'))
      }
      if (error || status !== (input.create ? 201 : 200)) return fail()
      const start = stdout.search(/\r?\n\r?\n/)
      if (start < 0) return fail()
      try { resolve({ status, json: JSON.parse(stdout.slice(start)) }) } catch { fail() }
    })
    child.stdin?.on('error', fail)
    child.stdin?.end(body)
  })
}
