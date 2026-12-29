import { activeMarkdownEditor } from './document-binding'

interface EditIdentity {
  key: string
  tab: unknown
  generation: number
}

interface Authorization {
  key: string
  enabled: boolean
}

/** One authority per source session and renderer. */
export class DocumentWriteControl {
  private tabs = new WeakMap<object, Authorization>()
  private active?: { identity: EditIdentity; authorization: Authorization }
  private epoch = 0
  private readonly listeners = new Set<() => void>()

  constructor(private readonly identify: () => EditIdentity | undefined) {}

  private synchronize() {
    const identity = this.identify()
    const previous = this.active
    if (identity && previous && identity.key === previous.identity.key && identity.tab === previous.identity.tab &&
        identity.generation === previous.identity.generation) return previous
    if (!identity && !previous) return
    this.active = undefined
    this.epoch++
    if (!identity) return
    const tab = activeMarkdownEditor(identity.tab, identity.key) ? identity.tab as object : undefined
    let authorization = tab && this.tabs.get(tab)
    if (authorization?.key !== identity.key) authorization = undefined
    authorization ??= { key: identity.key, enabled: false }
    if (tab) this.tabs.set(tab, authorization)
    this.active = { identity, authorization }
    return this.active
  }

  get available(): boolean { return !!this.synchronize() }
  get enabled(): boolean { return this.synchronize()?.authorization.enabled === true }
  get revision(): number | null { return this.enabled ? this.epoch : null }

  toggle(): void {
    const session = this.synchronize()
    if (!session) return
    session.authorization.enabled = !session.authorization.enabled
    this.epoch++
    this.notify()
  }

  capture(): (() => boolean) | undefined {
    const epoch = this.revision
    if (epoch !== null) return () => this.revision === epoch
  }

  switched(): void {
    this.active = undefined
    this.epoch++
    this.notify()
  }

  reset(): void {
    this.tabs = new WeakMap()
    this.switched()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }
}
