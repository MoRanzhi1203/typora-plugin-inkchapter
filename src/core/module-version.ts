/** The local catalog and host use numeric releases; development packages also use alpha.N, beta.N and rc.N. */
function parts(version: unknown): number[] | null {
  if (typeof version !== 'string') return null
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.(0|[1-9]\d*))?$/.exec(version)
  if (!match) return null
  const values = [Number(match[1]), Number(match[2]), Number(match[3]),
    ['alpha', 'beta', 'rc', undefined].indexOf(match[4]), Number(match[5] ?? 0)]
  return values.every(Number.isSafeInteger) ? values : null
}

export function meetsVersion(actual: unknown, minimum: unknown): boolean {
  const a = parts(actual), b = parts(minimum)
  if (!a || !b) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return true
}

export function requireModuleHost(manifest: { platforms: string[]; minAppVersion: string; minCoreVersion: string },
  platform: string, typora: unknown, framework: unknown) {
  if (!manifest.platforms.includes(platform)) throw Error('当前平台不支持该墨章模块包。')
  if (!meetsVersion(typora, manifest.minAppVersion)) throw Error('无法确认 Typora 版本满足要求：≥ ' + manifest.minAppVersion)
  if (!meetsVersion(framework, manifest.minCoreVersion)) throw Error('无法确认社区框架版本满足要求：≥ ' + manifest.minCoreVersion)
}
