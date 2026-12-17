// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { TaskStatus } from './task-status'

afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

it('updates a job in place without stealing focus or clearing another job or native feedback', () => {
  vi.useFakeTimers()
  document.body.innerHTML = '<div id="md-notification">native</div><textarea id="write"></textarea>'
  const editor = document.querySelector('textarea')!
  editor.focus()
  const tasks = new TaskStatus()
  const image = tasks.begin('下载图片')
  const copy = tasks.begin('副本')
  vi.advanceTimersByTime(250)
  const row = document.querySelector('.inkchapter-task')!
  image.progress('已检查 3 / 8 处引用')
  copy.error('目标重名')
  image.cancel('取消下载')
  image.success('过期结果')
  expect(document.activeElement).toBe(editor)
  expect(editor.childElementCount).toBe(0)
  expect(row.textContent).toContain('取消下载')
  expect(document.querySelectorAll('.inkchapter-task')).toHaveLength(2)
  vi.advanceTimersByTime(4000)
  expect(document.querySelector('.inkchapter-task')?.textContent).toContain('目标重名')
  vi.advanceTimersByTime(4000)
  expect(document.querySelector('.inkchapter-tasks')).toBeNull()
  expect(document.querySelector('#md-notification')?.textContent).toBe('native')
})

it('never resurrects dismissed, cancelled or unloaded jobs after asynchronous completion', () => {
  vi.useFakeTimers()
  const tasks = new TaskStatus()
  const silent = tasks.begin('保存对话框')
  silent.close()
  const dismissed = tasks.begin('导出')
  dismissed.progress('<img src=x>')
  expect(document.querySelector('img')).toBeNull()
  document.querySelector('button')!.click()
  dismissed.error('late')
  vi.advanceTimersByTime(500)
  expect(document.querySelector('.inkchapter-tasks')).toBeNull()
  const running = tasks.begin('下载')
  tasks.begin('副本').success('完成')
  tasks.dispose()
  running.progress('late')
  expect(vi.getTimerCount()).toBe(0)
  expect(document.querySelector('.inkchapter-tasks')).toBeNull()
})

it('coalesces repeated results without losing a live task or dismissing a different error', () => {
  vi.useFakeTimers()
  const tasks = new TaskStatus()
  tasks.begin('下载').progress('正在检查')
  tasks.report('墨章：请先选择内容块')
  vi.advanceTimersByTime(2100)
  tasks.report('请先选择内容块')
  tasks.report('请先选择内容块', 'error')
  expect(document.querySelectorAll('.inkchapter-task')).toHaveLength(3)
  vi.advanceTimersByTime(2000)
  expect(document.querySelectorAll('[data-state="info"]')).toHaveLength(1)
  vi.advanceTimersByTime(2000)
  expect(document.querySelectorAll('[data-state="info"]')).toHaveLength(0)
  expect(document.querySelectorAll('[data-state="running"], [data-state="error"]')).toHaveLength(2)
  tasks.dispose()
  expect(vi.getTimerCount()).toBe(0)
})
