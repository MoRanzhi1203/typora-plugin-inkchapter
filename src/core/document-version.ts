/** M10: byte identity, decoded text and the host's LF/CRLF transport are distinct. */
export interface ContentVersion {
  sha: string
  text: string | null
  size: number
  encoding: 'utf8' | 'utf8-bom' | 'unknown'
  eol: 'LF' | 'CRLF' | 'CR' | 'mixed' | 'none'
}
export interface FileVersion extends ContentVersion {
  document: string
  physical: string
  modified: string
}
export type VersionState = 'normal' | 'dirty' | 'external' | 'conflict' | 'synchronized' | 'missing' | 'unknown' | 'identity' | 'unverified'

export function sameDisk(a: FileVersion, b: FileVersion): boolean {
  return a.document === b.document && a.physical === b.physical && a.sha === b.sha
}

export function versionState(base: FileVersion | undefined, local: ContentVersion, disk: FileVersion): VersionState {
  if (!disk.text || !local.text) return 'unknown'
  if (!base) return local.text === disk.text ? 'synchronized' : 'unverified'
  if (base.document !== disk.document) return 'identity'
  if (sameDisk(base, disk)) return local.text === disk.text ? 'normal' : 'dirty'
  // Same decoded text alone cannot justify accepting BOM/EOL drift or a replaced file.
  if (local.text === disk.text && local.text !== base.text) return 'synchronized'
  if (base.physical !== disk.physical && base.sha === disk.sha) return 'identity'
  return local.text === base.text ? 'external' : 'conflict'
}
