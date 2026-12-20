import { randomBytes } from 'crypto'
import { record } from '../core/contract-schema'
import { CapabilityError } from '../core/capability-registry'
import { academic, chineseSizes, typography, type Typography } from './document-typography'

export const base = 'inkchapter.layout.typography'
export const templatesKey = base + '.templates'
// Keep legacy keys readable. Upgrade only the scope the user explicitly saves.
export function savedTypography(previous: Partial<Typography>, changes: Partial<Typography>) {
  const merged: Record<string,unknown> = {...previous,...changes,version:2}
  for (const key of ['theme','latinBold','eastAsiaBold','westernBold']) delete merged[key]
  return merged
}

export type Level = 'global' | 'folder' | 'doc'
export const targetKey = (path:string, level:Level) => level === 'global' ? base : base + ':' +
  (level === 'folder' ? path.replace(/[\\/][^\\/]+$/,'') : path)
export const exclusiveTypography = <T>(work:() => T | Promise<T>):Promise<T> => navigator.locks.request(base,work)
const levels = ['global','folder','doc'] as const
const bad = (): never => { throw new CapabilityError('INVALID_REQUEST') }
const stale = (): never => { throw new CapabilityError('STALE_PLAN') }
const invalidStore = (): never => { throw new CapabilityError('CAPABILITY_UNAVAILABLE') }
const read = (raw:string | null) => {
  if (raw === null) return {}
  if (raw.length > 1024 * 1024) return invalidStore()
  try { const data:unknown = JSON.parse(raw); if (record(data)) return data } catch { /* leave the original untouched */ }
  return invalidStore()
}
const has = (data:object,key:string) => Object.prototype.hasOwnProperty.call(data,key)
function patch(data:unknown) {
  if (!record(data) || !Object.keys(data).length) return bad()
  const changes:Record<string,unknown> = {}
  for (const [key,raw] of Object.entries(data)) {
    if (!has(academic,key)) return bad()
    const n = (key === 'size' || key === 'cellSize') && typeof raw === 'string' && has(chineseSizes,raw)
      ? chineseSizes[raw as keyof typeof chineseSizes] : raw
    if (key === 'tocDepth' && !Number.isInteger(n) || typography({ [key]:n })[key as keyof Typography] !== n) return bad()
    changes[key] = n
  }
  return changes as Partial<Typography>
}
function known(data:Record<string,unknown>) {
  const entries = Object.entries(data).filter(([key]) => has(academic,key))
  return entries.length ? patch(Object.fromEntries(entries)) : {}
}
function validName(name:unknown):name is string {
  return typeof name === 'string' && name.length > 0 && name.length <= 48 && name === name.trim() &&
    !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(name) && !['__proto__','prototype','constructor'].includes(name)
}
interface Command { method?:string; target?:string; name?:string; settings?:Record<string,unknown>; configVersion?:string }
interface Frame { path:string; generation:number; raw:(string | null)[]; token:string }
const token = () => randomBytes(16).toString('hex')
const keys = (file:string) => [...levels.map(scope => targetKey(file,scope)),templatesKey]
export const capture = (file:string) => keys(file).map(key => localStorage.getItem(key))
export const equal = (a:(string|null)[],b:(string|null)[]) => a.every((value,index) => value === b[index])
/** One connection. Only projected fields leave the host; previous raw values stay here for undo. */
export class TypographyPreferences {
  private frame?:Frame
  private undo?:{ index:number; value:string|null }
  constructor(private current:()=>string,private refresh:()=>void,private busy:()=>boolean) {}
  private sample(file:string,generation:number,expected?:string) {
    if (!file || this.current() !== file) return invalidStore()
    const raw = capture(file)
    if (!this.frame || this.frame.path !== file || this.frame.generation !== generation || !equal(raw,this.frame.raw)) {
      this.undo = undefined
      this.frame = { path:file,generation,raw,token:token() }
    }
    if (expected !== undefined && expected !== this.frame.token) return stale()
    return this.frame
  }
  inspect(file:string,generation:number,offset=0,configVersion?:string,name?:string) {
    if (offset && !configVersion || name !== undefined && (!validName(name) || offset)) return bad()
    const { raw,token } = this.sample(file,generation,configVersion)
    const layers = levels.map((_,i) => known(read(raw[i])))
    const stored = read(raw[3]), names = Object.keys(stored).filter(validName)
    if (offset > names.length || name !== undefined && (!has(stored,name) || !record(stored[name]))) return bad()
    return { status:'INSPECTED',configVersion:token,global:layers[0],folder:layers[1],doc:layers[2],effective:typography(...layers),
      academic,chineseSizes,templates:names.slice(offset,offset+40),nextOffset:offset+40 < names.length ? offset+40 : null,
      ...(name !== undefined && { template:typography(known(stored[name] as Record<string,unknown>)) }),canUndo:!!this.undo }
  }
  async lock<T>(work:()=>Promise<T>) { return exclusiveTypography<T>(work) }
  commit(file:string,generation:number,cmd:Command,shared:boolean,guard:()=>void) {
    const { method,target,name,settings,configVersion } = cmd
    if (!configVersion || this.busy()) return invalidStore()
    const { raw } = this.sample(file,generation,configVersion)
    const book = read(raw[3])
    let index:number, value:string|null
    if (method === 'undo') {
      if (target || name !== undefined || settings || !this.undo) return bad()
      ;({ index,value } = this.undo)
    } else if (method === 'create' || method === 'delete') {
      if (!shared) throw new CapabilityError('PERMISSION_DENIED')
      if (target || !validName(name)) return bad()
      index = 3
      if (method === 'create') {
        if (has(book,name)) return bad()
        book[name] = typography(this.inspect(file,generation,0,configVersion).effective,settings ? patch(settings) : {})
      } else {
        if (settings || !has(book,name) || !record(book[name])) return bad()
        delete book[name]
      }
      value = JSON.stringify(book)
    } else {
      index = levels.indexOf(target as Level)
      if (index < 0) return bad()
      if (method === 'reset' && name === undefined && !settings) value = null
      else {
        let changes:Partial<Typography>
        if (method === 'patch' && name === undefined) changes = patch(settings)
        else if (method === 'academic' && name === undefined && !settings) changes = academic
        else if (method === 'apply' && validName(name) && !settings && has(book,name) && record(book[name])) {
          changes = typography(known(book[name]))
        } else return bad()
        value = JSON.stringify(savedTypography(read(raw[index]),changes))
      }
    }
    if (!shared && index !== 2) throw new CapabilityError('PERMISSION_DENIED')
    if (value && value.length > 1024 * 1024) throw new CapabilityError('LIMIT_EXCEEDED')
    const key = keys(file)[index], before = raw[index], expected = raw.slice()
    expected[index] = value
    guard()
    this.sample(file,generation,configVersion)
    if (this.busy()) return invalidStore()
    if (before === value) return { ...this.inspect(file,generation),status:'UNCHANGED' }
    try {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key,value)
      this.refresh()
      guard()
      if (this.current() !== file || !equal(expected,capture(file))) throw Error()
      this.frame = { path:file,generation,raw:expected,token:token() }
      this.undo = method === 'undo' ? undefined : { index,value:before }
      return { ...this.inspect(file,generation,0,this.frame.token),status:'PREFERENCE_VERIFIED' }
    } catch { this.frame = this.undo = undefined; throw new CapabilityError('READBACK_FAILED') }
  }
}
