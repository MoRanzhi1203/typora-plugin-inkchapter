import * as fs from 'fs'
import * as path from 'path'

/** Only embed verified raster resources inside the current document directory. */
export function localImageResolver(file:string) {
  const cache = new Map<string,string>()
  let remaining = 32*1024*1024
  return (src:string) => {
    if (!file || !path.isAbsolute(file) || !src || src.length>2048 || !remaining) return
    if (cache.has(src)) return cache.get(src)
    try {
      const relative = decodeURIComponent(src)
      if (/^[/\\]|[:?#\0]|(?:^|[/\\])\.\.(?:[/\\]|$)/.test(relative)) return
      const ext = /\.(png|jpe?g|webp|gif)$/i.exec(relative)?.[1].toLowerCase()
      if (!ext) return
      const dir=fs.realpathSync(path.dirname(file))
      const full=fs.realpathSync(path.resolve(dir,relative))
      const inside=path.relative(dir,full)
      if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return
      const stat=fs.statSync(full)
      if (!stat.isFile() || stat.size>remaining || stat.size<12) return
      const bytes=fs.readFileSync(full)
      const type=ext==='jpg'?'jpeg':ext
      const signatures:Record<string,string>={jpeg:'ffd8ff',png:'89504e470d0a1a0a',webp:'52494646',gif:'47494638'}
      if (!bytes.toString('hex',0,8).startsWith(signatures[type]) ||
        (type==='webp' && bytes.toString('ascii',8,12)!=='WEBP')) return
      remaining-=bytes.length
      const data=`data:image/${type};base64,${bytes.toString('base64')}`
      cache.set(src,data)
      return data
    } catch { return }
  }
}
