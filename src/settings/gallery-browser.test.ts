// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { openGallery } from './gallery-browser'
import type { GalleryHost } from './gallery-browser'
import { resolveImageSettings } from '../image-management/image-settings'
import { galleryDirectory, transferGalleryItem, galleryObjectUrl } from '../image-management/gallery-transfer'

vi.mock('../image-management/gallery-transfer', async original => ({
  ...await original<typeof import('../image-management/gallery-transfer')>(),
  galleryDirectory: vi.fn(), transferGalleryItem: vi.fn(), galleryObjectUrl: vi.fn(),
}))
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); vi.resetAllMocks() })
function setup(writable = true) {
  const root = document.createElement('section')
  document.body.append(root)
  const settings = resolveImageSettings({ enabled: true, uploadService: 'github', defaultRemoteProfileId: 'source',
    remoteProfiles: ['source','public'].map(id => ({ remoteProfileId: id, owner: 'example', repository: id,
      provider: 'github', customUrlBase: '', credentialReferenceId: id, branch: 'main', remoteDirectory: 'images', enabled: true, urlStrategy: 'raw' })) })
  const repos = settings.remoteProfiles.map((profile,id) => ({ profile, id, branch: 'main', private:false, writable }))
  const confirm = vi.fn(() => true)
  const files = ['one.png','two.png','three.gif'].map(name => ({ name, address: name, size: 1, read: vi.fn().mockResolvedValue({}) }))
  vi.mocked(galleryDirectory).mockResolvedValue({ folders: [], files })
  const close = openGallery(root, { settings, index: '', current: () => true, act: vi.fn(), confirm,
    session: { selected: (profile: unknown) => repos.find(r => r.profile === profile) } } as unknown as GalleryHost)
  const click = (text: string) => Array.from(root.querySelectorAll('button')).find(b => b.textContent === text)!.click()
  const boxes = () => Array.from(root.querySelectorAll<HTMLInputElement>('input[type=checkbox]'))
  return { root, confirm, close, click, boxes, files }
}

it('distinguishes a failed read from an empty directory and recovers on refresh', async () => {
  const { root, click, close } = setup()
  await vi.waitFor(() => expect(root.textContent).toContain('3 张'))
  vi.mocked(galleryDirectory).mockRejectedValueOnce(Error('LIBRARY_CONFIG_READ_FAILED'))
  click('刷新')
  await vi.waitFor(() => expect(root.querySelector('output')?.textContent).toContain('图库配置读取失败'))
  expect(root.textContent).not.toContain('当前目录为空')
  expect(root.textContent).not.toContain('导入图片')
  vi.mocked(galleryDirectory).mockResolvedValueOnce({ files: [], folders: [] })
  click('刷新')
  await vi.waitFor(() => expect(root.querySelector('output')?.textContent).toContain('当前目录为空'))
  expect(root.textContent).toContain('导入图片')
  close()
})
it('excludes filtered items from a batch and retries only the failure', async () => {
  const { root, click, boxes, files, close } = setup()
  await vi.waitFor(() => expect(boxes()).toHaveLength(3))
  boxes().forEach(c => c.click())
  const search = root.querySelector<HTMLInputElement>('input[type=search]')!
  search.value = '.png'; search.dispatchEvent(new Event('input'))
  vi.mocked(transferGalleryItem).mockResolvedValueOnce('已复用').mockRejectedValueOnce(Error('REMOTE_CONFLICT')).mockResolvedValueOnce('已复制')
  click('上传选中图片')
  await vi.waitFor(() => expect(root.textContent).toContain('重试失败项'))
  expect(root.querySelector('output')?.textContent).toContain('复用 1 · 失败 1')
  click('重试失败项')
  await vi.waitFor(() => expect(root.querySelector('output')?.textContent).toContain('成功 1'))
  expect(vi.mocked(transferGalleryItem).mock.calls.map(c => c[1])).toEqual([files[0],files[1],files[1]])
  close()
})
it('requires explicit disclosure before a public cross-repository copy and releases preview resources on close', async () => {
  const { click, boxes, files, confirm, close } = setup()
  await vi.waitFor(() => expect(boxes()).toHaveLength(3))
  click('云端图库')
  await vi.waitFor(() => expect(boxes()).toHaveLength(3))
  const signal = vi.mocked(galleryDirectory).mock.calls.at(-1)![3]
  expect(files[0].read).not.toHaveBeenCalled()
  boxes()[0].click(); confirm.mockReturnValue(false); click('跨仓复制')
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('图片将公开'))
  expect(transferGalleryItem).not.toHaveBeenCalled()
  const revoke = vi.fn()
  vi.stubGlobal('URL', { revokeObjectURL: revoke })
  try {
    vi.mocked(galleryObjectUrl).mockReturnValue('blob:preview')
    click('预览'); await vi.waitFor(() => expect(galleryObjectUrl).toHaveBeenCalledOnce())
    close()
    expect(signal.aborted).toBe(true)
    expect(revoke).toHaveBeenCalledWith('blob:preview')
  } finally { vi.unstubAllGlobals() }
})

