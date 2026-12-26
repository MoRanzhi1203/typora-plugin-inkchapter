import * as path from 'path'
import { webGrant,fetchAuthorizedImage } from './authorized-web-image'
import { downloadSelected } from './repository-download'
import { ImageOfflineService } from './image-offline-service'
import { importSharePackage,findShareDocument } from './image-share-import'
import { exportSharePackage,SHARE_MANIFEST_FILENAME } from './image-share-package'
import { decodeProjectMarkdown } from './image-project-scan'
import { findImagePathConflicts,resolveImagePlacement } from './image-path-policy'
import type { FetchLike } from './image-remote-fetch'
import { ImageAssetIndex } from './image-asset-index'
import { ImageAssetService } from './image-asset-service'
import { resolveImageDataPaths } from './image-data-paths'
import { publishImage,imageDestination,type ControlledImage } from './repository-upload'
import { githubCli } from './github-cli-request'
import { GitHubResources,locateRepositoryImage,repositoryName,validProfile,shareIndex,permanentLink } from './github-resources'
import { WindowsDpapiCredentialStore,resolveCredentialReferenceId } from './image-credential-store'
import type { ImageCredentialStore } from './image-credential-store'
import { resolveImageSettings } from './image-settings'
import type { ImageSettings,ImageRemoteProfile } from './image-settings'
import type { githubContentsRequest } from './github-connection-test'

type Visibility = 'private'|'public'
export interface RepositoryChoice { slot:number; binding:string; cli:boolean; share?:Visibility; create?:Visibility; update?:Visibility; upload?:Visibility }
export type RepositoryAccess = ReturnType<typeof repositoryAccess>
export function repositoryAccess(data:()=>string,read:()=>Partial<ImageSettings>|undefined,
  credential?:()=>ImageCredentialStore|undefined,request?:typeof githubContentsRequest) {
  const root = data()
  const store = credential ? credential() : new WindowsDpapiCredentialStore({ rootDir:path.join(root,'image','secrets') })
  const snapshot = () => {
    const cfg = resolveImageSettings(read())
    return data() === root && cfg.enabled && cfg.initialized && cfg.remoteProfiles.length <= 12 ? cfg.remoteProfiles : []
  }
  const binding = (profile:ImageRemoteProfile) => JSON.stringify([root,profile])
  const available = (profile:ImageRemoteProfile) => validProfile(profile) && profile.branch.length <= 255 &&
    profile.remoteDirectory.length <= 512 && profile.remoteDirectory.split('/').length <= 16 && repositoryName(profile).length <= 160 &&
    !/[\u202a-\u202e\u2066-\u2069\x00-\x1f]/.test(repositoryName(profile) + profile.remoteDirectory + profile.branch)
  return {
    packages:{ importSharePackage,findShareDocument,exportSharePackage,manifestName:SHARE_MANIFEST_FILENAME,decodeProjectMarkdown,resolveImagePlacement },
    webGrant,fetchAuthorizedImage,locateRepositoryImage,shareIndex,imageDestination,permanentLink,download:downloadSelected.bind(undefined,root),
    index:resolveImageDataPaths(root).assetIndexFile,
    offline(settings:ImageSettings,fetchImpl:FetchLike) {
      const paths = resolveImageDataPaths(root,{ settings })
      if (findImagePathConflicts(paths).some(pair=>pair.a==='offline' || pair.b==='offline')) throw Error('OFFLINE_CONFLICT')
      return { paths,service:new ImageOfflineService({ paths,fetchImpl,maxDownloadBytes:Math.min(8*1024*1024,settings.limits.downloadMaxBytes) }) }
    },
    async linkedPaths(sha256:string,profileId:string,branch:string) {
      const index = new ImageAssetIndex(resolveImageDataPaths(root).assetIndexFile)
      await index.load()
      return index.findBySha256(sha256)?.locations.flatMap(l=>l.type === 'github' && l.remoteProfileId === profileId &&
        l.remoteBranch === branch && l.availability === 'available' && l.remotePath && l.sha256 === sha256 ? [l.remotePath] : []) ?? []
    },
    async upload(input:ControlledImage) {
      const assets = new ImageAssetService(resolveImageDataPaths(root))
      try { return await publishImage(assets,input) } finally { assets.dispose() }
    },
    choices() {
      const cli = !!githubCli()
      return snapshot().flatMap((p,slot) => available(p) && store ? [{ slot,binding:binding(p),cli,
        label:[repositoryName(p),p.branch || '仓库默认分支',p.remoteDirectory || '/'].join(' · ') }] : [])
    },
    resolve(choice:RepositoryChoice) {
      const profile = snapshot()[choice.slot]
      if (!profile || !available(profile) || binding(profile) !== choice.binding || !store ||
        (choice.cli ? !githubCli() : store.backend === 'unavailable')) throw Error('ACCESS_UNVERIFIED')
      return profile
    },
    async status(choice:RepositoryChoice) {
      const profile = this.resolve(choice)
      return choice.cli ? null : (await store!.status(resolveCredentialReferenceId(profile))).configured
    },
    client(choice:RepositoryChoice,signal:AbortSignal,check:()=>void) {
      this.resolve(choice)
      return new GitHubResources(store!,signal,() => { check(); this.resolve(choice) },request,choice.cli)
    },
  }
}
