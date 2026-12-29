// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import InkChapter from './main'

import { buffer as host, File as nativeFile } from '../test/mocks/typora'
vi.mock('@typora-community-plugin/core', () => ({
  Plugin: class {}, SettingTab: class {}, PluginSettings: class {}, Notice: { warning: vi.fn() },
}))
vi.mock('./style.scss', () => ({}))

it.each(['stale-heading', 'replaced-heading', 'repeat', 'edit-undo', 'reopen', 'locked', 'disk-conflict', 'composition', 'delegated', 'protected'])('commits only the live combined save: %s', async scenario => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkchapter-save-'))
  host.filePath = path.join(dir, 'chapter.md')
  host.text = '# Title\r\n\r\n![test](a.png)\r\n\r\nFigure Test'
  host.writes = 0
  fs.writeFileSync(host.filePath, host.text)
  const commits: string[] = []
  let allowed = true
  const service = (kind: string, before: string, after: string) => ({
    getSettings: () => ({ storageMode: 'source', syncTiming: 'save' }),
    runSync: (...args: unknown[]) => {
      const { markdown } = args.at(-1) as { markdown: string }
      if (kind === 'caption' && scenario === 'stale-heading') allowed = false
      if (kind === 'caption' && scenario === 'replaced-heading') plugin.numberingPersistence = undefined
      return markdown.includes(before) ? { status: 'APPLIED', current: () => allowed, nextMarkdown: markdown.replace(before, after),
        commitOwnership: (verified: string) => { if (verified === host.text) commits.push(kind) },
      } : { status: 'UNCHANGED', nextMarkdown: markdown }
    },
    markCommitted: vi.fn(),
  })
  const plugin = Reflect.construct(InkChapter, [])
  Object.assign(plugin, {
    app: { workspace: { activeFile: host.filePath } },
    documentUtilities: { host: { isSourceLocked: () => false } },
    numberingPersistence: service('heading', '# Title', '# 1. Title'),
    objectNumberingPersistence: service('caption', 'Figure Test', 'Figure 1 Test'),
  })
  const disposers: Array<() => void> = []
  const root = document.createElement('main')
  root.id = 'write'
  document.body.append(root)
  disposers.push(() => root.remove())
  vi.useFakeTimers()
  try {
    expect(plugin.source.writeControl.enabled).toBe(false)
    if (scenario !== 'protected') plugin.source.writeControl.toggle()
    if (scenario === 'protected' || scenario === 'stale-heading' || scenario === 'replaced-heading') {
      const original = host.text
      plugin.source.handlePersistenceSave()
      expect(host.writes).toBe(0)
      expect(host.text).toBe(original)
      expect(commits).toEqual([])
      expect(plugin.source.writeControl.enabled).toBe(scenario !== 'protected')
      return
    }
    if (scenario === 'delegated') {
      const original = host.text
      const release = plugin.source.holdEditor(vi.fn())
      plugin.source.handlePersistenceSave()
      await vi.advanceTimersByTimeAsync(2600)
      expect(host.text).toBe(original)
      expect(host.writes).toBe(0)
      expect(commits).toEqual([])
      release()
    }
    if (scenario === 'composition') {
      const on = () => () => {}
      plugin.app.workspace.on = on
      plugin.app.features = { markdownEditor: { on } }
      plugin.register = (dispose: () => void) => disposers.push(dispose)
      plugin.registerSettings = () => { throw Error('input listeners ready') }
      expect(() => plugin.onload()).toThrow('input listeners ready')
      const other = document.createElement('input')
      document.body.append(other)
      disposers.push(() => other.remove())
      const compose = (target: Element, name: string) => target.dispatchEvent(new CompositionEvent(name, {bubbles:true}))
      compose(root,'compositionstart')
      compose(other,'compositionend')
      plugin.source.handlePersistenceSave()
      expect(host.writes).toBe(0)
      expect(commits).toEqual([])
      compose(root,'compositionend')
    }
    plugin.source.handlePersistenceSave()
    expect(host.text).toBe('# 1. Title\r\n\r\n![test](a.png)\r\n\r\nFigure 1 Test')
    expect(commits).toEqual([])
    if (scenario === 'repeat') plugin.source.handlePersistenceSave()
    if (scenario === 'edit-undo') plugin.source.revision += 2
    if (scenario === 'reopen') plugin.source.generation++
    if (scenario === 'locked') plugin.documentUtilities.host.isSourceLocked = () => true
    fs.writeFileSync(host.filePath, scenario === 'disk-conflict' ? 'external' : host.text)
    // Control the completion order while reading the actual temporary file.
    vi.spyOn(fs.promises, 'readFile').mockImplementation(async () => fs.readFileSync(host.filePath, 'utf8'))
    await vi.advanceTimersByTimeAsync(2600)
    expect(host.writes).toBe(1)
    expect(commits).toEqual(scenario === 'repeat' || scenario === 'composition' || scenario === 'delegated' ? ['heading', 'caption'] : [])
  } finally {
    plugin.source.disposed = true
    for (const dispose of disposers.reverse()) dispose()
    vi.restoreAllMocks()
    vi.clearAllTimers()
    vi.useRealTimers()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

it.each(['composition', 'fast-repeat', 'editing', 'empty', 'locked', 'removed-input', 'replaced-root', 'external', 'reopened'])(
  'observes host disk saves without transferring stale ownership: %s', async scenario => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkchapter-observe-'))
    const file = path.join(dir, 'chapter.md')
    host.filePath = file
    host.writes = 0
    host.text = '# Opened'
    fs.writeFileSync(file, host.text)
    const plugin = Reflect.construct(InkChapter, [])
    const disposers: Array<() => void> = []
    const events = new Map<string, () => void>()
    const on = (name: string, handler: () => void) => { events.set(name, handler); return () => events.delete(name) }
    const fire = (name: string) => events.get(name)!()
    const claim = vi.fn()
    const plan = vi.fn(() => ({ status: 'APPLIED', nextMarkdown: host.text.replace('# ', '# 1. '), commitOwnership: claim }))
    let locked = scenario === 'locked'
    Object.assign(plugin, {
      app: { workspace: { activeFile: file, on }, features: { markdownEditor: { on } } },
      register: (dispose: () => void) => disposers.push(dispose),
      registerSettings: () => { throw Error('listeners registered') },
      documentUtilities: { host: { isSourceLocked: () => locked } },
      numberingPersistence: { getSettings: () => ({ storageMode: 'source', syncTiming: 'save' }), runSync: plan, markCommitted: vi.fn() },
    })
    const root = document.createElement('main'), input = document.createElement('input')
    root.id = 'write'
    document.body.append(root, input)
    const target = scenario === 'removed-input' ? input : root
    vi.useFakeTimers()
    try {
      vi.spyOn(fs.promises, 'readFile').mockImplementation(async () => fs.readFileSync(file, 'utf8'))
      expect(() => plugin.onload()).toThrow('listeners registered')
      plugin.source.writeControl.toggle()
      const ime = !['editing', 'empty', 'locked'].includes(scenario)
      if (ime) target.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      host.text = scenario === 'empty' ? '' : '# Interim'
      fire('edit')
      fire('file:will-save')
      expect(plan).toHaveBeenCalledTimes(scenario === 'editing' ? 1 : 0)
      expect(host.writes).toBe(scenario === 'editing' ? 1 : 0)
      fs.writeFileSync(file, host.text)
      if (scenario === 'removed-input') input.remove()
      else if (scenario === 'replaced-root') root.replaceWith(root.cloneNode())
      else if (ime) target.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      locked = false
      if (scenario === 'reopened') plugin.source.generation++
      if (scenario === 'external') fs.writeFileSync(file, 'external')
      host.text = '# Next'
      fire('edit')
      if (scenario !== 'fast-repeat') await vi.advanceTimersByTimeAsync(200)
      expect(claim).not.toHaveBeenCalled()
      fire('file:will-save')
      if (scenario === 'reopened' || scenario === 'external') {
        expect(host.writes).toBe(0)
        expect(fs.readFileSync(file, 'utf8')).toBe(scenario === 'external' ? 'external' : '# Interim')
        return
      }
      expect(host.text).toBe('# 1. Next')
      fs.writeFileSync(file, host.text)
      await vi.advanceTimersByTimeAsync(2600)
      expect(claim).toHaveBeenCalledExactlyOnceWith('# 1. Next')
    } finally {
      plugin.source.disposed = true
      for (const dispose of disposers.reverse()) dispose()
      input.remove()
      document.getElementById('write')?.remove()
      vi.restoreAllMocks()
      vi.clearAllTimers()
      vi.useRealTimers()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  },
)

it('rejects a stale editor root even with the same path, text and revision', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkchapter-owner-'))
  const file = host.filePath = path.join(dir, 'same.md')
  host.text = '# Same'
  host.writes = 0
  fs.writeFileSync(file, host.text)
  const plugin = Reflect.construct(InkChapter, [])
  Object.assign(plugin, {
    app: { workspace: { activeFile: file } },
    documentUtilities: { host: { isSourceLocked: () => false } },
  })
  const root = document.createElement('main')
  root.id = 'write'
  document.body.append(root)
  try {
    const lease = plugin.source.lease()
    host.filePath = ''
    expect(() => plugin.source.commit('# Wrong', 'image', lease)).toThrow('SOURCE_UNBOUND')
    host.filePath = file
    const source = document.createElement('div')
    source.id = 'typora-source'
    document.body.append(source)
    document.body.classList.add('typora-sourceview-on')
    try {
      expect(() => plugin.source.commit('# Wrong', 'image', lease)).toThrow('STALE_SOURCE')
    } finally {
      document.body.classList.remove('typora-sourceview-on')
      source.remove()
    }
    root.replaceWith(root.cloneNode())
    expect(() => plugin.source.commit('# Wrong', 'image', lease)).toThrow('STALE_SOURCE')
    expect(plugin.source.isCurrent(lease)).toBe(false)
    expect(host.writes).toBe(0)
    plugin.source.commit('# Valid', 'image', plugin.source.lease())
    expect(host.writes).toBe(1)
    expect(host.text).toBe('# Valid')
    expect(fs.readFileSync(file, 'utf8')).toBe('# Same')
  } finally {
    document.getElementById('write')?.remove()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

it('rebinds a same-name Save As without a workspace open event, without trusting a conflicting disk', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkchapter-save-as-'))
  const first = path.join(dir, 'same.md'), next = path.join(dir, 'saved', 'same.md')
  fs.mkdirSync(path.dirname(next))
  host.filePath = first
  host.text = '# Before'
  host.writes = 0
  fs.writeFileSync(first, host.text)
  const plugin = Reflect.construct(InkChapter, [])
  const disposers: Array<() => void> = []
  const on = () => () => {}
  Object.assign(plugin, {
    app: { workspace: { activeFile: first, on }, features: { markdownEditor: { on } } },
    register: (dispose: () => void) => disposers.push(dispose),
    registerSettings: () => { throw Error('listeners registered') },
    documentUtilities: { host: { isSourceLocked: () => false } },
  })
  const root = document.createElement('main')
  root.id = 'write'
  document.body.append(root)
  try {
    expect(() => plugin.onload()).toThrow('listeners registered')
    const original = plugin.source.lease()
    fs.writeFileSync(next, host.text)
    host.filePath = plugin.app.workspace.activeFile = next
    const live = plugin.source.lease()
    expect(plugin.source.isCurrent(original)).toBe(false)
    expect(() => plugin.source.commit('# Old', 'image', original)).toThrow()
    plugin.source.commit('# New', 'image', live)
    expect(host.writes).toBe(1)
    expect(host.text).toBe('# New')
    host.text = '# Before'
    fs.writeFileSync(first, '# External')
    host.filePath = plugin.app.workspace.activeFile = first
    expect(plugin.source.isCurrent(original)).toBe(false)
    expect(() => plugin.source.commit('# Wrong', 'image', plugin.source.lease())).toThrow('SOURCE_DISK_CONFLICT')
    expect(fs.readFileSync(first, 'utf8')).toBe('# External')
    expect(host.writes).toBe(1)
  } finally {
    for (const dispose of disposers.reverse()) dispose()
    root.remove()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})


it.each(['conflict', 'safe', 'late', 'target', 'parsing', 'other-path', 'other-buffer', 'escape', 'loading', 'changed-path'])('checks only the outgoing draft on native switch: %s', scenario => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkchapter-switch-'))
  const first = path.join(dir, 'first.md'), next = path.join(dir, 'next.md')
  host.filePath = first
  host.text = '# Initial'
  fs.writeFileSync(first, host.text)
  const plugin = Reflect.construct(InkChapter, [])
  const events = new Map<string, (file: string) => void>()
  const on = (name: string, handler: (file: string) => void) => {
    events.set(name, handler)
    return () => events.delete(name)
  }
  const disposers: Array<() => void> = []
  Object.assign(plugin, {
    app: { workspace: { activeFile: first, on }, features: { markdownEditor: { on } } },
    register: (dispose: () => void) => disposers.push(dispose),
  })
  const root = document.createElement('main')
  root.id = 'write'
  document.body.append(root)
  try {
    const source = plugin.source
    source.listen()()
    host.text = '# Unsaved'
    const check = vi.fn(() => {
      expect(source.lease().markdown).toBe('# Unsaved')
      return scenario !== 'conflict'
    })
    const protection = { currentFile: first, allowsNativeSave: check, dispose() {} }
    source.protection = protection
    const resume = vi.fn()
    source.interaction = { resume, dispose() {} }
    events.get('file:will-open')!(next)
    if (scenario === 'other-path') host.filePath = plugin.app.workspace.activeFile = next
    if (scenario === 'other-buffer') host.text = '\n'
    expect(() => source.lease()).toThrow('SOURCE_UNBOUND')
    if (['escape', 'loading', 'changed-path'].includes(scenario)) {
      const dialog = document.createElement('div')
      dialog.id = 'common-dialog'
      dialog.className = 'ty-three-way-buttons'
      document.body.append(dialog)
      Object.assign(nativeFile, { _onFileSwitching: false, isFileLoading: () => scenario === 'loading' })
      try {
        if (scenario === 'changed-path') host.filePath = plugin.app.workspace.activeFile = next
        source.onSwitchDialogClosed()
        if (scenario === 'escape') expect(source.lease().markdown).toBe('# Unsaved')
        else expect(() => source.lease()).toThrow('SOURCE_UNBOUND')
        expect(check).not.toHaveBeenCalled()
      } finally {
        Reflect.deleteProperty(nativeFile, '_onFileSwitching')
        Reflect.deleteProperty(nativeFile, 'isFileLoading')
        dialog.remove()
      }
      return
    }
    if (['late', 'target', 'parsing'].includes(scenario)) {
      Object.assign(nativeFile, { _onFileSwitching: true, _onInitParse: scenario === 'parsing',
        editor: { library: { _onSwitchDocumentTarget: scenario === 'target' ? next : undefined } } })
      try {
        expect(source.allowNativeSave(protection, true)).toBe(true)
        check.mockImplementationOnce(() => { source.revision++; return false })
        expect(source.allowNativeSave(protection, true, true)).toBe(false)
        expect(Reflect.get(nativeFile, '_onFileSwitching')).toBe(scenario !== 'late')
        expect(resume).toHaveBeenCalledOnce()
        expect(source.lease().markdown).toBe('# Unsaved')
      } finally {
        for (const prop of ['_onFileSwitching', '_onInitParse', 'editor']) Reflect.deleteProperty(nativeFile, prop)
      }
      return
    }
    expect(source.allowNativeSave(protection, true)).toBe(scenario === 'safe')
    expect(check).toHaveBeenCalledTimes(['safe', 'conflict'].includes(scenario) ? 1 : 0)
    if (scenario === 'conflict') {
      expect(resume).toHaveBeenCalledOnce()
      expect(source.lease().markdown).toBe('# Unsaved')
    } else expect(() => source.lease()).toThrow('SOURCE_UNBOUND')
    expect(fs.readFileSync(first, 'utf8')).toBe('# Initial')
  } finally {
    plugin.source.dispose()
    for (const dispose of disposers.reverse()) dispose()
    root.remove()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

it.each(['# Loaded', '\n'])('never binds the transient buffer between will-open and open: %j', async loaded => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkchapter-open-'))
  const first = path.join(dir, 'first.md'), next = path.join(dir, 'next.md')
  host.filePath = first
  host.text = '# First'
  fs.writeFileSync(first, host.text)
  fs.writeFileSync(next, loaded)
  const plugin = Reflect.construct(InkChapter, [])
  const events = new Map<string, (file: string) => void>()
  const on = (name: string, handler: (file: string) => void) => {
    events.set(name, handler)
    return () => events.delete(name)
  }
  const disposers: Array<() => void> = []
  Object.assign(plugin, {
    app: { workspace: { activeFile: first, on }, features: { markdownEditor: { on } } },
    register: (dispose: () => void) => disposers.push(dispose),
  })
  const root = document.createElement('main')
  root.id = 'write'
  document.body.append(root)
  try {
    plugin.source.listen()()
    const old = plugin.source.lease()
    const language = loaded === '# Loaded'
    root.innerHTML = '<pre class="md-fences"><span tabindex="0" class="'+(language ? 'ty-cm-lang-input' : 'other')+'"></span></pre>'
    const field = root.querySelector('span')!
    const blurred = vi.fn(() => plugin.source.lease().key)
    field.addEventListener('blur', blurred)
    field.focus()
    events.get('file:will-open')!(next)
    if (language) expect(blurred).toHaveReturnedWith(old.key)
    else expect(document.activeElement).toBe(field)
    field.removeEventListener('blur', blurred)
    host.filePath = plugin.app.workspace.activeFile = next
    host.text = '\n'
    expect(() => plugin.source.lease()).toThrow('SOURCE_UNBOUND')
    events.get('active-leaf:change')!(next)
    await Promise.resolve()
    expect(plugin.source.disk.base).toBeUndefined()
    expect(() => plugin.source.lease()).toThrow('SOURCE_UNBOUND')
    host.text = loaded
    events.get('file:open')!(next)
    await Promise.resolve()
    expect(plugin.source.lease().markdown).toBe(loaded)
    expect(plugin.source.disk.base).toBeDefined()
    expect(plugin.source.isCurrent(old)).toBe(false)
    expect(fs.readFileSync(next, 'utf8')).toBe(loaded)
    const reopened = plugin.source.lease()
    plugin.source.protection = { status:'dirty', dispose() {}, revalidate() {
      this.status = plugin.source.disk.inspect(reopened.key,host.text).state
      return true
    } }
    expect(plugin.source.verifiedOpening(old)).toBe(false)
    expect(plugin.source.verifiedOpening(reopened)).toBe(true)
    fs.writeFileSync(next,'# External')
    expect(plugin.source.verifiedOpening(reopened)).toBe(false)
    host.text = '# External'
    expect(plugin.source.disk.confirm(reopened.key,host.text)).toBe(true)
    expect(plugin.source.verifiedOpening(plugin.source.lease())).toBe(false)
  } finally {
    plugin.source.dispose()
    for (const dispose of disposers.reverse()) dispose()
    root.remove()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
