import { opaque, Refusal } from './document'

export type Policy = 'perOperation' | 'perTask' | 'preAuthorized'
const read = ['document.read','document.inspect','resource.read','config.read','module.inspect'] as const
const operate = [...read,'document.lock','paragraph.write','document.write','document.history','recovery.export','recovery.delete','recovery.resolve','document.save','tabs.close','file.reveal','document.open','document.create','document.save-as','document.delete','view.control',
  'resource.transfer','resource.cancel','resource.download','resource.upload','resource.create','resource.overwrite','resource.delete','resource.share','export.create','export.overwrite','workflow.run'] as const
const manage = [...operate,'image.document','image.folder','image.global','image.locations','image.initialize','image.adopt','image.automation','gallery.index','print.write','print.manage','typography.write','typography.manage','host.write','host.check','host.uploader','remote.profiles','config.write','config.delete-format','module.install','module.enable','module.disable','module.uninstall','module.update',
  'module.rollback','module.disconnect','workflow.manage'] as const
const develop = [...manage,'dev.inspect','dev.edit','dev.build','dev.test','dev.deploy'] as const
export const presets = { read, operate, manage, develop }
export type Preset = keyof typeof presets
export type Scope = typeof develop[number]
export interface Subject { session: string; host: string; docId: string; task?:string }

/** Local grants hold the intersection of the preset and the user's explicit choices.
 * A client label, role claim, or editing lease alone confers no authority. */
export class LocalGrant {
  readonly generation = opaque()
  private live = true
  private readonly allowed: ReadonlySet<Scope>
  private task?: string
  constructor(private subject: Subject, readonly preset: Preset, readonly policy: Policy,
    choices: readonly Scope[], readonly expires: number,private readonly valid:()=>boolean=()=>true) {
    this.subject = { ...subject }
    const possible: readonly Scope[] = presets[preset]
    this.allowed = new Set(choices.filter(scope => possible.includes(scope)))
  }
  revoke() { this.live = false; this.task = undefined }
  bindTask(id: string) {
    if (!this.live || this.policy !== 'perTask' || this.task || !id) throw new Refusal('PERMISSION_DENIED')
    this.task = id
  }
  permits(subject: Subject, scope: Scope, now: number, task: string|undefined = subject.task) {
    return this.live && now < this.expires && this.valid() && this.subject.host === subject.host && this.subject.session === subject.session &&
      this.subject.docId === subject.docId && this.allowed.has(scope) && (this.policy !== 'perTask' || !!task && task === this.task)
  }
}
