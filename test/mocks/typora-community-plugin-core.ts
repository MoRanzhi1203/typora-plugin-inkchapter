/** Minimal SettingTab rendering adapter for jsdom interaction tests. */
export class SettingTab {
  readonly containerEl = document.createElement('div')

  addSettingTitle(title: string): void {
    const heading = document.createElement('h3')
    heading.textContent = title
    this.containerEl.appendChild(heading)
  }

  addSetting(build: (setting: Record<string, any>) => void): void {
    const row = document.createElement('div')
    const setting: Record<string, any> = {
      addName(name: string) {
        row.dataset.settingName = name
        const label = document.createElement('span')
        label.textContent = name
        row.appendChild(label)
      },
      addDescription(description: string) {
        const text = document.createElement('small')
        text.textContent = description
        row.appendChild(text)
      },
      addCheckbox(configure: (checkbox: Record<string, any>) => void) {
        const input = document.createElement('input')
        input.type = 'checkbox'
        configure({
          get checked() { return input.checked },
          set checked(value: boolean) { input.checked = value },
          set onchange(callback: () => void) {
            input.addEventListener('change', callback)
          },
        })
        row.appendChild(input)
      },
      addSelect(configure: (select: Record<string, any>) => void) {
        const select = document.createElement('select')
        configure({
          add(option: HTMLOptionElement) { select.add(option) },
          get value() { return select.value },
          set value(value: string) { select.value = value },
          set onchange(callback: () => void) {
            select.addEventListener('change', callback)
          },
        })
        row.appendChild(select)
      },
      addText(configure: (input: HTMLInputElement) => void) {
        const input = document.createElement('input')
        configure(input)
        row.appendChild(input)
      },
    }
    build(setting)
    this.containerEl.appendChild(row)
  }
}
