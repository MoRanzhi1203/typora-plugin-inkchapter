import * as path from 'path'
import { ImageAssetService } from './image-asset-service'
import { ImageDownloadService } from './image-download-service'
import type { DownloadImageInput } from './image-download-service'
import { resolveImageDataPaths } from './image-data-paths'
import { permanentLink,type RemoteItem } from './github-resources'
import { single } from './image-validation'

type Destination = NonNullable<NonNullable<DownloadImageInput['verifiedBlob']>['destination']>
export async function downloadSelected(root:string,items:RemoteItem[],bytes:Buffer,sha256:string,
  target:Omit<Destination,'locations'>,current:()=>boolean,signal:AbortSignal,webSource?:string) {
  const paths = resolveImageDataPaths(root), assets = new ImageAssetService(paths)
  const locations = items.map(item=>({ remoteUrl:permanentLink(item.repo,item.path),remoteProfileId:item.repo.profile.remoteProfileId,
    branch:item.repo.branch,remotePath:item.path,remoteVersion:item.blob }))
  if (webSource ? locations.length !== 0 : !locations.length) throw Error('INVALID_IMAGE_SOURCE')
  const url = webSource ?? locations[0].remoteUrl
  try {
    await assets.ensureLoaded()
    const service = new ImageDownloadService({ paths,assets,maxBytes:single })
    const result = await service.download({ url,placement:'custom',customDirectory:path.dirname(target.file),originalFilename:path.basename(target.file),
      signal,current,verifiedBlob:{ sha256,bytes:new Uint8Array(bytes),destination:{ ...target,locations } } })
    if (!result.ok || result.filePath !== target.file || result.sha256 !== sha256 || !current()) throw Error('DOWNLOAD_UNVERIFIED')
    const stored = (await assets.list()).find(a=>a.assetId === result.assetId && a.sha256 === sha256)
    if (!stored || !stored.locations.some(l=>l.type === 'project' && l.locator === target.file && l.availability === 'available') ||
      locations.some(item=>!stored.locations.some(l=>l.type === 'github' && l.locator === item.remoteUrl && l.remoteProfileId === item.remoteProfileId &&
        l.remotePath === item.remotePath && l.remoteVersion === item.remoteVersion && l.remoteBranch === item.branch))) throw Error('INDEX_UNVERIFIED')
    return result.resultKind
  } finally { assets.dispose() }
}
