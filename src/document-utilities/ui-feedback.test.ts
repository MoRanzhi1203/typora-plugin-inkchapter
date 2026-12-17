// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { failure, diagnostic, feedbackText } from '../core/feedback-issue'
import { TaskStatus } from './task-status'
import { promptCaptionTitle } from '../heading-numbering/caption-dialog'
import { dismissDialog, installHints, bindForeground } from '../utils/ui-interaction'

afterEach(() => {
  dismissDialog(); bindForeground(); document.body.replaceChildren(); vi.useRealTimers()
})

it('does not expose thrown content, private locations or an unverified recovery claim', () => {
  const secret = 'PRIVATE-MARKDOWN'
  const cases = ['ENOENT','EACCES','EBUSY','ETIMEDOUT','CREDENTIAL_READ_FAILED','STALE_SOURCE','FILE_NOT_READABLE','SOURCE_UNBOUND']
  for (const code of cases) {
    const issue = failure('IMG','read','图片未能载入',{code, message:secret},'检查来源')
    expect(diagnostic(issue)).toContain(code)
    expect(issue.explanation).not.toBe('')
    expect(issue.verified).toBeUndefined()
    expect(JSON.stringify(issue)).not.toContain(secret)
  }
  expect(diagnostic(failure('EXP','write','未生成文件',{code:secret},'检查目录'))).not.toContain(secret)
  for (const text of ['Bearer '+secret,'https://private.example/?q='+secret,'D:/vault/'+secret,'data:image/png;base64,'+secret]) {
    expect(feedbackText(text)).not.toContain(secret)
  }
})

it('keeps a persistent problem reachable while tasks finish and expires document handles on switch', () => {
  vi.useFakeTimers()
  const tasks = new TaskStatus()
  const retry = vi.fn()
  const issue = {...failure('EXP','write','文件未写入','EBUSY','检查占用'),retry}
  tasks.issue(issue); tasks.issue(issue)
  const old = tasks.begin('旧文档'), background = tasks.begin('项目迁移','window')
  old.progress('正在取消'); background.progress('正在校验')
  const more = document.querySelector<HTMLButtonElement>('.inkchapter-tasks > button')!
  expect(more.getAttribute('aria-expanded')).toBe('false')
  more.click(); expect(document.querySelectorAll('.inkchapter-task:not([hidden])')).toHaveLength(3)
  tasks.foreground(false); expect(document.querySelector('.inkchapter-tasks')?.hasAttribute('hidden')).toBe(true)
  vi.advanceTimersByTime(10000); tasks.foreground(true)
  expect(document.querySelectorAll('.ic-issue')).toHaveLength(1)
  const trigger = document.querySelector<HTMLButtonElement>('.ic-issue span > button')!
  trigger.click(); trigger.click(); expect(retry).toHaveBeenCalledOnce()
  tasks.documentChanged(); old.error('旧内容'); background.success('已完成')
  expect(document.body.textContent).not.toContain('旧内容')
  expect(document.body.textContent).toContain('已完成')
  tasks.dispose(); expect(vi.getTimerCount()).toBe(0)
})

it('pauses dismissal for focus or hover, and does not claim cancellation on a request', async () => {
  vi.useFakeTimers()
  const tasks = new TaskStatus(), task = tasks.begin('图片')
  task.progress('正在取消'); vi.advanceTimersByTime(10000)
  const row = document.querySelector<HTMLElement>('.inkchapter-task')!
  expect(row.dataset.state).toBe('running')
  task.error('取消未完成'); row.dispatchEvent(new MouseEvent('mouseenter'))
  vi.advanceTimersByTime(10000); expect(row.isConnected).toBe(true)
  row.querySelector('button')!.focus(); row.dispatchEvent(new MouseEvent('mouseleave'))
  vi.advanceTimersByTime(10000); expect(row.isConnected).toBe(true)
  row.querySelector('button')!.blur(); await Promise.resolve(); vi.advanceTimersByTime(8000)
  expect(row.isConnected).toBe(false); tasks.dispose()
})

it('rejects stacked modals, validates inline and preserves composing input and document focus', async () => {
  document.body.innerHTML = '<button id="origin">编辑</button>'
  const origin=document.querySelector('button')!; origin.focus()
  const ask = () => promptCaptionTitle({typeLabel:'格式名',validate:value=>value?'':'不能为空'})
  bindForeground(()=>false); expect(await ask()).toBeNull(); bindForeground()
  const open=ask(); expect(await ask()).toBeNull()
  const input = document.querySelector('input')!
  const enter=(isComposing:boolean)=>input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,isComposing}))
  enter(true); expect(document.querySelector('[role=alert]')?.textContent).toBe('')
  enter(false); expect(document.querySelector('[role=alert]')?.textContent).toBe('不能为空')
  input.value='论文'; enter(false); expect(await open).toBe('论文'); expect(document.activeElement).toBe(origin)
  const stale=ask(); dismissDialog(); expect(await stale).toBeNull(); expect(document.activeElement).not.toBe(origin)
})

it('shares a delayed clamped hint and restores only its own title', () => {
  vi.useFakeTimers()
  document.body.innerHTML='<button title="host"></button><div class="inkchapter-content-toolbar"><button title="复制代码"></button></div>'
  const hints=installHints(), [host,copy]=document.querySelectorAll('button')
  copy.getBoundingClientRect=()=>new DOMRect(innerWidth-12,innerHeight-20,12,20)
  host.focus(); vi.advanceTimersByTime(500); expect(document.querySelector('[role=tooltip]')).toBeNull()
  copy.focus(); vi.advanceTimersByTime(399); expect(document.querySelector('[role=tooltip]')).toBeNull()
  vi.advanceTimersByTime(1); expect(document.querySelector('[role=tooltip]')?.textContent).toBe('复制代码')
  copy.title='已复制'; document.dispatchEvent(new Event('scroll'))
  expect(copy.title).toBe('已复制'); expect(host.title).toBe('host'); hints.dispose()
  expect(vi.getTimerCount()).toBe(0)
})
