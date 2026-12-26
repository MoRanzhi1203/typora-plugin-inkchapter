import { SettingTab } from '@typora-community-plugin/core'
import './settings-home.scss'

export interface SettingsSection {
  id: string
  title: string
  secondary?: boolean
  suspend?(): void
  view: Pick<SettingTab, 'containerEl' | 'onshow' | 'onhide'>
}

/** One framework route. A child owns its controls, focus and transient resources.
 * Nothing is mounted for an unavailable module. */
export class InkChapterSettingsHome extends SettingTab {
  get name(): string { return '墨章 InkChapter' }
  private active?: SettingsSection
  private readonly mounted = new Set<SettingsSection>()
  private selected?: string
  private readonly pages = new Map<string, SettingsSection>()
  private visible = false
  private modalWatch?: MutationObserver

  addPage(section: SettingsSection): () => void {
    if (this.pages.has(section.id)) throw Error('Duplicate settings page: ' + section.id)
    this.pages.set(section.id, section)
    if (this.visible) this.render()
    return () => {
      if (this.pages.get(section.id) !== section) return
      this.detach(section)
      this.pages.delete(section.id)
      if (this.visible) this.render()
    }
  }

  /** Select this registered tab in the framework's existing settings modal. */
  selectSection(section?: string): void {
    const entry = Array.from(document.querySelectorAll<HTMLElement>('.typ-modal__wrapper .typ-nav__item'))
      .find(item => item.dataset.name === this.name && item.getClientRects().length)
    if (!entry) return
    if (section && this.pages.has(section)) this.selected = section
    entry.click()
    if (section && this.visible && this.active?.id !== section) this.render()
  }

  onshow(): void {
    this.modalWatch?.disconnect()
    // Community core 2.9.x hides the wrapper on Escape without hiding its active tab.
    const wrapper = this.containerEl.closest<HTMLElement>('.typ-modal__wrapper')
    const sync = () => {
      const visible = !wrapper || (!wrapper.hidden && wrapper.style.display !== 'none')
      if (visible === this.visible) return
      if (!visible) { this.endSession(); return }
      this.visible = true
      this.render()
    }
    if (wrapper) {
      this.modalWatch = new MutationObserver(sync)
      this.modalWatch.observe(wrapper, { attributes: true, attributeFilter: ['style', 'hidden'] })
    }
    sync()
  }

  onhide(): void {
    this.modalWatch?.disconnect()
    this.modalWatch = undefined
    this.endSession()
  }

  private endSession(): void {
    this.visible = false
    for (const page of this.mounted) this.detach(page)
    this.containerEl.replaceChildren()
  }

  dispose(): void {
    this.onhide()
    this.pages.clear()
    this.containerEl.remove()
  }

  private detach(page: SettingsSection): void {
    if (!this.mounted.delete(page)) return
    if (this.active === page) this.active = undefined
    try { page.view.onhide() }
    catch (error) { console.error('[InkChapter] Settings cleanup failed', page.id, error) }
    finally { page.view.containerEl.remove() }
  }

  private render(): void {
    const section = this.pages.get(this.selected ?? '')
      ?? [...this.pages.values()].find(page => !page.secondary)
      ?? this.pages.values().next().value
    const nav = document.createElement('nav')
    nav.className = 'inkchapter-settings-sections'
    nav.setAttribute('aria-label', '墨章设置分类')
    for (const page of this.pages.values()) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = page.title
      button.dataset.section = page.id
      button.setAttribute('aria-pressed', String(section === page))
      button.onclick = () => {
        if (!this.visible || this.active === page || this.pages.get(page.id) !== page) return
        this.selected = page.id
        this.render()
        this.containerEl.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus({ preventScroll: true })
      }
      nav.appendChild(button)
    }
    this.containerEl.classList.add('inkchapter-settings-home')
    const old = this.containerEl.querySelector(':scope > .inkchapter-settings-sections')
    if (old) old.replaceWith(nav)
    else {
      const title = document.createElement('div')
      title.className = 'inkchapter-brand'
      title.textContent = this.name
      this.containerEl.prepend(title, nav)
    }
    // Child onshow() initializes drafts. Keep them for this settings session only.
    if (this.active && this.active !== section) this.active.suspend?.()
    for (const page of this.mounted) page.view.containerEl.hidden = page !== section
    this.active = section
    if (!section || this.mounted.has(section)) return
    section.view.containerEl.hidden = false
    this.selected = section.id
    this.mounted.add(section)
    this.containerEl.appendChild(section.view.containerEl)
    section.view.onshow()
  }
}