it('keeps the chosen destination across redraws and clears stale comparisons and retries on change', async () => {
  const { root, click, boxes, close } = setup()
  await vi.waitFor(() => expect(boxes()).toHaveLength(3))
  const target = () => root.querySelector<HTMLSelectElement>('[aria-label="目标云端图库"]')!
  boxes()[0].click()
  target().selectedIndex = 1; target().dispatchEvent(new Event('change'))
  boxes()[1].click()
  expect(target().selectedIndex).toBe(1)
  vi.mocked(transferGalleryItem).mockResolvedValueOnce('已同步').mockRejectedValueOnce(Error('REMOTE_CONFLICT'))
  click('检查云端副本')
  await vi.waitFor(() => expect(root.textContent).toContain('重试失败项'))
  expect(target().selectedIndex).toBe(1)
  expect(root.textContent).toContain('已同步')
  target().selectedIndex = 0; target().dispatchEvent(new Event('change'))
  expect(root.textContent).not.toMatch(/已同步|重试失败项|失败 1/)
  expect(transferGalleryItem).toHaveBeenCalledTimes(2)
  close()
})

it('only offers a new copy for differing content, confirms visibility and skips without writing', async () => {
  const { root, click, boxes, files, confirm, close } = setup()
  await vi.waitFor(() => expect(boxes()).toHaveLength(3))
  boxes().forEach(box => box.click())
  const target = root.querySelector<HTMLSelectElement>('[aria-label="目标云端图库"]')!
  target.selectedIndex = 1; target.dispatchEvent(new Event('change'))
  vi.mocked(transferGalleryItem).mockResolvedValueOnce('已同步').mockResolvedValueOnce('内容不同').mockResolvedValueOnce('未找到对应文件')
  click('检查云端副本')
  await vi.waitFor(() => expect(root.textContent).toContain('另存副本'))
  confirm.mockReturnValue(false); click('另存副本')
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/将公开.*1 张.*-copy/))
  expect(transferGalleryItem).toHaveBeenCalledTimes(3)
  click('跳过')
  expect(boxes().map(box => box.checked)).toEqual([true,false,true])
  boxes()[1].click()
  confirm.mockReturnValue(true); vi.mocked(transferGalleryItem).mockResolvedValueOnce('已复制')
  click('另存副本')
  await vi.waitFor(() => expect(root.textContent).toContain('已复制'))
  const calls = vi.mocked(transferGalleryItem).mock.calls
  expect(calls).toHaveLength(4)
  expect(calls[3][1]).toBe(files[1])
  expect(calls[3][4]).toBe('alternate')
  close()
})

it('allows checking a read-only destination without offering a write', async () => {
  const { root, boxes, close } = setup(false)
  await vi.waitFor(() => expect(boxes()).toHaveLength(3))
  boxes()[0].click()
  expect(root.textContent).toContain('目标图库只读')
  expect(root.textContent).toContain('检查云端副本')
  expect(root.textContent).not.toContain('上传选中图片')
  expect(transferGalleryItem).not.toHaveBeenCalled()
  close()
})
