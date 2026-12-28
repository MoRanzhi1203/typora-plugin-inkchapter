import { object } from '../core/contract-schema'
import type { Binding } from '../core/capability-registry'
import type { Resource } from './model'

const count = { type:'integer', minimum:0, maximum:Number.MAX_SAFE_INTEGER } as const

/** Local discovery only. No disk access, path, hash, text or remote permission implied. */
export function resourceSummary(snapshot:()=>readonly Resource[] | undefined):Binding {
  return {
    contract:{
      id:'resource.summary', title:'资源索引概况', description:'仅统计当前已加载的文档、图片、副本及冲突。',
      schemaVersion:1, target:'library', permissions:['resource.index-inspect'], effect:'read',
      editOwnership:'none', idempotency:'read-only', rollback:'none', preview:false,
      inputSchema:object(), outputSchema:object({ documents:count, images:count, copies:count, conflicts:count }),
    },
    ready:() => snapshot() !== undefined,
    execute:() => {
      const items = snapshot()
      if (!items) throw Error('NOT_CONNECTED')
      return { documents:items.filter(x => x.kind === 'markdown').length, images:items.filter(x => x.kind === 'image').length,
        copies:items.reduce((sum,x) => sum + x.replicas.length,0),
        conflicts:items.filter(x => x.state === 'conflict' || x.state === 'both').length }
    },
  }
}
