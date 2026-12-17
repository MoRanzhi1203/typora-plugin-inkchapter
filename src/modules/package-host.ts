import { Plugin, SettingTab, type App, type PluginSettings } from '@typora-community-plugin/core'
import { ModuleRuntime, resolveModules, type ModuleScope, type ModuleSpec } from '../core/module-runtime'
import { SETTINGS_SCHEMA_VERSION } from '../core/settings-schema'
import { InkChapterPluginSettings } from '../settings/inkchapter-plugin-settings'
import { InkChapterSettingsHome } from '../settings/inkchapter-settings-home'
import type { InkChapterSettings } from '../settings/settings-model'

export interface PackageHost {
  app: App
  settings: PluginSettings<InkChapterSettings>
  home: InkChapterSettingsHome
}
export type PackageFeature = (host: PackageHost, scope: ModuleScope) => void

class ModulePage extends SettingTab {
  get name() { return '模块管理' }
  constructor(private runtime: ModuleRuntime, private prefs: PackageHost['settings'], private catalog: ModuleSpec[]) { super() }
  private off?: () => void
  onhide() { this.off?.(); this.off = undefined }
  onshow() {
    this.off ??= this.runtime.subscribe(() => this.render())
    this.render()
  }
  private render() {
    this.containerEl.replaceChildren()
    this.addSettingTitle('墨章 · 模块管理')
    for (const item of this.catalog) {
      const state = this.runtime.state(item.id)
      const enabled = ['active', 'enabled', 'busy'].includes(state)
      const status = { installed: '已安装', enabled: '已启用', active: '已激活', busy: '任务运行中',
        disabled: '已停用', restart: '等待重启', failed: '启动失败', blocked: '依赖未启用', uninstalled: '未安装' }[state]
      const dependencies = Object.keys(item.required).join('、') || '无'
      this.addSetting(row => {
        row.addName(item.name)
        row.addDescription([status, item.version, '核心 ' + item.core, '依赖：' + dependencies,
          '可选：' + (item.optional.join('、') || '无')].join(' · '))
        if (state === 'uninstalled') return
        row.addCheckbox(input => {
          input.checked = enabled
          input.disabled = state === 'busy'
          input.setAttribute('aria-label', '启用' + item.name)
          input.onchange = () => {
            try {
              this.runtime.toggle(item.id, input.checked)
              this.prefs.set('moduleEnabled', { ...this.prefs.get('moduleEnabled'), [item.id]: input.checked })
              this.render()
            } catch (e) {
              input.checked = enabled
              const msg = document.createElement('div')
              msg.setAttribute('role', 'alert')
              msg.textContent = e instanceof Error ? e.message : '模块状态变更失败'
              this.containerEl.querySelector('[role="alert"]')?.remove()
              this.containerEl.prepend(msg)
            }
          }
        })
      })
    }
  }
}

/** The build supplies exactly the factories from the verified dependency closure. */
export function packagePlugin(catalog: ModuleSpec[], installed: string[], features: Record<string, PackageFeature>, abi: string) {
  return class extends Plugin<InkChapterSettings> {
    onload() {
      const capabilities = new Set<string>()
      if (this.app.workspace && typeof document !== 'undefined') capabilities.add('workspace')
      if (typeof this.app.features?.markdownEditor?.on === 'function' && typeof this.app.commands?.register === 'function') capabilities.add('editor')
      const order = resolveModules(catalog, installed, abi, capabilities)
      const runtime = new ModuleRuntime(order)
      const home = new InkChapterSettingsHome()
      const prefs = new InkChapterPluginSettings(this.app, this.manifest, SETTINGS_SCHEMA_VERSION)
      const host: PackageHost = { app: this.app, settings: prefs, home }
      const cleanup = () => { home.dispose(); runtime.dispose(); prefs.dispose() }
      this.register(cleanup)
      try {
        this.registerSettings(prefs)
        const saved = prefs.get('moduleEnabled')
        const disabled = new Set(installed.filter(id => saved?.[id] === false))
        runtime.start(Object.fromEntries(order.map(spec => {
          if (!Object.prototype.hasOwnProperty.call(features, spec.id)) throw Error('缺少模块：' + spec.id)
          return [spec.id, (scope: ModuleScope) => features[spec.id](host, scope)]
        })), disabled)
        home.addPage({ id: 'modules', title: '模块管理', view: new ModulePage(runtime, prefs, catalog) })
        this.registerSettingTab(home)
      } catch (error) { cleanup(); throw error }
    }
  }
}
