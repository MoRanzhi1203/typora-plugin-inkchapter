import { githubErrorMessage } from './github-connection-test'

export function transferMessage(e: unknown) {
  return githubErrorMessage(e) ?? (e instanceof Error && /^[一-龥]/.test(e.message)
    ? e.message : '访问失败，请刷新并检查目录、权限及图片版本。')
}

/** Per invocation only. Never replay successful writes when a subset fails. */
export async function imageBatch<T>(items: readonly T[], current: () => boolean,
  copy: (item: T) => Promise<string>, report: (text: string) => void,
  outcome: (item: T, status: string, error?: string) => void) {
  const failed: T[] = []
  let ok = 0, reused = 0, skipped = 0
  const progress = () => {
    const done = ok + reused + failed.length + skipped
    return '共 ' + items.length + ' · 已处理 ' + done + ' · 成功 ' + ok + ' · 复用 ' + reused +
      ' · 失败 ' + failed.length + ' · 跳过 ' + skipped + ' · 剩余 ' + (items.length - done)
  }
  for (const item of items) {
    if (!current()) { skipped = items.length - ok - reused - failed.length; break }
    report(progress())
    try {
      const result = await copy(item)
      if (result === '已复用') reused++; else ok++
      outcome(item, result)
    } catch (e) {
      if (!current()) { skipped++; outcome(item, '已取消，请核对目标'); continue }
      failed.push(item)
      outcome(item, '访问失败', transferMessage(e))
    }
  }
  return { failed, text: (!current() ? '已取消，请核对目标。' : '') + progress() }
}
