import { execFile } from 'child_process'
import * as path from 'path'
import { findTreeNodeByExactPath } from './file-tree-node'

// Read only a yes/no answer from Explorer. The file is never interpolated into code or arguments.
const selection = String.raw`
$ErrorActionPreference = 'Stop'
$shell = New-Object -ComObject Shell.Application
for ($i=0; $i -lt 16; $i++) {
  foreach ($win in $shell.Windows()) {
    try {
      if ([IO.Path]::GetFileName($win.FullName) -ne 'explorer.exe') { continue }
      $items = $win.Document.SelectedItems()
      if ($items.Count -eq 1 -and [string]::Equals($items.Item(0).Path,$env:INK_REVEAL_FILE,[StringComparison]::OrdinalIgnoreCase)) {
        [Console]::Write('selected')
        exit 0
      }
    } catch { continue }
  }
  Start-Sleep -Milliseconds 100
}
exit 1
`
function explorerSelected(file:string) {
  const exe = path.join(process.env.SystemRoot || 'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
  return new Promise<boolean>(resolve=>{
    execFile(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',selection],{
      windowsHide:true,timeout:4500,maxBuffer:1024,encoding:'utf8',env:{ ...process.env,INK_REVEAL_FILE:file },
    },(error,text)=>resolve(!error && text==='selected'))
  })
}

export function activeTreeFile(root:Document,file:string) {
  const node = findTreeNodeByExactPath(root,file)
  if (!node?.isConnected || !node.classList.contains('active') || root.querySelectorAll('#file-library-tree .file-library-node.active').length!==1) return false
  const rect = node.getBoundingClientRect()
  if (rect.width<=0 || rect.height<=0) return false
  const hit = root.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)
  return !!hit && node===hit.closest('.file-library-node')
}

/** Only native commands on this window's current document; no click fallback or file chooser. */
export function currentReveal(workspace:unknown,editor:unknown) {
  return (file:string,target:'tree'|'explorer'):Promise<boolean>|undefined => {
    const active = () => {
      const key = (workspace as {activeFile?:unknown})?.activeFile
      return typeof key==='string' && path.isAbsolute(key) && !path.relative(key,file)
    }
    if (!active()) return
    if (target==='explorer') {
      const bridge = (window as Window & { JSBridge?:{showInFinder?(file:string):void} }).JSBridge
      if (process.platform!=='win32' || typeof bridge?.showInFinder!=='function') return
      bridge.showInFinder(file)
      return explorerSelected(file).then(ok=>ok && active())
    }
    const library = (editor as { library?: {revealInFileTree?():void} })?.library
    if (target!=='tree' || typeof library?.revealInFileTree!=='function') return
    library.revealInFileTree()
    return (async()=>{
      for (let i=0;i<30 && active();i++) {
        if (activeTreeFile(document,file)) return true
        await new Promise(resolve=>setTimeout(resolve,60))
      }
      return false
    })()
  }
}
