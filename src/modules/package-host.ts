import { ModuleManager } from '../core/module-manager'
import { bindModuleQueries } from '../core/module-actions'
import { File } from 'typora'
import { watchStartup } from '../infrastructure/installation-startup'
import { bindFileListSummaries } from '../infrastructure/file-tree-node'
import { bindHostGuides } from '../infrastructure/host-guides'
import { installHints } from '../utils/ui-interaction'
import '../infrastructure/shared-chrome.scss'
import { Plugin, SettingTab, type App, type PluginSettings } from '@typora-community-plugin/core'
import { CapabilityRegistry } from '../core/capability-registry'
import { requireModuleHost } from '../core/module-version'
import { ModuleRuntime, resolveModules, type ModuleScope, type ModuleSpec } from '../core/module-runtime'
import { SETTINGS_SCHEMA_VERSION } from '../core/settings-schema'
import { InkChapterPluginSettings } from '../settings/inkchapter-plugin-settings'
import { InkChapterSettingsHome } from '../settings/inkchapter-settings-home'
import { applyRibbonHiddenClass, resolveRibbonHidden } from '../settings/ribbon-visibility'
import { registerHostCompatibility } from '../settings/host-compatibility'
import type { InkChapterSettings } from '../settings/settings-model'

export interface PackageHost {
  pluginDir?:string
  settingsFile?:string
  actions: CapabilityRegistry
  modules: ModuleManager
  configuration: InkChapterPluginSettings
  app: App
  settings: PluginSettings<InkChapterSettings>
  home: InkChapterSettingsHome
}
export type PackageFeature = (host: PackageHost, scope: ModuleScope) => void

class ModulePage extends SettingTab {
  get name() { return '模块管理' }
  constructor(private runtime: ModuleRuntime, private manager: ModuleManager) { super() }
  private off?: () => void
  onhide() { this.off?.(); this.off = undefined }
  onshow() {
    this.off ??= this.runtime.subscribe(() => this.render())
    this.render()
  }
  private render() {
    this.containerEl.replaceChildren()
    this.addSettingTitle('墨章 · 模块管理')
    this.addSetting(row => {
      row.addName('安装与更新')
      row.addDescription('下方开关只控制已安装模块。要增加、卸载或更新模块，请在退出 Typora 后使用墨章模块安装管理器。')
    })
    for (const item of this.manager.catalog) {
      const state = this.runtime.state(item.id)
      const enabled = ['active', 'enabled', 'busy'].includes(state)
      const status = { starting: '启动中', stopping: '停止中', installed: '依赖已就绪，待启用', enabled: '已启用', active: '已激活', busy: '任务运行中',
        disabled: '已停用', restart: '等待重启', failed: '启动失败', blocked: '依赖未启用', uninstalled: '未安装' }[state]
      const names = (ids: readonly string[]) => ids.map(id => this.manager.catalog.find(spec => spec.id === id)?.name ?? id).join('、') || '无'
      const dependencies = this.manager.dependencies(item.id)
      this.addSetting(row => {
        row.addName(item.name)
        row.addDescription([status, item.version, '核心 ' + item.core, '依赖：' + names(dependencies.required),
          '可选：' + names(dependencies.optional), '依赖本模块：' + names(dependencies.requiredBy),
          '停用影响：' + names(dependencies.enabledDependents)].join(' · '))
        if (state === 'uninstalled') return
        const change = (intent: boolean | 'reload') => {
          try {
            const plan = this.manager.plan(item.id,intent)
            if (plan.reason === 'BUSY') throw Error('请等待任务结束')
            if (plan.steps.length > 1 && !window.confirm('将按顺序' + (plan.reload ? '停用并按相反顺序重新加载' : plan.enable ? '启用' : '停用') + '：' + names(plan.steps) + '。继续吗？')) {
              this.render()
              return
            }
            this.manager.apply(plan,{ local: true, check: () => {} })
            this.render()
          } catch (e) {
            this.render()
            const msg = document.createElement('div')
            msg.setAttribute('role', 'alert')
            msg.className = 'ic-module-feedback'
            const reason = e instanceof Error && /^(请先[启停]用：|请等待|模块未安装)/.test(e.message)
              ? e.message.replace(/^(请先启用：)(.+)$/, (_, prefix, id) => prefix + names([id]))
              : e instanceof Error && e.message === 'MODULE_RECOVERY_REQUIRED' ? '恢复未确认，请保存文档，退出并检查模块配置。'
              : '请检查模块依赖及配置文件是否已更改，重新打开设置后再试。'
            msg.textContent = item.name + '未能切换。' + reason
            this.containerEl.prepend(msg)
          }
        }
        row.addCheckbox(input => {
          input.checked = enabled
          input.disabled = ['busy','starting','stopping'].includes(state)
          input.setAttribute('aria-label', '启用' + item.name)
          input.onchange = () => change(input.checked)
        })
        if (state === 'active' && this.manager.plan(item.id,'reload').reason === 'NONE') row.addButton(button => {
          button.textContent = '重新加载'
          button.setAttribute('aria-label','重新加载' + item.name)
          button.onclick = () => change('reload')
        })
      })
    }
  }
}

