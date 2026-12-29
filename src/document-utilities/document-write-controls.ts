export interface DocumentWriteControls {
  state(): { available: boolean; enabled: boolean } | undefined
  toggle(): void
  shortcut(): string
  subscribe(listener: () => void): () => void
}

export function mountDocumentWriteControls(host: HTMLElement, controls: DocumentWriteControls): () => void {
  const label = host.ownerDocument.createElement('label')
  label.style.paddingInline = '8px'
  const input = host.ownerDocument.createElement('input')
  input.type = 'checkbox'
  input.dataset.control = 'auto-write'
  label.append(input, ' 启用文档自动写入')
  host.replaceChildren(label)
  const update = () => {
    const state = controls.state()
    label.hidden = !state
    input.disabled = !state?.available
    input.checked = state?.enabled === true
    const status = !state?.available ? '文档尚未就绪' : state.enabled ? '自动写入已启用' : '保护模式'
    label.title = [status, controls.shortcut()].filter(Boolean).join(' · ')
  }
  input.onchange = () => {
    if (controls.state()?.available) controls.toggle()
    update()
  }
  label.onpointerenter = update
  update()
  return controls.subscribe(update)
}
