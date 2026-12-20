import { idPattern } from './protocol'

/** Only local startup configuration can add a route. Handles cannot name a pipe. */
export function windowConfig(args:readonly string[]) {
  const [first,...tail] = args
  const hint = tail[0] === '--codex' || tail[0] === '--trae' ? tail.shift()!.slice(2) : undefined
  const instance = tail[0]?.startsWith('--instance=') ? tail.shift()!.slice(11) : undefined
  if (instance!==undefined && !idPattern.test(instance)) throw Error('Invalid window configuration')
  const routes = [first,...tail.map(arg => arg.startsWith('--window=') ? arg.slice(9) : '')]
  if (!first || routes.length > 8 || routes.some(route => !idPattern.test(route)) || new Set(routes).size !== routes.length)
    throw Error('Invalid window configuration')
  return { routes,profile:hint,instance }
}
export type WindowSlot<T> = { readonly route:string; readonly slot:number; readonly windowId:string; link?:T }
type Probe = { paired:boolean }
export class WindowRouting<T> {
  readonly slots:WindowSlot<T>[]
  private selected?:WindowSlot<T>
  constructor(routes:readonly string[],random:()=>string,private probe:(slot:WindowSlot<T>,signal:AbortSignal)=>Promise<Probe>) {
    this.slots = routes.map((route,i) => ({ route,slot:i+1,windowId:random() }))
    if (routes.length === 1) this.selected = this.slots[0]
  }
  current() {
    if (!this.selected) throw 'WINDOW_SELECTION_REQUIRED'
    return this.selected
  }
  private async status(slot:WindowSlot<T>,signal:AbortSignal) {
    const info = { slot:slot.slot,windowId:slot.windowId,selected:this.selected === slot }
    try {
      const { paired } = await this.probe(slot,signal)
      return { ...info,online:true,paired }
    } catch (error) {
      return { ...info,online:false,paired:false,reason:error === 'PROTOCOL_UNSUPPORTED' ? error : 'HOST_OFFLINE' }
    }
  }
  async list(signal:AbortSignal) {
    const items = await Promise.all(this.slots.map(slot => this.status(slot,signal)))
    if (signal.aborted) throw 'CANCELLED'
    return { items }
  }
  async select(id:string,signal:AbortSignal) {
    this.selected = undefined
    const slot = this.slots.find(row => row.windowId === id)
    if (!slot) throw 'STALE_PLAN'
    const info = await this.status(slot,signal)
    if (signal.aborted) throw 'CANCELLED'
    if ('reason' in info) throw info.reason
    this.selected = slot
    return { slot:slot.slot,windowId:id,paired:info.paired,status:'SELECTED' }
  }
}
