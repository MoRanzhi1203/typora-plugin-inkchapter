/**
 * 本地图库目录校验与初始化（P1-b）。
 *
 * 原则：
 * - 只检查、不擅自创建：`inspectImageLibraryTarget` 永不写盘。
 * - 创建必须显式调用 `initializeImageLibrary`，并遵守「非空目录需确认」。
 * - 任何失败都返回结构化原因，不抛出到 UI 之外。
 */

import * as fs from 'fs/promises'
import { constants } from 'fs'
import { migrationPathExists } from './migration-path-exists'
import * as path from 'path'
import { execFile } from 'child_process'
import { validateImageLibraryPath } from './image-settings'

export const IMAGE_LIBRARY_MARKER = '.inkchapter-image-library.json'
export const IMAGE_LIBRARY_MARKER_SCHEMA_VERSION = 1

export type LibraryInspectionCode =
  | 'EMPTY_PATH'
  | 'INVALID_PATH'
  | 'DRIVE_MISSING'
  | 'NOT_A_DIRECTORY'
  | 'NOT_WRITABLE'
  | 'EXISTING_LIBRARY'
  | 'DIRECTORY_NOT_EMPTY'
  | 'PATH_MISSING'
  | 'READY'

export interface LibraryInspection {
  ok: boolean
  code: LibraryInspectionCode
  normalizedPath: string | null
  exists: boolean
  isDirectory: boolean
  writable: boolean | null
  freeBytes: number | null
  entryCount: number | null
  hasLibraryMarker: boolean
  warnings: string[]
}

interface StatFsLike {
  bsize: number
  bavail: number
}

const NODE_STATFS_BSIZE = 4096

function emptyInspection(code: LibraryInspectionCode, rawPath: string | null): LibraryInspection {
  return {
    ok: false,
    code,
    normalizedPath: rawPath,
    exists: false,
    isDirectory: false,
    writable: null,
    freeBytes: null,
    entryCount: null,
    hasLibraryMarker: false,
    warnings: [],
  }
}

/** 纯函数：解析 PowerShell 输出的可用字节数；无效返回 null。 */
export function parsePowerShellFreeBytes(stdout: string | null | undefined): number | null {
  if (typeof stdout !== 'string') return null
  const trimmed = stdout.replace(/\r/g, '').trim()
  if (!trimmed) return null
  const value = Number(trimmed)
  return Number.isFinite(value) && value >= 0 ? value : null
}

function driveLetterOf(target: string): string | null {
  const match = /^([a-zA-Z]):[\\/]/.exec(target)
  return match ? match[1].toUpperCase() : null
}

/**
 * Typora 自带 Node 可能没有 `fs.statfs`（运行时实测为 undefined）。
 * 回退到 PowerShell 查询固定磁盘剩余空间；失败返回 null（只影响展示，不阻断校验）。
 */
function readFreeBytesViaPowerShell(target: string): Promise<number | null> {
  const letter = driveLetterOf(target)
  if (!letter) return Promise.resolve(null)
  const command = `$d = Get-PSDrive -Name '${letter}' -ErrorAction SilentlyContinue; if ($d) { [Console]::Out.Write($d.Free) }`
  return new Promise(resolve => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { windowsHide: true, timeout: 10 * 1000, maxBuffer: 16 * 1024 },
      (error, stdout) => {
        resolve(error ? null : parsePowerShellFreeBytes(stdout))
      },
    )
  })
}

async function readFreeBytes(target: string): Promise<number | null> {
  const candidate = fs as unknown as { statfs?: (value: string) => Promise<StatFsLike> }
  if (typeof candidate.statfs === 'function') {
    try {
      const stats = await candidate.statfs(target)
      const blockSize = Number.isFinite(stats.bsize) && stats.bsize > 0 ? stats.bsize : NODE_STATFS_BSIZE
      return stats.bavail * blockSize
    } catch {
      // 继续尝试 PowerShell 回退
    }
  }
  return readFreeBytesViaPowerShell(target)
}

async function probeWritable(directory: string): Promise<boolean> {
  try { await fs.access(directory, constants.W_OK); return true }
  catch { return false }
}

async function driveExists(normalizedPath: string): Promise<boolean> {
  const root = path.parse(normalizedPath).root
  if (!/^[a-zA-Z]:[\\/]?$/.test(root)) return true // UNC / 其他根由目标 stat 判定
  try {
    await fs.stat(root)
    return true
  } catch {
    return false
  }
}

