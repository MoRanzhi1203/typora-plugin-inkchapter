import { ImageAssetIndex } from './image-asset-index'
import type { ImageAssetService } from './image-asset-service'
import { buildUploadFileName,joinRemotePath } from './image-upload-naming'

export interface ControlledImage {
  filePath:string; originalFilename:string; sha256:string; profileId:string; branch:string; remotePath:string
  put():Promise<{ link:string;blob:string }>
  beforeIndex?():Promise<void>
  beforePublish?():void
}
export function imageDestination(directory:string,originalFilename:string,sha256:string) {
  return joinRemotePath(directory,buildUploadFileName({ originalFilename,sha256,strategy:'original-name' }))
}

/** A create-only upload uses its own authorized transport. Do not invoke PicGo or switch credentials. */
export async function publishImage(assets:ImageAssetService,input:ControlledImage) {
  await assets.ensureLoaded()
  const { link,blob } = await input.put()
  await input.beforeIndex?.()
  const { asset } = await assets.upsertLocalFile({ filePath:input.filePath,expectedSha256:input.sha256,filename:input.originalFilename,
    beforePublish:input.beforePublish,verifiedRemotes:[{ remoteProfileId:input.profileId,branch:input.branch,
      remotePath:input.remotePath,remoteUrl:link,remoteVersion:blob }] })
  const index = new ImageAssetIndex(assets.getIndexPath())
  await index.load()
  const stored = index.findBySha256(input.sha256)
  if (!stored || stored.assetId !== asset.assetId || !stored.locations.some(l=>l.type === 'project' && l.locator === input.filePath) ||
    !stored.locations.some(l=>l.type === 'github' && l.remoteProfileId === input.profileId && l.remoteBranch === input.branch &&
      l.remotePath === input.remotePath && l.locator === link && l.remoteVersion === blob && l.availability === 'available')) throw Error('READBACK_FAILED')
  return { link,blob,assetId:asset.assetId }
}
