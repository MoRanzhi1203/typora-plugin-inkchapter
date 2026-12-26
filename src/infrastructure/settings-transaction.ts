import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { randomBytes } from 'crypto'
import { Buffer } from 'buffer'
import { fileKey } from './document-file-watch.ts'
import { sampleDisk } from './document-version-io.ts'

const limit = 4 * 1024 * 1024
const fail = (): never => { throw Error('CONFIG_CONFLICT') }
const stat = (file: string) => fs.lstatSync(file,{ bigint: true, throwIfNoEntry: false })
function directory(dir: string) {
  if (!path.isAbsolute(dir) || path.resolve(dir) !== dir || dir.startsWith('\\\\')) fail()
  let parent = path.parse(dir).root
  for (const part of dir.slice(parent.length).split(path.sep).filter(Boolean)) {
    parent = path.join(parent,part)
    const item = stat(parent)
    if (!item?.isDirectory() || item.isSymbolicLink() || fileKey(fs.realpathSync.native(parent)) !== fileKey(parent)) fail()
  }
}
function read(file: string) {
  const info = stat(file)
  if (!info) return undefined
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n || info.size > BigInt(limit)) return fail()
  const { bytes, version } = sampleDisk(file)
  if (version.encoding !== 'utf8') return fail()
  return { text: bytes.toString('utf8'), key: [version.physical,version.sha,version.modified].join(':') }
}

// The Windows framework can mount its own global folder as a junction. Never
// resolve arbitrary vault links or use a link destination as the write target.
function settingsRoot(root: string, globalConfig: boolean) {
  if (!globalConfig || process.platform !== 'win32') return root
  const home = os.homedir()
  const roaming = process.env.APPDATA || path.join(home,'AppData','Roaming')
  const plugins = path.join(roaming,'Typora','plugins')
  if (path.resolve(root) !== root || fileKey(root) !== fileKey(path.join(plugins,'settings')) ||
      !stat(plugins)?.isSymbolicLink()) return root
  directory(path.dirname(plugins))
  const expected = path.join(home,'.typora','community-plugins')
  const target = fs.readlinkSync(plugins)
  if (!path.isAbsolute(target) || fileKey(target) !== fileKey(expected) ||
      fileKey(fs.realpathSync.native(plugins)) !== fileKey(expected)) return fail()
  return path.join(expected,'settings')
}

/** A fixed destination, never a client path. The supplied snapshots contain only own
 * settings. Keep the cooperative lock across comparison, activation and readback. */
export function commitSettings(configDir: string, before: string, after: string, activate: () => void, globalConfig = false) {
  const root = settingsRoot(configDir,globalConfig)
  directory(root)
  const dir = path.join(root,'data'), name = 'ranzhi.inkchapter.json'
  if (!stat(dir)) fs.mkdirSync(dir,{ mode: 0o700 })
  directory(dir)
  publish(path.join(dir,name),after,() => {
    activate()
    if (settingsRoot(configDir,globalConfig) !== root) fail()
  },initial => initial ? JSON.stringify(JSON.parse(initial.text)) === before : !Object.keys(JSON.parse(before).settings).length)
}

/** Captions are document data, never a caller-selected path. A read cannot create directories. */
function captionPath(root: string, name: string, create: boolean) {
  if (!name.endsWith('.json') || /[\\/:*?"<>|\u0000-\u001f]/.test(name) || name === '.json') return fail()
  directory(root)
  let dir = root
  for (const part of ['.typora','inkchapter','captions']) {
    dir = path.join(dir,part)
    if (!stat(dir)) {
      if (!create) return undefined
      fs.mkdirSync(dir,{ mode:0o700 })
    }
    directory(dir)
  }
  return path.join(dir,name)
}
export function readCaptionFile(root: string, name: string) {
  const file = captionPath(root,name,false)
  return file ? read(file) : undefined
}
export function commitCaptionFile(root: string, name: string, version: string | undefined, after: string, check: () => void) {
  const file = captionPath(root,name,true)
  if (!file) return fail()
  publish(file,after,check,initial => initial?.key === version)
}
function publish(file: string, after: string, activate: () => void, matches: (initial: ReturnType<typeof read>) => boolean) {
  const dir = path.dirname(file), lock = file + '.lock'
  const payload = JSON.stringify(JSON.parse(after),null,2)
  if (Buffer.byteLength(payload) > limit) return fail()
  const stage = file + '.' + randomBytes(16).toString('hex') + '.tmp'
  const held = fs.openSync(lock,'wx',0o600)
  const ours = fs.fstatSync(held,{ bigint: true })
  let temp: fs.BigIntStats | undefined
  try {
    const initial = read(file)
    if (!matches(initial)) fail()
    const fd = fs.openSync(stage,'wx',0o600)
    try {
      temp = fs.fstatSync(fd,{ bigint: true })
      fs.writeFileSync(fd,payload)
      fs.fsyncSync(fd)
    } finally { fs.closeSync(fd) }
    const staged = read(stage)
    if (staged?.text !== payload) return fail()
    activate()
    directory(dir)
    if (stat(lock)?.ino !== ours.ino || read(stage)?.key !== staged.key || read(file)?.key !== initial?.key) fail()
    fs.renameSync(stage,file)
    temp = undefined
    try {
      if (read(file)?.text !== payload) fail()
    } catch { throw Error('CONFIG_UNCONFIRMED') }
  } finally {
    fs.closeSync(held)
    // A changed entry is not ours. An orphan cannot authorize another transaction.
    try {
      directory(dir)
      if (temp && stat(stage)?.ino === temp.ino) fs.unlinkSync(stage)
      if (stat(lock)?.ino === ours.ino) fs.unlinkSync(lock)
    } catch { console.error('[InkChapter] 配置临时文件清理未确认') }
  }
}
