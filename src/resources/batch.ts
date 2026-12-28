import { errorCode } from './index'

export interface BatchResult<T> {
  total:number
  successful:T[]
  failed:{ item:T; reason:string }[]
  skipped:T[]
}
export async function batch<T>(items:readonly T[],signal:AbortSignal,execute:(item:T)=>Promise<void>,
  progress:(result:BatchResult<T>)=>void) {
  const result:BatchResult<T> = { total:items.length,successful:[],failed:[],skipped:[] }
  progress(result)
  for (const item of items) {
    if (signal.aborted) result.skipped.push(item)
    else {
      try {
        await execute(item)
        result.successful.push(item)
      } catch (e) {
        result.failed.push({ item,reason:signal.aborted?'CANCELLED':errorCode(e) })
      }
    }
    progress(result)
  }
  return result
}
