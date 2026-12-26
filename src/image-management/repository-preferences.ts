import { randomBytes } from 'crypto'
import type { ImagePreferences } from './global-image-policy'
import { resolveCredentialReferenceId } from './image-credential-store'
import { removeRemoteProfile,resolveImageSettings,upsertRemoteProfile,validateRemoteProfile } from './image-settings'
import type { ImageRemoteProfile,ImageSettings } from './image-settings'

const refuse = ():never=>{ throw Error('INVALID_PROFILE_CHANGE') }
const repository = (p:ImageRemoteProfile)=>p.owner+'/'+p.repository
const safeText = (text:string)=>!/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069?#%:\\]/.test(text) &&
  !/(?:github_pat_|gh[pousr]_|bearer\s|(?:token|signature|password)=)/i.test(text)
export type ProfileChange = { method:string;slot:number;branch?:string;directory?:string }
export type RepositoryPreferences = ReturnType<typeof repositoryPreferences>

/** Purely local. The grant does not import a network client or look up a secret. */
export function repositoryPreferences(store:ImagePreferences,refresh:()=>void) {
  return { bind(input:string) {
    const targets = input.trim().split(/[,\s]+/)
    if (targets.length>12 || new Set(targets.map(t=>t.toLowerCase())).size!==targets.length) refuse()
    for (const name of targets) {
      const [owner,repo] = name.split('/')
      if (!repo || !safeText(name) || name!==owner+'/'+repo || /^\.{1,2}$/.test(repo) ||
          !validateRemoteProfile({remoteProfileId:'check',owner,repository:repo}).ok) refuse()
    }
    const allowed = (p:ImageRemoteProfile)=>targets.some(t=>t.toLowerCase()===repository(p).toLowerCase())
    const snapshot = ()=>{
      const persisted = store.get('image'), cfg = resolveImageSettings(persisted)
      const raw = persisted?.remoteProfiles===undefined ? { ...cfg,...persisted,remoteProfiles:[] } : persisted
      if (!Array.isArray(raw.remoteProfiles) || cfg.remoteProfiles.length!==raw.remoteProfiles.length ||
          cfg.remoteProfiles.length>12 || cfg.remoteProfiles.some(p=>allowed(p) && (!safeText(p.branch+p.remoteDirectory) ||
          p.branch.length>255 || p.remoteDirectory.length>512))) return refuse()
      return { raw,cfg }
    }
    const visible = (cfg:ImageSettings)=>({targets:[...targets],profiles:cfg.remoteProfiles.flatMap((p,slot)=>allowed(p) ? [{
      slot,repository:repository(p),branch:p.branch,directory:p.remoteDirectory,enabled:p.enabled,selected:p.remoteProfileId===cfg.defaultRemoteProfileId,
    }] : [])})
    return {
      inspect:()=>visible(snapshot().cfg),
      review({method,slot,branch,directory}:ProfileChange) {
        const { raw,cfg } = snapshot(), revision = store.configurationRevision, before = JSON.stringify(store.get('image'))
        const creating = method==='create', prior = creating ? undefined : cfg.remoteProfiles[slot]
        if (!creating && (!prior || !allowed(prior))) refuse()
        let next:ImageSettings
        if (method==='clear' || method==='select') {
          if (branch!==undefined || directory!==undefined) refuse()
          next = method==='clear' ? removeRemoteProfile(cfg,prior!.remoteProfileId) ?? refuse() :
            { ...cfg,defaultRemoteProfileId:prior!.remoteProfileId }
        } else {
          if (!creating && method!=='save' || creating && cfg.remoteProfiles.length>=12) refuse()
          if (branch===undefined || directory===undefined || !safeText(branch+directory) || directory.split('/').length>16 ||
              branch.includes('@{') || branch.includes('//') || branch.startsWith('/') || /[./]$/.test(branch) ||
              branch.split('/').some(s=>s.startsWith('.') || s.endsWith('.lock'))) refuse()
          const [owner,repo] = (prior ? repository(prior) : targets[slot] ?? refuse()).split('/')
          const remoteProfileId = prior?.remoteProfileId ?? 'github-'+randomBytes(16).toString('hex')
          const profile = validateRemoteProfile({owner,repository:repo,branch,remoteDirectory:directory,remoteProfileId,
            credentialReferenceId:prior?.credentialReferenceId || resolveCredentialReferenceId({remoteProfileId,credentialReferenceId:''}),
            provider:'github',enabled:true,urlStrategy:'raw',customUrlBase:''}).normalized ?? refuse()
          if (profile.branch!==branch || profile.remoteDirectory!==directory) refuse()
          next = upsertRemoteProfile(cfg,profile) ?? refuse()
        }
        // Do not normalize or rewrite other profiles, including unknown fields from a later version.
        const remoteProfiles = next.remoteProfiles.map(p=>{
          const existing = raw.remoteProfiles.find(entry=>entry.remoteProfileId===p.remoteProfileId)
          return !existing ? p : method==='save' && p.remoteProfileId===prior?.remoteProfileId ? { ...existing,...p } : existing
        })
        const draft:ImageSettings = { ...raw,remoteProfiles,defaultRemoteProfileId:next.defaultRemoteProfileId,uploadService:'none',autoUpload:false }
        const details = {method,slot,after:visible(next),disablesUpload:cfg.autoUpload || cfg.uploadService!=='none'}
        return { details,revision,apply(guard:()=>void,dispatch:()=>void) {
          const check = ()=>{
            guard()
            if (store.configurationRevision!==revision || JSON.stringify(store.get('image'))!==before) throw Error('CONFIG_CONFLICT')
          }
          check()
          store.commitImage(draft,()=>{check();dispatch()})
          refresh()
          if (JSON.stringify(store.get('image'))!==JSON.stringify(draft)) throw Error('CONFIG_UNCONFIRMED')
          return visible(resolveImageSettings(store.get('image')))
        } }
      },
    }
  } }
}
