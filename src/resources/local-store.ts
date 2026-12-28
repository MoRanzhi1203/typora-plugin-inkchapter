import * as fs from 'fs'
import * as path from 'path'
import { randomUUID } from 'crypto'
import { fileKey } from '../infrastructure/document-file-watch'
import { asBytes, digest, sampleDisk } from '../infrastructure/document-version-io'
import { cancelled, checkPath, checkSize } from './model'
import type { ResourceStore, Version } from './model'

const info = (file:string) => fs.lstatSync(file,{ throwIfNoEntry:false })
export function directory(dir:string, create = false) {
  const root = path.parse(dir).root
  if (!root || path.resolve(dir) !== dir || dir.startsWith('\\\\')) throw Error('INVALID_PATH')
  let current = root
  for (const part of dir.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current,part)
    if (!info(current) && create) {
      try { fs.mkdirSync(current,{ mode:0o700 }) } catch (e) { if (!info(current)) throw e }
    }
    const s = info(current)
    if (!s?.isDirectory() || s.isSymbolicLink() || fileKey(fs.realpathSync.native(current)) !== fileKey(current))
      throw Error('INVALID_PATH')
  }
  return dir
}

export function readRegular(file:string) {
  directory(path.dirname(file))
  const stat = info(file)
  if (!stat) return
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw Error('INVALID_PATH')
  checkSize(stat.size)
  return sampleDisk(file)
}

export class LocalStore implements ResourceStore {
  readonly capabilities = { writable:true, history:false, remove:false, atomicMove:false }
  constructor(readonly root:string, private signal?:AbortSignal) { directory(root) }
  resolve(file:string) { return path.join(this.root,checkPath(file)) }
  async list(folder:string) {
    cancelled(this.signal)
    const dir = directory(path.join(this.root,checkPath(folder,true)))
    const files:Version[] = [], folders:string[] = []
    for (const entry of fs.readdirSync(dir,{ withFileTypes:true })) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
      if (entry.isDirectory()) folders.push(entry.name)
      else if (entry.isFile()) {
        const item = await this.stat(folder ? folder + '/' + entry.name : entry.name)
        if (item) files.push(item)
      }
    }
    return { files,folders }
  }
  async stat(file:string) {
    cancelled(this.signal)
    const target = this.resolve(file)
    if (!info(path.dirname(target))) return
    const sample = readRegular(target)
    if (sample) return { path:file, version:sample.version.sha, size:sample.bytes.length }
  }
  async read(file:string, expected?:string) {
    cancelled(this.signal)
    const sample = readRegular(this.resolve(file))
    if (!sample) throw Error('MISSING_FILE')
    if (expected !== undefined && expected !== sample.version.sha) throw Error('LOCAL_CONFLICT')
    return sample.bytes
  }
  async put(file:string, bytes:Buffer, expected?:string) {
    checkSize(bytes.length)
    cancelled(this.signal)
    const target = this.resolve(file), dir = directory(path.dirname(target),true)
    const stage = path.join(dir,'.ink-' + randomUUID()), lock = target + '.ink-lock'
    const held = fs.openSync(lock,'wx',0o600)
    const owner = fs.fstatSync(held,{ bigint:true })
    let staged:fs.BigIntStats | undefined
    try {
      const initial = readRegular(target)
      if (initial?.version.sha !== expected) throw Error('LOCAL_CONFLICT')
      const fd = fs.openSync(stage,'wx',0o600)
      try {
        staged = fs.fstatSync(fd,{ bigint:true })
        fs.writeFileSync(fd,asBytes(bytes))
        fs.fsyncSync(fd)
      } finally { fs.closeSync(fd) }
      const version = digest(bytes)
      if (readRegular(stage)?.version.sha !== version) throw Error('READBACK_FAILED')
      cancelled(this.signal)
      const current = readRegular(target)?.version
      if (current?.sha !== expected || current?.physical !== initial?.version.physical ||
        fs.lstatSync(lock,{ bigint:true }).ino !== owner.ino) throw Error('LOCAL_CONFLICT')
      if (initial) fs.renameSync(stage,target)
      else { fs.linkSync(stage,target); fs.unlinkSync(stage) }
      staged = undefined
      if (readRegular(target)?.version.sha !== version) throw Error('READBACK_FAILED')
      return { path:file, size:bytes.length, version }
    } finally {
      fs.closeSync(held)
      directory(dir)
      if (staged && fs.lstatSync(stage,{ bigint:true,throwIfNoEntry:false })?.ino === staged.ino) fs.unlinkSync(stage)
      if (fs.lstatSync(lock,{ bigint:true,throwIfNoEntry:false })?.ino === owner.ino) fs.unlinkSync(lock)
    }
  }
}