/** The build supplies exactly the factories from the verified dependency closure. */
export function packagePlugin(catalog: ModuleSpec[], installed: string[], features: Record<string, PackageFeature>, abi: string) {
  return class extends Plugin<InkChapterSettings> {
    onload() {
      const version = (File as unknown as { option?: { appVersion?: string } }).option?.appVersion
      requireModuleHost(this.manifest, this.app.platform, version, this.app.coreVersion)
      const capabilities = new Set<string>()
      if (this.app.workspace && typeof document !== 'undefined') capabilities.add('workspace')
      if (typeof this.app.features?.markdownEditor?.on === 'function' && typeof this.app.commands?.register === 'function') capabilities.add('editor')
      const order = resolveModules(catalog, installed, abi, capabilities)
      const actions = new CapabilityRegistry()
      const runtime = new ModuleRuntime(order, actions)
      const home = new InkChapterSettingsHome()
      const prefs = new InkChapterPluginSettings(this.app, this.manifest, SETTINGS_SCHEMA_VERSION, installed.includes('headings'))
      const manager = new ModuleManager(catalog,actions,{ runtime, prefs },abi,capabilities)
      const host: PackageHost = { pluginDir:this.manifest.dir,settingsFile:this.dataPath,actions, modules: manager, configuration: prefs, app: this.app, settings: prefs, home }
      const cleanup = () => { home.dispose(); runtime.dispose(); prefs.dispose() }
      this.register(cleanup)
      try {
        this.register(bindModuleQueries(actions,manager,this.manifest.version))
        this.register(bindHostGuides(version))
        this.register(bindFileListSummaries(File))
        const hints = installHints()
        this.register(() => hints.dispose())
        this.register(this.app.workspace.on('active-leaf:change', hints.clear))
        this.registerSettings(prefs)
        const saved = prefs.get('moduleEnabled')
        const disabled = new Set(installed.filter(id => saved?.[id] === false))
        runtime.start(Object.fromEntries(order.map(spec => {
          if (!Object.prototype.hasOwnProperty.call(features, spec.id)) throw Error('缺少模块：' + spec.id)
          return [spec.id, (scope: ModuleScope) => features[spec.id](host, scope)]
        })), disabled)
        home.addPage({ id: 'modules', title: '模块管理', view: new ModulePage(runtime, manager) })
        this.register(registerHostCompatibility(home, prefs, version))
        this.registerSettingTab(home)
        const body = document.body
        const syncRibbon = () => applyRibbonHiddenClass(body, resolveRibbonHidden(prefs.storedUi().ribbon))
        this.register(() => { applyRibbonHiddenClass(body, false) })
        this.register(prefs.onChange('ui', syncRibbon))
        syncRibbon()
        this.register(watchStartup(this.manifest.dir,runtime,() => prefs.configurationReady))
      } catch (error) { cleanup(); throw error }
    }
  }
}
