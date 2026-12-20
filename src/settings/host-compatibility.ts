import { SettingTab } from '@typora-community-plugin/core'
import { hostUpdateReminder, type HostUpdateReminder } from '../infrastructure/host-update-reminder'
import type { InkChapterSettingsHome } from './inkchapter-settings-home'

const services = new WeakMap<InkChapterSettingsHome, HostUpdateReminder>()
export const compatibilityFor = (home: InkChapterSettingsHome) => services.get(home)

const label = '屏蔽启动更新提醒'
class GeneralSettings extends SettingTab {
  get name() { return '通用设置' }
  constructor(private version?: string, private updates?: HostUpdateReminder) { super() }
  onhide() { this.containerEl.replaceChildren() }
  onshow() {
    this.onhide()
    this.containerEl.classList.add('inkchapter-settings')
    this.addSettingTitle('宿主兼容')
    const updates = this.updates
    const status = document.createElement('p')
    status.setAttribute('role', 'status')
    this.addSetting(row => {
      row.addName('Typora ' + (this.version || '版本未知'))
      if (!updates) row.addDescription('此版本尚未验证，请在 Typora 偏好设置中管理更新。')
      else row.addButton(button => {
        button.textContent = '手动检查更新'
        button.style.color = 'inherit'
        button.onclick = async () => {
          button.disabled = true
          status.textContent = ''
          try { await updates.checkManually() }
          catch { status.textContent = '无法检查更新，请使用 Typora 的帮助菜单。' }
          finally { button.disabled = false }
        }
      })
    })
    this.addSetting(row => {
      row.addName(label)
      row.addDescription('从下次启动起不再自动提醒，同时停止 Typora 后台自动检查。你仍可手动检查、下载和安装更新。此设置作用于当前 Typora 配置下的所有文档库。')
      row.addCheckbox(input => {
        input.setAttribute('aria-label', label)
        input.disabled = true
        if (!updates) return
        const apply = async (next?: boolean) => {
          input.disabled = true
          status.textContent = ''
          try {
            input.checked = await (next === undefined ? updates.status() : updates.set(next))
            if (next && !input.checked) status.textContent = '已保留 Typora 中的新设置，请重新确认。'
            input.disabled = false
          } catch {
            status.textContent = '无法确认更新偏好，请检查 Typora 偏好设置后重新打开此页。'
          }
        }
        input.onchange = () => void apply(input.checked)
        void apply()
      })
    })
    this.containerEl.append(status)
  }
}

export function registerHostCompatibility(home: InkChapterSettingsHome, version?: string) {
  const updates = hostUpdateReminder(version)
  const view = new GeneralSettings(version, updates)
  home.addPage({ id: 'general', title: view.name, view })
  if (updates) services.set(home,updates)
  return () => {
    if (services.get(home) === updates) services.delete(home)
    void updates?.dispose().catch(() => console.error('[InkChapter] 未能恢复 Typora 更新偏好，请检查原生设置。'))
  }
}