/** 检查一个候选图库目录是否可用；不创建目录、不写业务文件。 */
export async function inspectImageLibraryTarget(rawPath: string): Promise<LibraryInspection> {
  const validation = validateImageLibraryPath(rawPath)
  if (!validation.ok || !validation.normalized) {
    return emptyInspection(validation.code === 'EMPTY' ? 'EMPTY_PATH' : 'INVALID_PATH', null)
  }
  const normalizedPath = validation.normalized

  if (!await driveExists(normalizedPath)) return emptyInspection('DRIVE_MISSING', normalizedPath)

  let stats
  try {
    stats = await fs.lstat(normalizedPath)
    if (stats.isSymbolicLink()) return emptyInspection('INVALID_PATH', normalizedPath)
    if (stats.isDirectory()) await migrationPathExists(normalizedPath, true)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT') {
      try { if (!await migrationPathExists(normalizedPath, true)) return emptyInspection('PATH_MISSING', normalizedPath) }
      catch { /* A missing child under a redirected parent is not a new gallery. */ }
    }
    return emptyInspection('INVALID_PATH', normalizedPath)
  }

  if (!stats.isDirectory()) {
    return { ...emptyInspection('NOT_A_DIRECTORY', normalizedPath), exists: true }
  }

  let entryCount: number | null = null
  let hasLibraryMarker = false
  try {
    const entries = await fs.readdir(normalizedPath, { withFileTypes: true })
    entryCount = entries.length
    hasLibraryMarker = entries.some(entry => entry.isFile() && entry.name === IMAGE_LIBRARY_MARKER)
  } catch {
    return emptyInspection('INVALID_PATH', normalizedPath)
  }

  const writable = await probeWritable(normalizedPath)
  const freeBytes = await readFreeBytes(normalizedPath)

  const warnings: string[] = []
  if (!writable) warnings.push('NOT_WRITABLE')
  if (!hasLibraryMarker && (entryCount ?? 0) > 0) warnings.push('DIRECTORY_NOT_EMPTY')
  if (freeBytes !== null && freeBytes < 100 * 1024 * 1024) warnings.push('LOW_FREE_SPACE')

  let code: LibraryInspectionCode
  if (!writable) code = 'NOT_WRITABLE'
  else if (hasLibraryMarker) code = 'EXISTING_LIBRARY'
  else if ((entryCount ?? 0) > 0) code = 'DIRECTORY_NOT_EMPTY'
  else code = 'READY'

  return {
    ok: writable,
    code,
    normalizedPath,
    exists: true,
    isDirectory: true,
    writable,
    freeBytes,
    entryCount,
    hasLibraryMarker,
    warnings,
  }
}

export interface InitializeImageLibraryOptions {
  /** 非空且无墨章标记时是否允许直接接管；默认 false。 */
  allowNonEmpty?: boolean
  now?: Date
}

export interface InitializeImageLibraryResult {
  ok: boolean
  inspection: LibraryInspection
  markerCreated: boolean
  error?: string
}

function markerPayload(now: Date): string {
  return JSON.stringify({
    schemaVersion: IMAGE_LIBRARY_MARKER_SCHEMA_VERSION,
    createdBy: 'inkchapter',
    createdAt: now.toISOString(),
  }, null, 2)
}

/** Publish only a new marker. Never replace another window's marker, even
 * if it appeared after inspection. Verify both identity and bytes. */
export async function createLibraryMarker(root:string,now:Date,dispatch?:()=>void) {
  const target = path.join(root,IMAGE_LIBRARY_MARKER), payload = markerPayload(now)
  if (!await migrationPathExists(root, true)) throw Error('INVALID_PATH')
  dispatch?.()
  const handle = await fs.open(target,'wx',0o600)
  try {
    const original = await handle.stat({ bigint:true })
    await handle.writeFile(payload,'utf8')
    await handle.sync()
    const current = await fs.lstat(target,{ bigint:true })
    if (!current.isFile() || current.nlink !== 1n || current.dev !== original.dev || current.ino !== original.ino ||
      await fs.readFile(target,'utf8') !== payload) throw Error('MARKER_UNCONFIRMED')
  } finally { await handle.close() }
}

/** 显式初始化图库：创建目录、写入标记；非空目录必须显式允许。 */
export async function initializeImageLibrary(
  rawPath: string,
  options: InitializeImageLibraryOptions = {},
): Promise<InitializeImageLibraryResult> {
  const before = await inspectImageLibraryTarget(rawPath)
  if (!before.ok && before.code !== 'PATH_MISSING') {
    return { ok: false, inspection: before, markerCreated: false, error: before.code }
  }

  const normalizedPath = before.normalizedPath
  if (!normalizedPath) {
    return { ok: false, inspection: before, markerCreated: false, error: 'INVALID_PATH' }
  }

  if (!before.exists) {
    try {
      if (!await migrationPathExists(normalizedPath, true)) await fs.mkdir(normalizedPath, { recursive: true })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code ?? 'MKDIR_FAILED'
      return {
        ok: false,
        inspection: await inspectImageLibraryTarget(normalizedPath),
        markerCreated: false,
        error: code,
      }
    }
  }

  const current = await inspectImageLibraryTarget(normalizedPath)
  if (!current.ok) {
    return { ok: false, inspection: current, markerCreated: false, error: current.code }
  }
  if (current.code === 'DIRECTORY_NOT_EMPTY' && options.allowNonEmpty !== true) {
    return { ok: false, inspection: current, markerCreated: false, error: 'DIRECTORY_NOT_EMPTY' }
  }

  if (current.hasLibraryMarker) {
    return { ok: true, inspection: current, markerCreated: false }
  }

  try {
    await createLibraryMarker(normalizedPath,options.now ?? new Date())
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code ?? 'MARKER_WRITE_FAILED'
    return { ok: false, inspection: current, markerCreated: false, error: code }
  }

  const after = await inspectImageLibraryTarget(normalizedPath)
  return { ok: after.ok, inspection: after, markerCreated: true, error: after.ok ? undefined : after.code }
}
