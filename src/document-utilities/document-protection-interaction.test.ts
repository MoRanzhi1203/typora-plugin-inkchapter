// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { ProtectionInteraction } from './document-protection-interaction'
import { DocumentRecoveryView, protectionNotice } from './document-recovery-view'
import { TaskStatus } from './task-status'
import type { DocumentProtection } from './document-protection'

const cleanup: (()=>void)[]=[]
afterEach(()=>{
  while(cleanup.length)cleanup.pop()!()
  document.body.replaceChildren(); document.body.className=''; vi.restoreAllMocks(); vi.useRealTimers()
})
it('suspends on native signals, coalesces returns and never repaints a stale lease after disposal',async()=>{
  vi.useFakeTimers()
  const focus=vi.spyOn(document,'hasFocus').mockReturnValue(true)
  const refresh=vi.fn(()=>false), render=vi.fn()
  const ui=new ProtectionInteraction(refresh,render);cleanup.push(()=>ui.dispose())
  expect(ui.available).toBe(true)
  window.dispatchEvent(new Event('beforeunload'));expect(ui.available).toBe(false)
  document.body.classList.add('modal-open');await Promise.resolve()
  window.dispatchEvent(new Event('focus'));await vi.advanceTimersByTimeAsync(200)
  expect(refresh).not.toHaveBeenCalled()
  focus.mockReturnValue(false);document.body.classList.remove('modal-open');await Promise.resolve()
  expect(ui.available).toBe(false)
  focus.mockReturnValue(true);ui.resume();ui.resume();await vi.advanceTimersByTimeAsync(200)
  expect(refresh).toHaveBeenCalledTimes(1);expect(ui.available).toBe(false)
  refresh.mockReturnValue(true);ui.resume();await vi.advanceTimersByTimeAsync(200);expect(ui.available).toBe(true)
  ui.resume();ui.dispose();window.dispatchEvent(new Event('focus'));await vi.runAllTimersAsync()
  expect(refresh).toHaveBeenCalledTimes(2);expect(ui.available).toBe(false)
})
function fixture(){
  const tasks=new TaskStatus(), confirm=vi.fn(()=>false)
  const source='<img src="https://invalid/">\n'+'line\n'.repeat(150)+'A'.repeat(12000)
  const state={currentFile:'document.md',revision:1,session:1,status:'conflict',backedUp:true,
    active:{record:{id:'x',parts:{disk:{}}}},guard:{},revalidate:vi.fn(()=>true),prepare:vi.fn(),apply:vi.fn(),
    preview:()=>({epoch:state.revision,lease:{key:'document.md',markdown:source},disk:{version:{},bytes:Buffer.from(source+'changed')}})}
  const service=state as unknown as DocumentProtection
  let active=true
  const view=new DocumentRecoveryView(service,tasks,async()=>null,confirm,()=>active)
  cleanup.push(()=>{view.dispose();tasks.dispose()})
  const click=(txt:string)=>Array.from(document.querySelectorAll('button')).find(el=>el.textContent===txt)!.click()
  return {view,state,service,click,confirm,suspend:(x:boolean)=>{active=!x;view.update()}}
}
it('keeps the recovery icon operable and its accessible status current across document switches',()=>{
  const {view,state}=fixture()
  const entry=view.hub(), icon=document.createElementNS('http://www.w3.org/2000/svg','svg')
  entry.replaceChildren(icon);document.body.append(entry)
  state.session++;state.status='normal';view.update()
  expect(entry.firstChild).toBe(icon)
  expect(entry.textContent).toBe('')
  expect(entry.title).toBe('文档保护 · 正常')
  state.status='conflict';view.update()
  expect(entry.getAttribute('aria-label')).toBe('文档保护 · 文档版本冲突')
  expect(entry.title).toBe(entry.getAttribute('aria-label'))
  expect(entry.firstChild).toBe(icon)
  entry.click();expect(document.querySelector('.ic-recovery')).not.toBeNull()
})
it('keeps a single deferrable notice, separates failure, verification and overlay states, does not mutate source',()=>{
  const {view,state,service,click,suspend}=fixture()
  view.update();view.update();expect(document.querySelectorAll('.ic-protection')).toHaveLength(1)
  expect(document.querySelector('.ic-recovery')).toBeNull()
  click('稍后处理');suspend(true);suspend(false);expect(document.querySelector('.ic-protection')).toBeNull()
  state.status='protecting';state.backedUp=false;expect(protectionNotice(service)?.hint).not.toContain('已备份')
  state.status='failed';view.update();expect(document.body.textContent).toContain('重试保护')
  state.status='overwritten';view.update();expect(document.body.textContent).not.toContain('可进行恢复')
  state.backedUp=true;view.update();expect(document.body.textContent).toContain('可进行恢复')
  suspend(true);expect(document.querySelector('.ic-protection')).toBeNull()
  state.session++;state.status='normal';suspend(false);expect(document.querySelector('.ic-protection')).toBeNull()
  expect(state.prepare).not.toHaveBeenCalled();expect(state.apply).not.toHaveBeenCalled()
})
it('shows the first difference only on request, never parses HTML, refuses cancelled or stale plans and releases the panel',()=>{
  const {view,click,state,confirm}=fixture();view.update();click('比较版本')
  const panel=document.querySelector('.ic-recovery')!
  view.open();expect(document.querySelector('.ic-recovery')).toBe(panel)
  expect(panel.textContent).toContain('已折叠');expect(panel.textContent).toContain('152')
  click('查看本页原文');expect(panel.textContent).toContain('A'.repeat(12000))
  click('上一页');expect(panel.querySelector('img')).toBeNull()
  click('加载磁盘版本');expect(confirm).toHaveBeenCalledTimes(1);expect(state.prepare).not.toHaveBeenCalled()
  state.revision++;view.update();expect(panel.textContent).toContain('已过期')
  click('保留当前编辑');expect(confirm).toHaveBeenCalledTimes(1)
  click('暂不处理');expect(panel.isConnected).toBe(false);expect(panel.childElementCount).toBe(0)
  expect(state.apply).not.toHaveBeenCalled()
})

it('rejects a second click and an ownership change while confirmation is open',()=>{
  const {view,click,state,confirm,suspend}=fixture();view.update();click('比较版本')
  confirm.mockImplementationOnce(()=>{click('保留当前编辑');suspend(true);return true})
  click('加载磁盘版本');expect(confirm).toHaveBeenCalledTimes(1)
  expect(state.prepare).not.toHaveBeenCalled();expect(state.apply).not.toHaveBeenCalled()
  state.session++;suspend(false);expect(document.querySelector('.ic-recovery')).toBeNull()
})

it('offers independent copies if Typora cannot restore the exact Markdown',()=>{
  const {view,click,state,confirm}=fixture()
  state.status='unverified'
  confirm.mockReturnValue(true)
  state.apply.mockImplementationOnce(()=>{ throw Error('SOURCE_READBACK_FAILED') })
  view.update(); click('比较版本'); click('加载磁盘版本')
  const panel=document.querySelector('.ic-recovery')!
  expect(panel.querySelector('.ic-recovery-note')?.textContent).toContain('Typora 未能完整恢复这个版本')
  expect([...panel.querySelectorAll('button')].find(button=>button.textContent==='另存两个版本')?.disabled).toBe(false)
  expect(state.apply).toHaveBeenCalledTimes(1)
})
