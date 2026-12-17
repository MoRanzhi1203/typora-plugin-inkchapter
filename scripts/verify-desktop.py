"""Serial Windows smoke test. The observer only reports the current fixture and loaded instance."""
import ctypes
import os
import host_presets as presets
import hashlib
import json
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

import psutil
import win32api as api
import win32con as c
import win32gui as gui
import win32process
import win32com.client
from PIL import ImageGrab

ctypes.windll.user32.SetProcessDPIAware()
root = Path(__file__).resolve().parents[1]
exe = Path(os.environ.get('TYPORA_EXE') or shutil.which('Typora.exe') or 'Typora.exe').resolve()
suite, folder = sys.argv[1:]
vault = Path(folder).resolve()
ux=suite in ('content-fold-ux-a','content-fold-ux-b','content-fold-ux-c')
fold_suites = ('content-fold-ux-a','content-fold-ux-b','content-fold-ux-c','content-fold-protect-perf','content-fold-protect','content-fold-protect-files','content-fold-protect-large','content-fold-insertion-control','content-fold-png-guard','content-fold-publication','content-fold-ui', 'content-fold-export', 'content-fold-edit', 'content-fold-image', 'content-fold-lifecycle', 'content-fold-nav', 'content-fold-notice','content-fold-image-ui','content-fold-image-write','content-fold-image-export','content-fold-image-life','content-fold-image-custom','content-fold-image-name','content-fold-image-assets','content-fold-image-save','content-fold-image-ime','content-fold-image-guard','content-fold-image-source','content-fold-image-picker','content-fold-image-race','content-fold-boundary','content-fold-range','content-fold-copy','content-fold-profiles','content-fold-insertion','content-fold-project','content-fold-handoff','content-fold-offline','content-fold-gallery','content-fold-interface','content-fold-scopes','content-fold-presets','content-fold-duplicate','content-fold-formula','content-fold-reorder','content-fold-section','content-fold-move-control','content-fold-move','content-fold-chapters','content-fold-owner','content-fold-stability','content-fold-save','content-fold-external','content-fold-native','content-fold-eol','content-fold-markers','content-fold-marker-refusal','content-fold-auto','content-fold-autoswitch','content-fold-profile','content-fold-download','content-fold-reload','content-fold-window','content-fold-peer','content-fold-clipboard','content-fold-repair','content-fold-badge','content-fold-diagnostic','content-fold-ime','content-fold-extract','content-fold-level','content-fold-clear','content-fold-lock','content-fold-resize','content-fold-resize-control')
enabled = suite!='content-fold-ux-a' and suite not in ('content-fold-insertion-control','content-fold-native','content-fold-resize-control','content-fold-move-control') and suite in ('export', 'long-png', *fold_suites)
doc = vault / ({'export': 'Export-Fixture.md', 'long-png': 'Long-PNG.md',
                **dict.fromkeys(fold_suites, 'Content-Fold.md')}.get(suite, 'NoPlugin.md'))
launch_args = (['--force-device-scale-factor=1.5'] if ux and (vault/'mode.txt').read_text().strip() in ('dense','image-panel') else []) + (['--force-device-scale-factor=1'] if suite in ('content-fold-image-ui','content-fold-image-write','content-fold-image-ime','content-fold-diagnostic') or (ux and (vault/'mode.txt').read_text().strip()=='visual') else []) + [str(doc)]
if (suite=='content-fold-native' and (vault/'portable.json').is_file()) or (suite=='content-fold-png-guard' and (vault/'external.txt').is_file()):
    launch_args.insert(0,'--host-resolver-rules=MAP * ~NOTFOUND')
config = vault / '.typora'
receipt = config / 'inkchapter-runtime-load.json'
snapshot = vault / 'observer.json'
command = vault / 'observer-command.json'
owned_docs=(doc,vault/'Second.md') if ux else (doc,vault/'saved'/'Content-Fold.md',vault/'saved'/'Renamed.md') if suite in ('content-fold-window','content-fold-scopes','content-fold-gallery','content-fold-project') else (doc,)


def require(ok, message):
    if not ok:
        raise RuntimeError('BLOCKED: ' + message)


def wait(fn, seconds=15):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        result = fn()
        if result:
            return result
        time.sleep(.15)
    raise TimeoutError('BLOCKED: ' + fn.__name__)


def windows(pid):
    found = []
    def collect(h, _):
        if gui.IsWindowVisible(h) and win32process.GetWindowThreadProcessId(h)[1] == pid:
            found.append(h)
    gui.EnumWindows(collect, None)
    return found


def desktop():
    if not gui.GetForegroundWindow():
        return False
    if suite=='content-fold-window':
        other=root/'artifacts'/(vault/'peer-name.txt').read_text().strip()
        require(other.parent==root/'artifacts' and other.resolve()==other and other.name.startswith('hp-content-fold-peer-'),'peer path')
        state=json.loads((other/'windows.json').read_bytes())['open']
        peer=psutil.Process(state['pid'])
        require(peer.create_time()==state['created'] and Path(peer.exe()).samefile(exe) and
                peer.cmdline()[1:]==[str(other/'Content-Fold.md')] and state['hwnd'] in windows(peer.pid) and
                state['path']==str(other/'Content-Fold.md') and not (other/'finish.flag').exists(),'peer session')
        group={peer.pid,*(p.pid for p in peer.children(recursive=True))}
        return all(p.pid in group for p in psutil.process_iter(['name']) if p.info['name'].casefold()==exe.name.casefold())
    # Do not depend on a functional PowerShell runtime (CET startup failures).
    return not any(p.info['name'].casefold() == exe.name.casefold()
                   for p in psutil.process_iter(['name']))


def cleanup_session(process, owner, born, read_state, source_before):
    """Close only the process launched for this disposable fixture."""
    pid = process.pid
    evidence = {'pid': pid, 'created': born, 'fixture': doc.name, 'mode': 'already-exited'}
    descendants = []

    def same_process():
        try:
            return (process.poll() is None and owner.create_time() == born and
                    Path(owner.exe()).samefile(exe) and owner.cmdline()[1:] == launch_args)
        except (OSError, psutil.Error):
            return False

    def document_windows():
        titles={f.name+suffix for f in owned_docs for suffix in (' - Typora','\u2022 - Typora')}
        return [h for h in windows(pid) if gui.GetWindowText(h) in titles]

    try:
        if process.poll() is not None:
            return
        require(same_process(), 'test process identity changed before cleanup')
        descendants = [p for p in owner.children(recursive=True) if p.name().lower() == exe.name.lower()]
        matches = document_windows()
        if not matches and suite=='content-fold-stability':
            matches=wait(lambda: document_windows() if same_process() and read_state() else None,12)
        require(len(matches) == 1, 'cleanup could not identify a unique fixture window')
        h, = matches
        state = read_state()
        disk = doc.read_bytes()
        evidence.update(hwnd=h, title=gui.GetWindowText(h), diskUnchanged=disk == source_before,
                        diskSha256=hashlib.sha256(disk).hexdigest(),
                        bufferSha256=(state or {}).get('bufferSha256'),
                        normalizedBufferMatchesDisk=(state or {}).get('normalizedBufferMatchesDisk'))
        if ux or suite.startswith('content-fold-protect') or suite in ('content-fold-copy','content-fold-png-guard','content-fold-reload',
                'content-fold-image-ui','content-fold-image-write','content-fold-image-ime','content-fold-diagnostic','content-fold-repair'):
            # Never answer native dialogs. Only retire the unique disposable process after the observation.
            state=read_state()
            dialogs=[x for x in windows(pid) if gui.GetWindow(x,4)==h and gui.GetClassName(x)=='#32770']
            # Move off the fixture controls before enumerating transient tooltip windows.
            if gui.GetForegroundWindow()==h and gui.IsWindowEnabled(h) and not dialogs:
                title_point=gui.ClientToScreen(h,(350,16))
                if gui.GetAncestor(gui.WindowFromPoint(title_point),2)==h:
                    api.SetCursorPos(title_point);time.sleep(.35)
            others=[x for x in windows(pid) if x!=h and x not in dialogs and gui.GetClassName(x)!='SoPY_Status' and
                    gui.GetWindowText(x)!='Developer Tools - typora://app/typemark/window.html']
            if gui.GetForegroundWindow() not in [h,*dialogs] and not others and same_process():
                win32com.client.Dispatch('WScript.Shell').AppActivate(pid);time.sleep(.3)
            require(state and state['path'] in {str(f) for f in owned_docs} and not others and same_process() and
                    gui.GetForegroundWindow() in [h,*dialogs] and doc.resolve()==doc,'cannot retire unverified fixture')
            if dialogs or not state['normalizedBufferMatchesDisk'] or '•' in gui.GetWindowText(h):
                evidence['mode']='isolated-fixture-end-no-dialog-input'
                owner.terminate()
            else:
                evidence['mode']='normal-clean-close'
                gui.PostMessage(h,c.WM_CLOSE,0,0)
            process.wait(timeout=10)
            return
        gui.PostMessage(h, c.WM_CLOSE, 0, 0)
        evidence['mode'] = 'normal-close'
        deadline = time.monotonic() + 5
        while process.poll() is None and time.monotonic() < deadline:
            if not same_process():
                if process.poll() is not None:
                    return
                raise RuntimeError('BLOCKED: test process identity changed while closing')
            foreground = gui.GetForegroundWindow()
            if (foreground in windows(pid) and gui.GetWindow(foreground, 4) == h and
                    gui.GetClassName(foreground) == '#32770'):
                buttons, captions = [], []
                def find(child, _):
                    if not gui.IsWindowVisible(child):
                        return
                    caption = gui.GetWindowText(child).replace('&', '').strip()
                    if gui.GetClassName(child) == 'Static':
                        captions.append(caption.lower())
                    if gui.GetClassName(child) == 'Button' and caption.lower() in {
                            "don't save", 'discard changes', 'discard', '不保存', '放弃更改'}:
                        buttons.append(child)
                gui.EnumChildWindows(foreground, find, None)
                if (len(buttons) == 1 and any('save' in text or '保存' in text for text in captions)
                        and read_state() and same_process() and foreground == gui.GetForegroundWindow()):
                    gui.PostMessage(buttons[0], c.BM_CLICK, 0, 0)
                    evidence['mode'] = 'discard-fixture-changes'
            time.sleep(.15)
        if process.poll() is not None:
            return

        # A dismissed window can leave the renderer flushing files under load.
        # Wait on our original process handle; this path never kills a process.
        if not gui.IsWindow(h):
            try:
                process.wait(timeout=12)
                return
            except subprocess.TimeoutExpired:
                raise RuntimeError('BLOCKED: closed fixture is still exiting')

        # A minimized last window can survive WM_CLOSE without a save dialog.
        # Require a recent binding and rule out all other visible document windows.
        state = read_state()
        require(same_process() and state and document_windows() == [h],
                'cannot prove isolated fixture ownership for termination')
        other = [x for x in windows(pid) if x != h and gui.GetClassName(x) != 'SoPY_Status'
                 and gui.GetWindowText(x) != 'Developer Tools - typora://app/typemark/window.html']
        require(not other, 'other windows present; test process retained')
        evidence['mode'] = 'terminate-verified-fixture'
        owner.terminate()
        process.wait(timeout=8)
    finally:
        evidence['processExitCode'] = process.poll()
        _, remaining = psutil.wait_procs(descendants, timeout=8)
        evidence['remainingTyporaChildren'] = [p.pid for p in remaining]
        name = 'cleanup-reopen.json' if (vault/'cleanup.json').exists() else 'cleanup.json'
        if (vault/name).exists():
            name='cleanup-'+str(pid)+'.json'
        (vault/name).write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding='utf8')
        require(not remaining, 'test Typora child processes did not exit')


source_probe = r'''        let proof=null, held=null, previousAuto=null
        const probe=action=>{
          if(File.bundle?.filePath!==fixture||!document.hasFocus())return
          const plugin=this.app.plugins.instances['ranzhi.inkchapter']
          const lease=plugin.source.lease(), root=lease.root
          const before=lease.markdown, next=before.replace('END-CODE','END-COMMITTED')
          if((action!=='policy'&&before===next)||!root||(action!=='policy'&&normalize(fs.readFileSync(fixture,'utf8'))!==normalize(before)))throw Error('unexpected source')
          const result=proof={action,generation:lease.generation,revision:lease.revision,root:root.id,active:plugin.source.binding().activePath===lease.key}
          const attempt=token=>{
            try{plugin.source.commit(next,'acceptance',token);return 'written'}catch(e){return String(e.message)}
          }
          if(action==='auto-on'){
            result.original=previousAuto=File.option.enableAutoSave
            result.available=typeof File.saveAndBackup==='function'
            File.option.enableAutoSave=true
            result.enabled=File.option.enableAutoSave
          }else if(action==='auto-off'){
            File.option.enableAutoSave=previousAuto
            result.restored=File.option.enableAutoSave
          }else if(action==='policy'){
            result.settings=[plugin.numberingPersistence,plugin.objectNumberingPersistence].map(x=>({
              effective:x.getSettings(),summary:x.getStatusSummary(),owners:x.getConfig().ownership
            }))
            result.pending=!!plugin.source.pendingSave
            result.key=plugin.numberingPersistence.getDocumentKey()
            result.text=before
          }else if(action==='marker-conflict'){
            const disk=fs.readFileSync(fixture,'utf8'), external=disk+'external'
            try{
              fs.writeFileSync(fixture,external)
              result.allowed=!!plugin.prepareIndentMigration(fixture,before)
              plugin.numberingService.migrateLegacyMarkersIfPresent()
              result.preserved=editor.getMarkdown()===before&&fs.readFileSync(fixture,'utf8')===external
            }finally{if(fs.readFileSync(fixture,'utf8')===external)fs.writeFileSync(fixture,disk)}
          }else if(action==='disk-conflict'){
            // Use a dedicated fixture only; exercise the production will-save handler while the versions differ.
            const B=reqnode('buffer').Buffer, disk=fs.readFileSync(fixture), external=B.concat([disk,B.from('external change')])
            try{
              fs.writeFileSync(fixture,external)
              plugin.source.handlePersistenceSave()
              result.outcome=attempt(lease)
              result.preserved=fs.readFileSync(fixture).equals(external)&&editor.getMarkdown()===before
            }finally{if(fs.readFileSync(fixture).equals(external))fs.writeFileSync(fixture,disk)}
          }else if(action==='guard'){
            // Synchronous fault injection; never trigger a host file operation with the path masked.
            const saved=[]
            try{
              // This host derives activeFile from the same bundle; hold the real tab path across the fault.
              const tab=this.app.workspace, descriptor=Object.getOwnPropertyDescriptor(tab,'activeFile')
              Object.defineProperty(tab,'activeFile',{configurable:true,value:fixture})
              saved.push([tab,descriptor,'activeFile'])
              for(const obj of [File.bundle,File]){
                const desc=Object.getOwnPropertyDescriptor(obj,'filePath')
                if(!desc&&!obj.filePath)continue
                Object.defineProperty(obj,'filePath',{configurable:true,value:undefined})
                saved.push([obj,desc,'filePath'])
              }
              result.missing=plugin.source.binding()
              result.unbound=attempt(lease)
            }finally{for(const [obj,desc,key] of saved.reverse())if(desc)Object.defineProperty(obj,key,desc);else delete obj[key]}
            const replacement=document.createElement('div')
            replacement.id='write'
            try{
              root.id='fixture-detached-write';root.before(replacement)
              result.replaced=attempt(lease)
            }finally{replacement.remove();root.id='write'}
            result.unchanged=editor.getMarkdown()===before
            held=lease
          }else if(action==='commit'){
            result.outcome=attempt(lease)
            result.exact=editor.getMarkdown()===next
          }else if(action==='expired'){
            result.oldGeneration=held.generation
            result.oldCurrent=plugin.source.isCurrent(held)
            result.outcome=attempt(held)
          }
        }
'''

diagnostic_probe = r'''        const diagHost=()=>this.app.plugins.instances['ranzhi.inkchapter']?.documentUtilities?.host
        const trace={writes:[],checks:0,notices:[],clicks:[]}
        let oldPanel,delayed
        document.addEventListener('click',e=>{
          if(e.isTrusted)trace.clicks.push([e.target.closest('button')?.innerText,e.target.closest('[data-diagnostic-id]')?.dataset.diagnosticId])
        },true)
        const diagStep=action=>{
          const host=diagHost(), ctl=host.diagnosticFixController, env=ctl.env
          if(action==='hook'){
            const render=ctl.ui.renderFixPanel
            ctl.ui.renderFixPanel=(state,handlers)=>{
              if(state.phase==='input'&&!oldPanel)oldPanel=handlers
              return render(state,handlers)
            }
            for(const key of ['applyMarkdown','recheck','notify']){
              const fn=env[key]
              env[key]=(...args)=>{
                if(key==='applyMarkdown')trace.writes.push([sha(args[1]),sha(args[0])])
                if(key==='recheck')trace.checks++
                if(key==='notify')trace.notices.push(args[0])
                return fn(...args)
              }
            }
          }else if(action==='hold'){
            const finish=ctl.finish
            ctl.finish=function(...args){
              ctl.finish=finish
              const read=env.getSnapshot, timer=env.schedule
              env.getSnapshot=()=>null
              env.schedule=(cb,ms)=>{delayed=cb;trace.held=ms}
              try{return finish.apply(this,args)}finally{env.getSnapshot=read;env.schedule=timer}
            }
          }else if(action==='release'){
            const before=[ctl.generation,trace.checks,trace.writes.length,trace.notices.length]
            oldPanel.onCancel();delayed()
            trace.released=[before,[ctl.generation,trace.checks,trace.writes.length,trace.notices.length]]
          }else if(action==='caret'){
            const root=document.getElementById('write'),walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
            let node
            while((node=walk.nextNode())&&!node.data.includes('BADGE-CARET')){}
            node.parentElement.scrollIntoView({block:'center'});root.focus()
            getSelection().collapse(node,5)
          }else if(action==='replace'){
            const p=this.app.plugins.instances['ranzhi.inkchapter'], live=p.source.lease()
            const next=live.markdown.replace('![](large.png)','![](replacement.png)')
            if(next===live.markdown||normalize(live.markdown)!==normalize(fs.readFileSync(fixture,'utf8')))throw Error('replacement input')
            p.source.commit(next,'acceptance',live)
            trace.replacement=sha(next)
          }else if(action==='name'){
            const input=document.querySelector('.inkchapter-doc-expand__fix input')
            input.value='Demo';input.dispatchEvent(new Event('input',{bubbles:true}))
          }
        }
        const diagState=(box,hit)=>{
          const host=diagHost(), fix=host?.diagnosticFixController, snap=fix?.env.getSnapshot()
          const all=s=>[...document.querySelectorAll(s)].filter(box)
          const state=el=>el&&[el.innerText?.slice(0,55),box(el),hit(el),el.disabled,el.getAttribute('aria-label')]
          return {trace,mode:host?.documentHub?.mode,gen:fix?.generation,busy:fix?.busy,phase:host?.diagnosticInteractionState?.phase,
            selected:host?.diagnosticInteractionState?.diagnosticId,highlights:all('[data-ink-drawer-row-mount].is-selected').map(el=>el.dataset.diagnosticId),verified:snap?.structuralVerified,doc:snap?.documentKey,
            items:snap?.diagnostics.map(d=>[d.code,d.id,d.line]),
            rows:all('[data-ink-drawer-row-mount][data-diagnostic-id]').map(el=>[el.dataset.diagnosticId,state(el),state(el.querySelector('button'))]),
            buttons:all('.inkchapter-doc-toolbar-ui button:not(.inkchapter-doc-expand__diag-fix),.inkchapter-doc-expand__fix button').map(state),
            fields:all('.inkchapter-doc-expand__fix input').map(state),
            chips:all('.inkchapter-heading-diagnostic-reason__item').map(el=>[el.dataset.inkDiagnosticId,state(el),getComputedStyle(el).color]),
            offset:getSelection()?.anchorOffset,drawer:box(document.querySelector('.inkchapter-doc-expand__layout')),
            heading:box(document.querySelector('#write h3')),
            badges:all('.inkchapter-heading-diagnostic-reason,[class*=blank-run],[class*=diagnostic-reason]').slice(0,12).map(el=>[el.className,state(el)]),
            active:document.activeElement?.id,anchor:getSelection()?.anchorNode?.textContent?.slice(0,20),
            snippet:editor.getMarkdown().slice(0,160)}
        }
'''

ime_probe = r'''        let proof=null
        const trusted=[]
        for(const name of ['compositionstart','compositionend','keydown','input','beforeinput'])window.addEventListener(name,e=>{
          if(e.isTrusted)trusted.push([name,e.inputType||e.code||e.data?.length,!!e.target.closest?.('#write'),e.isComposing])
        },true)
        const imeStep=action=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter'], root=document.getElementById('write')
          const text=[...root.querySelectorAll(':scope > p')].find(el=>el.innerText.includes('IME-ANCHOR'))
          if(action==='caret'){
            text.scrollIntoView({block:'center'})
            const walk=document.createTreeWalker(text,NodeFilter.SHOW_TEXT),range=document.createRange()
            let node
            while((node=walk.nextNode())&&!node.data.includes('IME-ANCHOR')){}
            document.getElementById('write').focus();range.selectNodeContents(node);range.collapse(false)
            getSelection().removeAllRanges();getSelection().addRange(range)
          }
          if(action==='external'){
            const input=document.createElement('input');document.body.append(input)
            try{for(const type of ['compositionstart','compositionend'])input.dispatchEvent(new CompositionEvent(type,{bubbles:true}))}
            finally{input.remove()}
          }
          if(action==='replace'){
            if(p.source.composing)throw Error('active keyboard')
            const replacement=document.createElement('div')
            text.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))
            const started=p.source.composing,external=document.createElement('input')
            document.body.append(external)
            external.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))
            external.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))
            external.remove()
            const retained=p.source.composing&&p.source.composingTargets.size===1
            try{
              root.id='fixture-disconnected-root';replacement.id='write';root.before(replacement)
              proof={started,retained,retired:!p.source.composing}
            }finally{replacement.remove();root.id='write';text.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))}
            return
          }
          proof={trusted,composing:p.source.composing,owners:p.source.composingTargets.size,focus:document.activeElement.closest('#write')!=null,
            anchor:text?.innerText,revision:p.source.revision,pending:!!p.source.pendingSave}
        }
'''

extract_probe = r'''        let proof=null, stage='', resume=null
        const filePath=reqnode('path'), dir=filePath.join(filePath.dirname(fixture),'Content-Fold.assets')
        const payload=fs.readFileSync(filePath.join(filePath.dirname(fixture),'small.png'))
        const dest=filePath.join(dir,crypto.createHash('sha256').update(payload).digest('hex')+'.png')
        const io=fs.promises, mkdir=io.mkdir, open=io.open
        const pause=phase=>new Promise((resolve,reject)=>{
          proof.phase=phase
          const timeout=setTimeout(()=>{resume=null;reject(Error('fixture wait expired'))},18000)
          resume=()=>{clearTimeout(timeout);resume=null;resolve()}
        })
        io.mkdir=async function(file,...args){
          const result=await mkdir.call(this,file,...args)
          if(stage==='mkdir'&&filePath.resolve(file).toLowerCase()===dir.toLowerCase())await pause('mkdir')
          return result
        }
        io.open=async function(file,flags,...args){
          const handle=await open.call(this,file,flags,...args)
          if((stage==='write'||stage==='switch')&&flags==='wx'&&filePath.resolve(file).toLowerCase()===dest.toLowerCase()){
            const write=handle.writeFile
            handle.writeFile=async function(data){
              const result=await write.call(this,data)
              await pause('write')
              return result
            }
          }
          return handle
        }
        const confirm=window.confirm
        window.confirm=function(message){
          if(stage&&File.bundle.filePath===fixture&&message.startsWith('将提取 1 张图片')){
            fs.writeFileSync(filePath.join(filePath.dirname(fixture),'prompt.json'),JSON.stringify({stage,
              bound:message.toLowerCase().includes(dir.toLowerCase()),owner:fixture,stamp:Date.now()}))
          }
          return confirm.call(this,message)
        }
        this.restoreIO=()=>{io.mkdir=mkdir;io.open=open;window.confirm=confirm}
        const extractStep=action=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter']
          if(action==='release'){
            if(!resume)throw Error('no pending action')
            proof.aborted=p.imageConversion?.signal.aborted??null;resume()
          }else if(action==='finish'){
            proof.after=sha(editor.getMarkdown());proof.busy=!!p.imageConversion
            proof.generation=p.source.generation;proof.exists=fs.existsSync(dest)
            if(stage==='success')this.restoreIO()
          }else{
            if(p.imageConversion||resume)throw Error('another task')
            stage=action;proof={stage,before:sha(editor.getMarkdown()),start:p.source.generation}
          }
        }
'''

paste_probe = r'''        let proof=null
        const changes=[],received=[]
        document.addEventListener('paste',e=>{
          if(e.target.closest?.('#write')&&e.isTrusted)received.push(e.clipboardData?.getData('text/plain')==='##### PASTE-CHECK')
        },true)
        const pasteStep=action=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter'], n=p.numberingService, en=n.levelRangeEnforcer
          if(!this.pasteHook){
            this.pasteHook=true
            for(const method of ['enforceAfterMutation','enforceAfterPaste']){
              const original=en[method]
              en[method]=function(...args){
                const answer=original.apply(this,args)
                const active=this.debounceTimer!=null
                const added=args[1]?.map(x=>x.tagName)||[]
                if(active||added.length)changes.push({method,active,added,level:n.getEffectiveMaxLevel()})
                if(active&&added.includes('H5')&&this.releaseLimit){
                  this.releaseLimit=false;n.setDefaultMaxLevel(6);changes.push({released:n.getEffectiveMaxLevel()})
                }
                return answer
              }
            }
            const reload=en.callbacks.reloadContent
            en.callbacks.reloadContent=md=>{changes.push({write:sha(md)});return reload(md)}
          }
          if(action!=='read'){
            const text=[...document.querySelectorAll('#write > p')].find(el=>el.innerText.includes(action))
            text.scrollIntoView({block:'center'})
            const sel=getSelection(),walk=document.createTreeWalker(text,NodeFilter.SHOW_TEXT),range=document.createRange()
            let node
            while((node=walk.nextNode())&&!node.data.includes(action)){}
            document.getElementById('write').focus()
            range.selectNodeContents(node)
            if(action==='LIMIT-CHANGE'){range.collapse(false);en.releaseLimit=true}
            sel.removeAllRanges();sel.addRange(range)
          }
          proof={level:n.getEffectiveMaxLevel(),text:editor.getMarkdown(),changes,received,
            selected:getSelection().toString(),focus:document.activeElement.closest('#write')!=null}
        }
'''

clear_probe = r'''        const ids=new WeakMap()
        let id=0
        const cursor=()=>{
          const u=editor.undo
          return {index:u.index,stack:u.commandStack.map(e=>{
            if(!e||typeof e!=='object')return typeof e
            if(!ids.has(e))ids.set(e,++id)
            return [ids.get(e),Object.keys(e).slice(0,6)]
          }).slice(-6)}
        }
        const settingTarget=kind=>{
          if(kind==='rules')return document.querySelector('.inkchapter-wb-tab[data-wb-tab=rules]')
          if(kind==='clear')return [...document.querySelectorAll('button')].find(b=>b.textContent==='移除墨章管理的源码编号')
          const labels=[...document.querySelectorAll('body *')].filter(el=>!el.closest('#write')&&el.children.length===0&&el.getClientRects().length)
          return labels.find(el=>el.textContent.trim()==='标题编号')||labels.find(el=>el.textContent.trim().endsWith('标题编号'))||labels.find(el=>el.textContent.trim()==='墨章')
        }
        const historyState=()=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter'],service=p?.numberingPersistence, saved=service?.clearHistory
          if(!service)return {}
          const digest=s=>crypto.createHash('sha256').update(s,'utf16le').digest('hex')
          return {active:!!saved,gen:saved?.generation,index:saved?.index,undone:saved?.undone,
            live:saved?.command===editor.undo.commandStack[saved?.index],before:saved?.before===digest(editor.getMarkdown()),after:saved?.after===digest(editor.getMarkdown())}
        }
        const settingsState=(box,hit)=>({owner:historyState(),history:cursor(),
          targets:Object.fromEntries(['heading','rules','clear'].map(kind=>{
            const e=settingTarget(kind);return [kind,e?[e.textContent.trim(),box(e),hit(e)]:null]
          })),
          selected:document.querySelector('.inkchapter-wb-tab[aria-selected=true]')?.dataset.wbTab,
          removed:[...document.querySelectorAll('.inkchapter-wb-panel *')].find(el=>!el.children.length&&el.textContent.includes('已移除'))?.innerText
        })
'''

lock_probe = r'''        let proof=null
        const attempts=[], inputs=[]
        for(const type of ['beforeinput','paste','keydown'])window.addEventListener(type,e=>{
          if(!e.isTrusted)return
          const row={type,action:e.inputType||e.code||type,blocked:false,editor:!!e.target.closest?.('#write'),target:e.target.tagName}
          inputs.push(row);setTimeout(()=>{row.blocked=e.defaultPrevented},0)
        },true)
        const lockStep=action=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter']
          if(action==='lock-deny'){
            if(!p.isSourceWriteBlocked())throw Error('fixture is not locked')
            const lease=p.source.lease()
            for(const kind of ['diagnostic','image']){
              let outcome='written'
              try{p.source.commit(lease.markdown.replace('LOCK-TEXT','WRONG'),kind,lease)}catch(e){outcome=e.message}
              attempts.push([kind,outcome])
            }
          }
          if(action==='lock-caret'||action==='lock-select'){
            const text=[...document.querySelectorAll('#write > p')].find(el=>el.innerText.includes('LOCK-TEXT'))
            text.scrollIntoView({block:'center'})
            document.getElementById('write').focus()
            const range=document.createRange(),sel=getSelection()
            const walk=document.createTreeWalker(text,NodeFilter.SHOW_TEXT)
            let node
            while((node=walk.nextNode())&&!node.data.includes('LOCK-TEXT')){}
            const start=node.data.indexOf('LOCK-TEXT')
            range.setStart(node,start);range.setEnd(node,start+9)
            if(action==='lock-caret')range.collapse(false)
            sel.removeAllRanges();sel.addRange(range)
          }
        }
        const lockState=(box,hit)=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter']
          const buttons=[...document.querySelectorAll('.inkchapter-doc-status-host button')].filter(hit)
          const status=document.querySelector('.inkchapter-doc-status')
          const text=document.querySelector('#write > p')
          return {attempts,inputs,editable:text?.isContentEditable,modify:getComputedStyle(text).webkitUserModify,
            ownEditable:text?.getAttribute('contenteditable'),rootModify:getComputedStyle(document.querySelector('#write')).webkitUserModify,
            locked:p.isSourceWriteBlocked(),ui:status?.dataset.locked,open:status?.getAttribute('aria-expanded'),
            buttons:buttons.map(b=>[b.dataset.tab||b.innerText.slice(0,40),box(b),b.disabled]),
            caret:getSelection()?.anchorNode?.parentElement?.closest('#write > p')?.innerText?.slice(0,30),selected:getSelection()?.toString()==='LOCK-TEXT',
            original:editor.getMarkdown().includes('LOCK-TEXT'),generation:p.source.generation}
        }
'''

resize_control = r'''        const passive=new ResizeObserver(()=>{})
        for(const el of document.querySelectorAll('content,#write'))passive.observe(el)
'''

resize_probe = r'''        const base=window.ResizeObserver, log={created:[],events:[],warnings:[],loaded:!!this.app.plugins.instances['ranzhi.inkchapter']}
        const now=()=>Math.round(performance.now()*10)/10
        const mark=e=>[e.tagName,e.id,e.getAttribute('class')?.slice(0,90)]
        const shape=()=>[...document.querySelectorAll('html,body,content,footer,#write,.typ-tabs-wrapper')].map(el=>{
          const {top,height}=el.getBoundingClientRect(),css=getComputedStyle(el)
          return [el.tagName,top,height,css.bottom,css.paddingBottom,css.fontSize,css.borderBottomWidth,css.marginBottom,el.getBoundingClientRect().width,css.width]
        })
        const changes=[]
        const record=entries=>{
          for(const e of entries){
            if(!e.target.closest||e.target.closest('#write,.inkchapter-document-utility-overlay'))continue
            changes.push([now(),...mark(e.target),e.attributeName,e.target.getAttribute('style')?.slice(0,120)])
            if(changes.length>40)changes.shift()
          }
        }
        const mutations=new MutationObserver(record)
        mutations.observe(document.documentElement,{subtree:true,attributes:true,attributeFilter:['class','style'],childList:true})
        const wrapped=class extends base {
          constructor(callback){
            const id=log.created.length
            super((entries,observer)=>{
              const entry={id,at:now(),target:entries.slice(0,4).map(e=>[...mark(e.target),e.contentRect.width,e.contentRect.height])}
              entry.before=shape()
              log.events.push(entry);if(log.events.length>60)log.events.shift()
              try{return callback.call(observer,entries,observer)}finally{entry.end=now();entry.after=shape()}
            })
            log.created.push({id,at:now(),stack:String(new Error().stack).slice(0,650)})
          }
        }
        window.ResizeObserver=wrapped
        const capture=e=>{if(e.message?.includes('ResizeObserver'))log.warnings.push({at:now(),events:log.events.slice(-10),geometry:shape(),changes:changes.slice(-15)})}
        addEventListener('error',capture)
        this.restoreResize=()=>{mutations.disconnect();if(window.ResizeObserver===wrapped)window.ResizeObserver=base;removeEventListener('error',capture)}
        this.resizeLog=log
'''

stability_probe = r'''        let monitor=null
        const metrics=action=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter']
          if(!monitor&&p){
            const token=p.source.lease(), times=[], gaps=[], start=performance.now()
            let last=start
            const tick=()=>{
              const now=performance.now();gaps.push(Math.round(now-last));last=now
              monitor.raf=requestAnimationFrame(tick)
            }
            const key=e=>{
              if(!e.isTrusted||e.code!=='Space'||!e.target.closest?.('#write'))return
              const begin=performance.now()
              requestAnimationFrame(()=>requestAnimationFrame(()=>times.push(Math.round(performance.now()-begin))))
            }
            document.addEventListener('keydown',key,true)
            monitor={p,token,start,times,gaps,key,raf:requestAnimationFrame(tick)}
          }
          if(!monitor)return null
          const {token,p:owner,start,times,gaps}=monitor
          const maxGap=gaps.reduce((a,b)=>Math.max(a,b),0)
          gaps.length=0
          const counts=(source,events)=>events.map(k=>source?._listeners?.[k]?.length??null)
          const result={elapsed:Math.round(performance.now()-start),rev:owner.source.revision,gen:owner.source.generation,
            registered:owner._disposables?.length,workspace:counts(this.app.workspace,['file:open','active-leaf:change','file:will-save']),
            editorEvents:counts(this.app.features.markdownEditor,['edit']),
            renderedMath:[...document.querySelectorAll('#write .md-math-block')].filter(e=>e.querySelector('mjx-container,svg,.MathJax')).length,
            heap:performance.memory?.usedJSHeapSize,framesMaxMs:maxGap,keyToSecondFrameMs:times.splice(0),
            bars:document.querySelectorAll('#write .inkchapter-content-toolbar--langbar').length,
            images:document.querySelectorAll('#write img').length,math:document.querySelectorAll('#write .md-math-block').length,
            nodes:document.getElementsByTagName('*').length,disposed:owner.source.disposed,compositions:owner.source.composingTargets.size,
            queues:[owner.source.pendingSave,owner.imageScopeTimer,owner.imageDownloadController].map(Boolean),
            services:[owner.documentUtilities,owner.numberingService,owner.captionService,owner.imageAssetService].map(Boolean),
            current:owner.source.isCurrent(token),oldRoot:token.root===document.getElementById('write')}
          if(action==='retired'){
            try{owner.source.commit(token.markdown.replace('END-CODE','WRONG'),'acceptance',token);result.refusal='written'}
            catch(e){result.refusal=e.message}
            cancelAnimationFrame(monitor.raf);document.removeEventListener('keydown',monitor.key,true)
          }
          return result
        }
'''

profile_probe = r'''        let proof=null
        const sessions=[], restorers=[]
        let session=null, measured=null
        const profileStart=()=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter'], host=p?.documentUtilities?.host
          const hook=(obj,names)=>{
            for(const name of names.split(' ')){
              if(!obj||typeof obj[name]!=='function')continue
              const original=obj[name], desc=Object.getOwnPropertyDescriptor(obj,name)
              const wrapped=function(...args){
                const s=session
                if(!s)return original.apply(this,args)
                const start=performance.now()
                try{return original.apply(this,args)}finally{
                  const item=s.timings[name]??=[0,0,0]; item[0]++
                  const time=performance.now()-start
                  item[1]+=time;item[2]=Math.max(item[2],time)
                }
              }
              obj[name]=wrapped
              restorers.push(()=>{if(obj[name]===wrapped){if(desc)Object.defineProperty(obj,name,desc);else delete obj[name]}})
            }
          }
          hook(editor,'getMarkdown')
          hook(p?.numberingService,'doRefresh flushRefresh')
          hook(p?.captionService,'refresh refreshFormulaNumbering')
          hook(host,'requestDiagnosticsRecompute renderHeadingDiagnosticMarkers applyGeometry renderToolbarFromCurrentState renderDiagnosticsButton buildDocumentPositionContext')
          hook(host?.contentBlockToolbar,'syncGeometry syncFenceViews syncDiagnosticMarks')
          const key=e=>{
            if(!e.isTrusted||e.code!=='Space'||!e.target.closest?.('#write'))return
            const sample=session={start:performance.now(),timings:{},enabled:!!p}
            sessions.push(sample)
            requestAnimationFrame(()=>requestAnimationFrame(()=>{
              sample.secondFrame=Math.round(performance.now()-sample.start)
              if(session===sample)session=null
            }))
          }
          document.addEventListener('keydown',key,true)
          restorers.push(()=>document.removeEventListener('keydown',key,true))
          const imgs=[...document.querySelectorAll('#write img')]
          const begin=performance.now()
          measured={count:imgs.length,rendered:imgs.filter(x=>x.naturalWidth>0).length}
          Promise.all(imgs.map(x=>x.decode())).then(()=>{measured.warmDecodeMs=performance.now()-begin},()=>{measured.failed=true})
        }
        const profile=action=>{
          if(action==='profile-start')profileStart()
          if(action==='profile-stop')while(restorers.length)restorers.pop()()
          const formulas=[...document.querySelectorAll('#write .md-math-block')]
          proof={sessions,images:measured,formulas:formulas.length,rendered:formulas.filter(e=>e.querySelector('mjx-container,svg,.MathJax')).length,
            activeHooks:restorers.length,heap:performance.memory?.usedJSHeapSize}
        }
'''

download_probe = r'''        let proof=null, transferProbe=null
        const transferStep=action=>{
          const plugin=this.app.plugins.instances['ranzhi.inkchapter']
          if(!transferProbe){
            const service=plugin.imageDownloadService, original=service.fetchImpl
            const evidence=transferProbe={mode:'',attempts:{},started:[],complete:[],aborts:[],release:[],plugin}
            service.fetchImpl=async(url,init)=>{
              const u=new URL(url), file=u.pathname.split('/').pop()
              if(u.origin!=='https://www.w3.org'||!['valid-html401.png','valid-xhtml10.png'].includes(file))throw Error('unexpected fixture url')
              const n=evidence.attempts[file]=(evidence.attempts[file]||0)+1
              evidence.started.push(file)
              if(evidence.mode==='failed'||(evidence.mode==='retry'&&n===1))throw TypeError('isolated offline fault')
              if(evidence.mode==='held')await new Promise((resolve,reject)=>{
                const abort=()=>{evidence.aborts.push(file);reject(new DOMException('cancelled','AbortError'))}
                init.signal.addEventListener('abort',abort,{once:true})
                evidence.release.push(()=>{init.signal.removeEventListener('abort',abort);resolve()})
              })
              if(init.signal.aborted)throw new DOMException('cancelled','AbortError')
              const response=await original(url,init)
              evidence.complete.push([file,response.status])
              return response
            }
          }
          const t=transferProbe
          const command=id=>this.app.commands.run('ranzhi.inkchapter:inkchapter.image.'+id)
          if(['held','failed','retry'].includes(action)){
            t.mode=action;t.attempts={};t.release=[];t.aborts=[];t.started=[];t.complete=[]
            command('download-document-remote')
          }else if(action==='cancel')command('cancel-download')
          else if(action==='release')t.release.splice(0).forEach(fn=>fn())
          else if(action==='stop')this.app.plugins.unloadPlugin('ranzhi.inkchapter')
          const btn=document.querySelector('.inkchapter-task[data-state=error] button')?.getBoundingClientRect()
          proof={attempts:t.attempts,started:t.started,complete:t.complete,aborts:t.aborts,running:!!t.plugin.imageDownloadController,
            close:btn&&[btn.x,btn.y,btn.width,btn.height],generation:t.plugin.source.generation,disposed:t.plugin.source.disposed}
        }
'''

word_probe = r'''        const api=editor.export, native=api.exportToNative
        const word={calls:0,returned:0}, descriptor=Object.getOwnPropertyDescriptor(api,'exportToNative')
        let release=null,held=false
        const capture=function(format,done,...rest){
          if(!held||format!=='docx')return native.call(this,format,done,...rest)
          word.calls++
          return native.call(this,format,function(raw,...args){
            word.original=sha(raw);word.pandoc=raw.startsWith('Pandoc (Meta ');word.bytes=raw.length
            release=()=>{release=null;return done.call(this,raw,...args)}
          },...rest)
        }
        api.exportToNative=capture
        this.restoreWord=()=>{
          if(api.exportToNative!==capture)return
          if(descriptor)Object.defineProperty(api,'exportToNative',descriptor)
          else delete api.exportToNative
        }
        const wordStep=action=>{
          if(action==='word-start'){
            if(held||api.exportToNative===capture)throw Error('export bridge not bound')
            held=true
            const bound=api.exportToNative
            api.exportToNative=function(format,done,...args){
              api.exportToNative=bound
              return bound.call(this,format,function(raw,...rest){
                word.returned++;word.received=sha(raw)
                return done.call(this,raw,...rest)
              },...args)
            }
          }else if(action==='word-release'){
            word.restored=api.exportToNative===capture
            if(!word.restored||!release||this.app.plugins.instances['ranzhi.inkchapter'])throw Error('late callback precondition')
            release();this.restoreWord();word.released=api.exportToNative===native
          }
        }
'''

window_probe = r'''        let proof=null, originLease=null, rootIds=new WeakMap(), nextRoot=0
        const where=reqnode('path'), neighbor=where.join(where.dirname(fixture),'saved','Content-Fold.md')
        const renamed=where.join(where.dirname(fixture),'saved','Renamed.md')
        const windowStep=action=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter']
          const live=p.source.lease(), active=File.bundle.filePath
          if(![fixture,neighbor,renamed].includes(active)||!p.source.isCurrent(live))throw Error('unbound')
          if(!rootIds.has(live.root))rootIds.set(live.root,++nextRoot)
          if(!originLease)originLease=live
          proof={path:active,editor:live.key,renderer:live.renderer,root:rootIds.get(live.root),gen:live.generation,
            registered:p._disposables.length,workspace:['file:open','active-leaf:change','file:will-save'].map(k=>this.app.workspace._listeners[k]?.length),
            revision:live.revision,originalCurrent:p.source.isCurrent(originLease),id:p.numberingService.getDocumentKey(),
            matches:normalize(live.markdown)===normalize(fs.readFileSync(active,'utf8')),
            source:sha(live.markdown),locked:p.isSourceWriteBlocked(),title:document.title,active:this.app.workspace.activeFile}
          if(action==='old'){
            if(p.source.isCurrent(originLease))throw Error('old lease accepted')
            try{p.source.commit(live.markdown.replace('END-CODE','STALE-WRITE'),'acceptance',originLease);proof.late='written'}
            catch(e){proof.late=e.message}
          }else if(action==='fresh'){
            if(active!==neighbor||!proof.matches)throw Error('not a saved copy')
            const next=live.markdown.replace('END-CODE','FRESH-WRITE')
            if(next===live.markdown)throw Error('missing sentinel')
            p.source.commit(next,'acceptance',live)
            proof.written=editor.getMarkdown()===next
          }else if(action==='back')this.app.workspace.activeEditor.openFile(fixture)
          else if(action==='renamed')this.app.workspace.activeEditor.openFile(renamed)
        }
'''

interface_probe = r'''        let proof={},oldType,styleKey
        const settingNode=(name)=>[...document.querySelectorAll('body *:not(#write *)')].find(n=>!n.children.length&&n.innerText?.trim()===name&&n.getClientRects().length)
        const findControl=label=>{
          let node=settingNode(label)
          for(let i=0;node&&i<4;i++,node=node.parentElement){
            const cb=node.querySelector('input[type=checkbox]');if(cb)return cb
          }
        }
        const uiElements=()=>({head:settingNode('标题编号'),ui:settingNode('墨章 · 界面'),
          preview:[...document.querySelectorAll('select')].find(el=>el.textContent.includes('预览 5 行')&&el.getClientRects().length),
          auto:findControl('编辑代码时自动展开'),format:document.querySelector('.inkchapter-wb-tab[data-wb-tab=scheme]'),
          card:[...document.querySelectorAll('.inkchapter-format-card-title')].find(n=>n.innerText.includes('验收一'))})
        const interfaceStep=action=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter'],svc=p.numberingService
          if(action==='seed'){
            const formats=['roman-mixed','letter-mixed'].map((presetId,i)=>{
              svc.applyPresetToScope(presetId,'document',svc.getDocumentKey())
              return {id:'local-'+i,name:i?'验收二':'验收一',description:'',createdAt:1,updatedAt:2,version:1,
                basedOn:{type:'built-in',presetId},settings:svc.getEffectiveSettings()}
            })
            svc.saveFormatLibrary({version:1,formats,preferences:{hiddenBuiltInPresetIds:[],customFormatOrder:['local-1','local-0']}})
          }
          if(action==='professional'){
            styleKey='inkchapter.layout.typography:'+p.source.binding().editorPath
            oldType=localStorage.getItem(styleKey)
            if(oldType!==null)throw Error('unexpected saved style')
            localStorage.setItem(styleKey,JSON.stringify({version:2,editorMode:'professional',tableStyle:'academic',tableMode:'full'}))
            window.dispatchEvent(new StorageEvent('storage',{key:styleKey}))
          }
          if(action==='reset'&&styleKey&&oldType===null){
            localStorage.removeItem(styleKey);window.dispatchEvent(new StorageEvent('storage',{key:styleKey}));styleKey=null
          }
          const node=uiElements()[action]
          if(node)node.scrollIntoView({block:'center'})
          proof={key:svc.getDocumentKey(),action,found:!!node}
        }
        const interfaceUI=(box,hit)=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter'],ui=p.readUiSettings(),targets=uiElements()
          const table=document.querySelector('#write table'),cap=document.querySelector('#write .inkchapter-caption-table')
          const native=[...document.querySelectorAll('[class*=table]')].filter(e=>!e.closest('table')&&!String(e.className).includes('inkchapter')&&e.getClientRects().length).slice(-14)
          const cards=[...document.querySelectorAll('.inkchapter-format-card')].filter(el=>el.innerText.includes('验收')).map(el=>[el.querySelector('.inkchapter-format-card-title').textContent,[...el.querySelectorAll('.inkchapter-format-card-preview-line')].map(n=>n.textContent)])
          return {targets:Object.fromEntries(Object.entries(targets).map(([k,n])=>[k,[box(n),hit(n),n?.checked,n?.value]])),cards,
            count:[...document.querySelectorAll('select')].filter(e=>e.textContent.includes('预览 5 行')).length,
            lines:ui.codeBlockPreviewLines,expand:ui.codeBlockAutoExpandOnEdit,table:box(table),caption:box(cap),text:cap?.innerText,align:cap&&getComputedStyle(cap).textAlign,
            gap:table?.closest('figure')?.style.getPropertyValue('--ic-table-gap'),has:CSS.supports('selector(:has(*))'),
            parent:cap?.parentElement.className,children:[...cap?.parentElement.children||[]].map(n=>[n.tagName,n.className,getComputedStyle(n).marginBottom]),
            selected:getSelection().anchorNode?.parentElement?.closest('figure')?.className,barStyle:document.querySelector('.md-table-edit')?.getAttribute('style'),
            tools:native.map(e=>[String(e.className).slice(0,95),box(e),hit(e)]),style:!![...document.querySelectorAll('head style')].find(n=>n.textContent.includes('body:not(.typora-export) #write')&&n.textContent.includes('@media screen'))}
        }
'''

scope_probe = r'''        let drain,heldSettings,configWrites=[]
        const scopeUI=(box,hit)=>{
          const tab=[...document.querySelectorAll('body *')].find(n=>!n.children.length&&n.innerText?.trim()==='墨章 · 图片'&&n.getClientRects().length)
          const panel=document.querySelector('.inkchapter-scope-panel'), field=panel?.querySelector('.inkchapter-scope-input')
          return {tab:box(tab),tabHit:hit(tab),count:document.querySelectorAll('.inkchapter-scope-panel').length,field:box(field),hit:hit(field),
            value:field?.value,source:panel?.querySelector('.inkchapter-scope-origin')?.innerText,meta:panel?.querySelector('.inkchapter-scope-meta')?.innerText,
            hint:panel?.querySelector('.inkchapter-scope-hint')?.innerText,writes:configWrites,held:!!drain,closed:heldSettings?.closed}
        }
        const scopeStep=action=>{
          if(action==='release'){
            if(!heldSettings?.closed||!drain)throw Error('not pending or still active')
            drain();drain=null;return
          }
          const p=this.app.plugins.instances['ranzhi.inkchapter'],svc=p.numberingService, key=svc.getDocumentKey()
          const active=File.bundle.filePath
          if(![fixture,neighbor].includes(active)||!p.source.isCurrent(p.source.lease()))throw Error('wrong document')
          if(action==='hold'){
            const settings=heldSettings=p.settings,d=settings.destination,write=d.writeConfigJson
            if(where.resolve(d.configDir)!==where.join(where.dirname(fixture),'.typora'))throw Error('wrong config dir')
            d.writeConfigJson=async function(name,payload){
              const item={name,keys:Object.keys(payload.settings.headingNumberingScopes?.documentOverrides||{}),done:false}
              configWrites.push(item)
              if(configWrites.length===1)await new Promise(resolve=>drain=resolve)
              await write.call(this,name,payload);item.done=true
            }
            svc.applyPresetToScope('roman-mixed','document',key)
          }
          if(action==='letter')svc.applyPresetToScope('letter-mixed','document',key)
          if(action==='neighbor')this.app.workspace.activeEditor.openFile(neighbor)
          if(action==='back')this.app.workspace.activeEditor.openFile(fixture)
          if(action==='locate')document.querySelector('.inkchapter-scope-input')?.scrollIntoView({block:'center'})
          proof={key,active,preset:svc.getEffectiveSettings().preset,source:svc.getSettingsSource(),gen:p.source.generation,hash:sha(editor.getMarkdown())}
        }
'''

preset_probe = r'''        let proof={}
        const presetStep=action=>{
          const svc=this.app.plugins.instances['ranzhi.inkchapter'].numberingService, key=svc.getDocumentKey()
          const summary=document.querySelector('#write h2')
          if(summary.innerText.trim()!=='摘要')throw Error('not the test summary')
          if(action==='locate')summary.scrollIntoView({block:'center'})
          if(action==='skip'){
            if(getSelection().anchorNode?.parentElement?.closest('h2')!==summary)throw Error('wrong caret')
            svc.setCurrentHeadingOverride('unnumbered')
          }
          if(['appendix-hierarchical','roman-mixed','letter-mixed'].includes(action))svc.applyPresetToScope(action,'document',key)
          if(action==='english'){
            const segments=svc.getEffectiveSettings().levels[1].contextualFormatVariants.withLevelOne
            svc.updateActiveContextualFormat(1,segments.map(s=>s.appearance?{...s,appearance:{...s.appearance,prefix:'Appendix '}}:s))
          }
          if(action==='limit')svc.setDefaultMaxLevel(3)
          if(action==='restore')svc.setDefaultMaxLevel(6)
          proof={key,source:svc.getSettingsSource(),max:svc.getEffectiveMaxLevel(),preset:svc.getEffectiveSettings().preset,
            variant:svc.getEffectiveSettings().levels[1].contextualFormatVariants?.withLevelOne,override:svc.getSourceOverrideSnapshot()}
        }
'''

formula_probe = r'''        let proof={}
        const formulaStep=action=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter'], svc=p.captionService
          const blocks=[...document.querySelectorAll('#write .md-math-block')]
          const cfg=p.settings.get('captionFormula')
          if(action==='off'||action==='on'){
            p.settings.set('captionFormula',{...cfg,enabled:action==='on'})
            p.applyObjectCaptionRenderPolicy()
          }
          if(action==='locate')blocks[1].scrollIntoView({block:'center'})
          const cm=blocks[1].querySelector('.CodeMirror')?.CodeMirror
          if(action==='caret'){
            const line=cm.getValue().split('\n').findIndex(text=>text.includes('x_{1} &='))
            if(line<0)throw Error('missing aligned formula')
            cm.focus();cm.setCursor(line,cm.getLine(line).indexOf('=')+2)
          }
          proof={config:p.settings.get('captionFormula')?.enabled,enabled:svc.getObjectNumberingEnabledState()?.formula,
            eq:blocks.map(el=>({labels:[...el.querySelectorAll('[data-inkchapter-formula-number]')].map(n=>n.innerText),
              manual:el.querySelector('script')?.textContent?.includes('T-7'),math:!!el.querySelector('mjx-container,.MathJax'),
              raw:Array.from(el.innerText).slice(0,32).join(''),tags:el.querySelectorAll('mjx-mlabeledtr,mjx-labels,mjx-label').length})),
            text:cm?.getValue().slice(0,90),focused:cm?.hasFocus(),pos:cm?.getCursor()}
        }
'''

section_probe = r'''        let proof={},sectionEvents=[]
        for(const key of ['dragstart','drop','dragend','paste','cut','copy'])document.addEventListener(key,e=>sectionEvents.push([key,e.isTrusted]),true)
        const sectionStep=action=>{
          const cm=[...document.querySelectorAll('.CodeMirror')].find(el=>!el.closest('#write')&&el.offsetHeight&&el.CodeMirror)?.CodeMirror
          if(!cm){proof={missing:true};return}
          const txt=cm.getValue(), lines=txt.split('\n')
          const from={line:lines.indexOf('## 乙章'),ch:0},to={line:lines.indexOf('## 丙章'),ch:0},dest={line:lines.indexOf('## 甲章'),ch:0}
          if(action==='prepare'){
            if(normalize(txt)!==normalize(fs.readFileSync(fixture,'utf8'))||from.line<=dest.line||to.line<=from.line)throw Error('source mismatch')
            cm.focus();cm.setSelection(from,to);cm.scrollTo(0,0)
          }
          if(action==='original'){
            const last=lines.lastIndexOf('## 乙章')
            if(from.line>=dest.line||last<=dest.line||to.line<=last)throw Error('not a duplicated section')
            cm.focus();cm.setSelection({line:last,ch:0},to)
          }
          if(action==='destination'){cm.focus();cm.setCursor(dest)}
          const pos=loc=>{const r=cm.charCoords(loc,'window');return [r.left+1,(r.top+r.bottom)/2]}
          proof={events:sectionEvents,hash:sha(txt),sel:cm.getSelection().slice(0,150),focus:cm.hasFocus(),drag:cm.getOption('dragDrop'),
            from:pos({...from,ch:4}),to:pos(dest),prefix:txt.slice(0,170),history:cm.historySize()}
        }
'''

navigation_probe = r'''        const navEvents=[]
        for(const type of ['keydown','click','dragstart','drop'])window.addEventListener(type,event=>{
          const el=event.target.closest?.('a.md-toc-inner,.outline-item,.outline-item-wrapper')
          navEvents.push([type,event.key||'',el?.textContent.trim().slice(0,42),event.isTrusted])
        },true)
        const navState=(box,hit)=>{
          const all=selector=>[...document.querySelectorAll(selector)]
          const elInfo=el=>[el.textContent.trim().slice(0,64),box(el),hit(el),Object.fromEntries([...el.attributes].map(a=>[a.name,a.value.slice(0,110)]))]
          const root=document.getElementById('write'),links=all('#write .md-toc a'),rows=all('#outline-content .outline-item')
          return {links:links.map(elInfo),heads:all('#write > :is(h1,h2,h3,h4,h5,h6)').map(elInfo),outline:rows.map(elInfo),
            toc:links[1]?.parentElement?.outerHTML.slice(0,450),tocOwner:links.map(a=>[a.isContentEditable,a.parentElement.className,Object.keys(window.jQuery?.(a).data()||{})]),
            labels:all('#outline-content .outline-label').map(el=>[el.dataset.ref,el.dataset.inkchapterNumber]),side:rows[1]?.parentElement.outerHTML.slice(0,550),
            active:[document.activeElement.id,document.activeElement.className,links.indexOf(document.activeElement)],
            current:getSelection()?.anchorNode?.parentElement?.closest('[cid]')?.getAttribute('cid'),
            tabs:links.map(a=>a.tabIndex),events:navEvents.slice(-8),scroll:root.parentElement.scrollTop,
            objects:{images:all('#write .inkchapter-caption-figure').map(el=>[el.innerText,!!el.previousElementSibling?.querySelector('img')]),
              tables:all('#write .inkchapter-caption-table').map(el=>{
                const table=el.closest('figure')?.querySelector('table')||el.nextElementSibling?.querySelector('table')
                return [el.innerText,!!table&&el.getBoundingClientRect().bottom<=table.getBoundingClientRect().top+1]
              }),
              code:all('#write pre.md-fences').map(el=>[el.dataset.inkchapterCaptionLabel,el.querySelectorAll('.inkchapter-content-toolbar--langbar').length]),
              math:all('#write .md-math-block').map(el=>[...el.querySelectorAll('[data-inkchapter-formula-number]')].map(n=>n.innerText)),
              plans:this.app.plugins.instances['ranzhi.inkchapter']?.captionService?.getFormulaNumberingFacts()},
            captions:all('#write [class*=inkchapter-caption],#write [data-inkchapter-caption-label]').map(el=>[el.tagName,el.className,el.dataset.inkchapterCaptionLabel,el.innerText.slice(0,35)])}
        }
'''

boundary_probe = r'''        let proof={}, strokes=[]
        addEventListener('keydown',e=>{
          if(e.isTrusted&&e.key==='Delete')setTimeout(()=>strokes.push([e.key,e.defaultPrevented]),0)
        },true)
        const boundaryStep=action=>{
          const root=document.getElementById('write'),sel=getSelection(),svc=this.app.plugins.instances['ranzhi.inkchapter'].numberingService
          const target=action==='range'?'RANGE-ABCXYZ':action==='eof'?'末段 END-CODE':'EDGE-'+action
          const text=[...root.querySelectorAll(':scope > p')].find(el=>el.innerText.trim()===target)
          let drag
          if(text){
            text.scrollIntoView({block:'center'});root.focus()
            const walk=document.createTreeWalker(text,NodeFilter.SHOW_TEXT)
            let node
            while((node=walk.nextNode())&&!node.data.includes(target)){}
            sel.collapse(node,node.length)
            if(action==='range')drag=[6,9].map(offset=>{
              const range=new Range();range.setStart(node,offset);range.collapse(true)
              const r=range.getBoundingClientRect();return [r.x,r.y+r.height/2]
            })
          }
          if(action==='indent'&&!svc.forceIndentCurrentParagraph())throw Error('not a paragraph')
          const el=sel.anchorNode?.nodeType===3?sel.anchorNode.parentElement:sel.anchorNode
          const para=el?.closest?.('p'), next=para?.nextElementSibling
          proof={drag,strokes,guard:svc.resolveDeleteStructuralBoundary(),text:para?.innerText?.slice(0,40),
            mode:para?.dataset.inkchapterIndentMode,next:next&&[next.tagName,next.className],selection:sel.toString().slice(0,30),
            focus:document.activeElement===root,expected:sha(editor.getMarkdown().replace('RANGE-ABCXYZ','RANGE-XYZ'))}
        }
'''

race_probe = r'''        let proof={}, resumePicker, resumeQuery
        const raceStep=action=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter'], session=p.documentUtilities.host.contentBlockToolbar?.imageSession
          if(action==='hold'){
            const live=p.source.lease(), service=p.imageAssetService, list=service.list, pick=session.pick
            const write=p.source.commit
            proof={generation:live.generation,writes:0,query:false,picker:false}
            p.source.commit=function(...args){proof.writes++;return write.apply(this,args)}
            this.restoreIO=()=>{p.source.commit=write;session.pick=pick;service.list=list}
            service.list=async function(...args){
              service.list=list
              const rows=await list.apply(this,args)
              proof.query=true
              await new Promise(resolve=>{resumeQuery=resolve})
              return rows
            }
            p.buildImageLibraryCenter().then(result=>{proof.views=result.length},e=>{proof.error=String(e)})
            session.pick=async library=>{
              session.pick=pick
              const file=await pick(library)
              if(!library||file!=='library/chart.png'){proof.error='unexpected selection';return null}
              proof.picker=true
              await new Promise(resolve=>{resumePicker=resolve})
              return file
            }
          }else if(action==='release'){
            proof.returned=p.source.lease().generation
            resumeQuery();resumePicker();proof.released=true
          }else if(action==='retry'){
            this.restoreIO()
            p.buildImageLibraryCenter().then(result=>{proof.fresh=result.map(x=>x.id)},e=>{proof.error=String(e)})
          }
        }
'''

gallery_probe = r'''        const localRoot=where.dirname(fixture), gallery=where.join(localRoot,'library')
        const originalConfirm=window.confirm
        let galleryStage=''
        window.confirm=function(message){
          const owner=File.bundle.filePath
          if(galleryStage&&[fixture,neighbor].includes(owner)){
            fs.writeFileSync(where.join(localRoot,'prompt.json'),JSON.stringify({stage:galleryStage,owner,stamp:Date.now(),message,
              bound:message.startsWith('将复制 1 张图片')&&message.includes('至 '+gallery+'，更新 2 处引用。保留原文件。继续？')}))
          }
          return originalConfirm.apply(this,arguments)
        }
        const galleryStep=async action=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter'], active=File.bundle.filePath
          const live=p.source.lease(), host=p.imageSettingsTab.host
          if(![fixture,neighbor].includes(active)||!p.source.isCurrent(live))throw Error('wrong document')
          if(action==='neighbor'||action==='back'){
            this.app.workspace.activeEditor.openFile(action==='neighbor'?neighbor:fixture);return
          }
          if(action==='global')host.write({...host.read(),placement:'global',globalLibrary:{mode:'archive',root:gallery}})
          if(action==='missing'||action==='all'){
            const select=document.querySelector('.inkchapter-document-images select[aria-label=来源]')
            select.value=action==='all'?'':'异常';select.dispatchEvent(new Event('change'))
          }
          galleryStage=action
          const settings=p.imageSettingsForEditor()
          const views=await host.getLibraryCenter(),assets=await p.imageAssetService.list()
          proof={active,placement:settings.placement,global:settings.globalLibrary,views:views.map(({id,summary,rows})=>({id,summary,
            rows:rows.map(({primary,secondary,status})=>id==='document'?{primary,secondary,status}:{status})})),
            assets:assets.map(a=>({sha:a.sha256,locations:a.locations.map(l=>[l.type,l.locator,l.availability])})),
            sourceHash:sha(normalize(live.markdown)),current:p.source.isCurrent(live)}
        }
        const galleryUI=(box,hit)=>({
          rows:[...document.querySelectorAll('.ic-image-rows button')].map(b=>({name:b.textContent,title:b.title,box:box(b),hit:hit(b),
            info:b.parentNode.querySelector('small').textContent,checked:b.parentNode.querySelector('input').checked})),
          images:[...document.querySelectorAll('#write .md-image img')].map(img=>({width:img.naturalWidth,
            highlight:img.getAnimations().some(a=>a.effect?.getKeyframes().some(k=>k.outline||k.outlineColor))}))})
'''

handoff_probe = r'''        const child=reqnode('child_process'), nativeExec=child.execFile, route=reqnode('path'), base=route.dirname(fixture)
        const projectDoc=route.join(base,'saved','Content-Fold.md')
        let activePicker=fixture
        const confirmNative=window.confirm, nativeFetch=window.fetch
        let proof={pickers:[],network:[],blocked:false}, queue=[], purpose=''
        const allowed=folder=>folder.startsWith(base+route.sep)&&fs.realpathSync(folder)===folder&&fs.statSync(folder).isDirectory()
        const mark=data=>fs.writeFileSync(route.join(base,'chooser.json'),JSON.stringify({...data,owner:File.bundle.filePath,stamp:Date.now(),purpose}))
        child.execFile=function(exe,args,options,done){
          if(exe!=='powershell.exe'||!options?.env?.INKCHAPTER_FOLDER_DESC||!args[args.length-1].includes('System.Windows.Forms.FolderBrowserDialog'))return nativeExec.apply(this,arguments)
          const folder=queue.shift(), label=options.env.INKCHAPTER_FOLDER_DESC
          if(!folder||File.bundle.filePath!==activePicker||!allowed(folder))throw Error('unexpected chooser')
          const record={label,folder}
          proof.pickers.push(record)
          const proc=nativeExec.call(this,exe,args,{...options,env:{...options.env,INKCHAPTER_FOLDER_INITIAL:folder}},(err,out,stderr)=>{
            const result=String(out||'').trim()
            record.match=!err&&result===folder&&allowed(folder)&&File.bundle.filePath===activePicker
            record.cancelled=!err&&!result
            if(!record.match&&!record.cancelled)proof.error='unexpected picker result'
            done(err,record.match?out:'',stderr)
          })
          mark({pid:proc.pid,folder,label});return proc
        }
        window.confirm=function(message){
          mark({message});return confirmNative.apply(this,arguments)
        }
        window.fetch=async function(url,init){
          if(String(url)==='https://www.w3.org/Icons/valid-html401.png'){
            proof.network.push(proof.blocked?'blocked':'online')
            if(proof.blocked)throw TypeError('isolated offline')
          }
          return nativeFetch.apply(this,arguments)
        }
        this.restoreIO=()=>{child.execFile=nativeExec;window.confirm=confirmNative;window.fetch=nativeFetch}
        const handoffStep=action=>{
          activePicker=File.bundle.filePath
          if(![fixture,projectDoc].includes(activePicker)||queue.length)throw Error('unexpected handoff state')
          purpose=action
          if(!proof.events){
            const tasks=this.app.plugins.instances['ranzhi.inkchapter'].tasks, begin=tasks.begin
            proof.events=[]
            tasks.begin=function(...args){
              const feedback=begin.apply(this,args)
              for(const kind of ['success','error','info','cancel']){
                const emit=feedback[kind]
                feedback[kind]=function(...message){proof.events.push([kind,String(message[0]).slice(0,300)]);return emit.apply(this,message)}
              }
              return feedback
            }
            const restore=this.restoreIO
            this.restoreIO=()=>{tasks.begin=begin;restore()}
          }
          const project=route.join(base,'saved')
          if(['opened','background','apply','again'].includes(action))queue=[project,route.join(project,'old'),route.join(project,'new')]
          if(action==='enter'||action==='leave'){
            this.app.workspace.activeEditor.openFile(action==='enter'?projectDoc:fixture);return
          }
          if(['rollback','protect','cleanup'].includes(action)){
            const op=action==='rollback'?'rollback':'cleanup'
            this.app.commands.run('ranzhi.inkchapter:inkchapter.image.'+op+'-project-gallery')
          }
          const output=route.join(base,'out'), pack=route.join(output,'Content-Fold-Package')
          if(action==='package'||action==='offline')queue=[output]
          if(action==='cancel'||action==='receive')queue=[pack,output]
          if(action==='offline')proof.blocked=true
          if(action==='online'){
            proof.blocked=false
            window.fetch('https://www.w3.org/Icons/valid-html401.png',{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'})
              .then(r=>r.arrayBuffer()).then(bytes=>{proof.recovered=crypto.createHash('sha256').update(new Uint8Array(bytes)).digest('hex')})
              .catch(()=>{proof.error='recovery failed'})
          }
        }
'''

insertion_probe = r'''        let proof={inputs:[]}
        // Retain only event order, selection counts and call sites; never clipboard content.
        const selection=document.getSelection(),tracked=[]
        const recordSelection=(action,stack='')=>{
          if(proof.inputs.length&&File.bundle.filePath===fixture){
            proof.selection??=[]
            if(proof.selection.length<80)proof.selection.push({action,ranges:selection.rangeCount,time:performance.now(),stack})
          }
        }
        for(const name of ['removeAllRanges','empty','collapse','getRangeAt','addRange']){
          const old=selection[name]
          if(!old)continue
          const fn=function(...args){
            if(name!=='getRangeAt'||!this.rangeCount)recordSelection(name,String(new Error().stack).slice(0,600))
            return old.apply(this,args)
          }
          selection[name]=fn;tracked.push(()=>{if(selection[name]===fn)delete selection[name]})
        }
        const event=()=>recordSelection('selectionchange')
        document.addEventListener('selectionchange',event)
        this.restoreIO=()=>{document.removeEventListener('selectionchange',event);tracked.forEach(f=>f())}
        const paragraph=()=>[...document.querySelectorAll('#write>p')].find(p=>p.textContent.replace(/\u200b/g,'')==='末段 END-CODE')
        for(const event of ['paste','drop'])window.addEventListener(event,e=>{
          const files=[...(e.dataTransfer||e.clipboardData)?.files||[]]
          proof.inputs.push([event,e.isTrusted,files.map(f=>[f.name,f.type,f.size])])
        },true)
        const insertStep=kind=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter']
          if(!p){
            if(kind==='locate')paragraph()?.scrollIntoView({block:'center'})
            proof.mode='native';return
          }
          const host=p.imageSettingsTab.host
          if(File.bundle.filePath!==fixture||!p.source.isCurrent(p.source.lease()))throw Error('wrong document')
          if(['local-relative','remote-url','inline','inline-only'].includes(kind)){
            host.write({...host.read(),referenceMode:kind,autoUpload:false,autoLocalizeOnInsert:kind==='local-relative'})
          }
          const settings=p.imageSettingsForEditor()
          proof.mode=settings.referenceMode;proof.auto=[settings.autoUpload,settings.autoLocalizeOnInsert]
          if(kind==='locate'||kind===settings.referenceMode)paragraph()?.scrollIntoView({block:'center'})
        }
        const insertUI=box=>{
          const s=document.getSelection(), p=paragraph(), md=editor.getMarkdown(), root=document.querySelector('#write')
          const range=document.createRange()
          if(p)range.selectNodeContents(p)
          return {textBox:p?(()=>{const r=range.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})():null,box:box(p),focus:!!p&&p.contains(s?.anchorNode),collapsed:s?.isCollapsed,selected:s?.toString().slice(0,32),
            offset:s?.anchorOffset,tail:md.split('末段 END-CODE').pop().slice(0,155),images:[...root.querySelectorAll('.md-image img')].map(i=>i.naturalWidth),
            inline:md.split('data:image/').length-1,sourceHash:sha(normalize(md))}
        }
'''

profiles_probe = r'''        let proof={}
        const profileItems=()=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter'], tab=p.imageSettingsTab, host=tab.host
          const pane=document.querySelector('.inkchapter-settings-image')
          const select=[...(pane?.querySelectorAll('select')||[])].find(s=>s.options[0]?.textContent==='新建远程配置…')
          const button=name=>[...(pane?.querySelectorAll('button')||[])].find(b=>b.textContent===name)
          return {p,tab,host,pane,select,add:button('新增配置'),save:button('保存远程配置'),clear:button('清除远程配置')}
        }
        const profileStep=kind=>{
          const {p,tab,host,pane,select,add,save,clear}=profileItems()
          const entry=[...document.querySelectorAll('body *')].find(n=>!n.children.length&&n.innerText?.trim()==='墨章 · 图片'&&n.getClientRects().length)
          if(File.bundle.filePath!==fixture||!p.source.isCurrent(p.source.lease()))throw Error('wrong profile scope')
          const cfg=host.read()
          if(cfg.uploadService!=='none'||cfg.autoUpload)throw Error('active upload policy')
          const fields=tab.remoteInputs
          const targets={add,save,clear,select,owner:fields.owner,repository:fields.repository,entry}
          const control=targets[kind]
          if(control)control.scrollIntoView({block:'center'})
          const rect=control?.getBoundingClientRect()
          proof={visible:!!select?.getClientRects().length,selection:select?.value,def:cfg.defaultRemoteProfileId,
            profiles:cfg.remoteProfiles.map(item=>[item.remoteProfileId,item.owner,item.repository,item.credentialReferenceId]),
            owner:fields.owner?.value,repo:fields.repository?.value,blank:!tab.tokenInput?.value,
            hit:!!rect&&control.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)),
            rect:rect&&[rect.x,rect.y,rect.width,rect.height]}
        }
'''

png_guard_probe = r'''        let proof={},releaseSnapshot,scenario='',guardInstalled=false
        const guardStep=action=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter'], api=editor.export, path=reqnode('path')
          if(File.bundle.filePath!==fixture||!p.source.isCurrent(p.source.lease()))throw Error('wrong document')
          if(!guardInstalled){
            guardInstalled=true
            const proto=reqnode('child_process').ChildProcess.prototype, spawn=proto.spawn, begin=p.tasks.begin
            const original={}
            const wrap=(name,fn)=>{
              original[name]=api[name];api[name]=fn
              if(api[name]!==fn)throw Error('readonly: '+name)
            }
            proof={hostDialog:typeof api.showExportDialog,consent:[],targets:[],success:[],events:[],tiles:[],done:[],dialogs:[],versions:[]}
            const io=fs.promises,write=io.writeFile,open=io.open
            const failPath=file=>scenario==='partial'&&file===path.join(path.dirname(fixture),'out','partial.png')
            const fail=()=>{proof.shortWrite=true;throw Object.assign(new Error('controlled short write'),{code:'ENOSPC'})}
            io.writeFile=async function(file,bytes,options){
              if(!failPath(file))return write.apply(this,arguments)
              await write.call(this,file,bytes.subarray(0,32),options);fail()
            }
            io.open=async function(file,flags,...rest){
              const handle=await open.call(this,file,flags,...rest)
              if(failPath(file)&&flags==='wx'){
                const save=handle.writeFile
                handle.writeFile=async function(bytes){await save.call(this,bytes.subarray(0,32));fail()}
              }
              return handle
            }
            const confirmNative=window.confirm
            window.confirm=function(message){
              if(['denied','external'].includes(scenario)&&String(message).startsWith('本次导出需要读取图库外图片')){
                fs.writeFileSync(path.join(path.dirname(fixture),scenario+'-consent.json'),JSON.stringify({message,scenario,fixture}),{flag:'wx'})
                const granted=confirmNative.call(window,message)
                proof.consent.push([scenario,granted]);return granted
              }
              return confirmNative.call(window,message)
            }
            p.tasks.begin=function(title,...rest){
              const task=begin.call(this,title,...rest)
              if(title==='正在渲染长图')for(const method of ['cancel','error','progress','close']){
                const impl=task[method]
                task[method]=function(...args){proof.events.push([scenario,method,args[0]]);return impl.apply(this,args)}
              }
              return task
            }

            wrap('recordLastExport',function(opts,file,...rest){proof.targets.push([scenario,file]);return original.recordLastExport.call(this,opts,file,...rest)})
            wrap('onExportSuccess',function(kind,file,...rest){proof.success.push([scenario,file]);return original.onExportSuccess.call(this,kind,file,...rest)})
            wrap('exportToImage',async function(...args){
              const name=scenario
              try{return await original.exportToImage.apply(this,args)}finally{proof.done.push(name)}
            })
            wrap('exportToHTML',async function(...args){
              const result=await original.exportToHTML.apply(this,args)
              if(scenario==='external')proof.embedded=[...new DOMParser().parseFromString(result,'text/html').images].map(img=>
                img.src.startsWith('data:image/png;base64,')?sha(reqnode('buffer').Buffer.from(img.src.split(',')[1],'base64')):null)
              if(['switchback','revision'].includes(scenario))await new Promise(resolve=>{proof.held=scenario;releaseSnapshot=resolve})
              return result
            })
            proto.spawn=function(options){
              if(scenario==='external'&&options.args.includes('--remote-debugging-pipe')){
                proof.blockedDns='--host-resolver-rules=MAP * ~NOTFOUND';options.args.splice(-1,0,proof.blockedDns)
              }
              const result=spawn.call(this,options)
              if(options.args.some(x=>x.includes('INKCHAPTER_PNG_NAME'))){
                const name=scenario
                proof.dialogs.push([name,this.pid])
                if(name==='collision')this.once('exit',()=>fs.writeFileSync(path.join(path.dirname(fixture),'out','collision.png'),'preserve',{flag:'wx'}))
              }
              if(options.args.includes('--remote-debugging-pipe')&&options.args.some(x=>x.includes('inkchapter-render-'))){
                const pipe=this.stdio[4], emit=pipe.emit, Buffer=reqnode('buffer').Buffer
                let buffer='',index=0
                pipe.emit=function(event,...args){
                  if(event!=='data')return emit.call(this,event,...args)
                  const messages=(buffer+args[0]).split('\0');buffer=messages.pop()
                  for(let raw of messages){
                    const msg=JSON.parse(raw),content=msg.result?.data
                    if(typeof content==='string'&&content.startsWith('iVBOR')){
                      const bytes=Buffer.from(content,'base64'), name=scenario+'-'+(++index)+'.png'
                      proof.tiles.push([name,sha(bytes)])
                      if(scenario==='corrupt'&&index===1){
                        msg.result.data=bytes.subarray(0,-12).toString('base64');proof.truncated=name;raw=JSON.stringify(msg)
                      }else if(scenario==='complete')fs.writeFileSync(path.join(path.dirname(fixture),'out',name),bytes,{flag:'wx'})
                    }
                    emit.call(this,'data',raw+'\0')
                  }
                  return true
                }
              }
              return result
            }
            this.restoreIO=()=>{Object.assign(api,original);proto.spawn=spawn;p.tasks.begin=begin;window.confirm=confirmNative;io.writeFile=write;io.open=open}
          }
          if(action==='release'){
            if(!releaseSnapshot)throw Error('nothing pending')
            releaseSnapshot();releaseSnapshot=null;proof.held=null
          }else if(action==='finish')this.restoreIO()
          else if(action!=='read')scenario=action
          const {generation,revision,markdown}=p.source.lease()
          proof.versions.push([action,generation,revision,sha(markdown)])
        }
'''

publication_probe = r'''        let proof={},busyPublication=false,typographyKey,restorePublication
        const records=[],renders=[]
        const publishStep=async action=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter'], api=editor.export
          if(File.bundle.filePath!==fixture||!p.source.isCurrent(p.source.lease()))throw Error('wrong document')
          if(!typographyKey){
            const key='inkchapter.layout.typography:'+p.source.binding().editorPath
            if(localStorage.getItem(key)!==null||key!=='inkchapter.layout.typography:'+documentKey)throw Error('existing scope or alias: '+key)
            typographyKey=key
            const original=api.exportToHTML
            api.exportToHTML=async function(opts,...rest){
              const html=await original.call(this,opts,...rest)
              const clone=new DOMParser().parseFromString(html,'text/html'), css=clone.querySelector('style[data-document-typography]')?.textContent||''
              renders.push({print:!!opts?.forPrint,image:!!opts?.forImage,style:!!css,size:css.match(/font-size:([\d.]+)pt/)?.[1],
                tail:html.includes('END-CODE'),images:clone.images.length,hash:sha(html)})
              return html
            }
            this.restoreIO=restorePublication=()=>{
              api.exportToHTML=original
              localStorage.removeItem(key);dispatchEvent(new StorageEvent('storage',{key}))
            }
          }
          if(action==='template'){
            const route=reqnode('path'), allowed=route.join(route.dirname(fixture),'reference.docx')
            const bridge=editor.localSettingBridge, load=bridge.loadExportOption, record=api.recordLastExport
            const picker=document.createElement('input')
            picker.type='file';picker.accept='.docx';picker.style.cssText='position:fixed;top:100px;left:200px;width:320px;z-index:2147483647;background:white;color:black'
            document.body.appendChild(picker)
            const rect=picker.getBoundingClientRect()
            proof={box:[rect.x,rect.y,rect.width,rect.height],renders,commands:[]}
            picker.onchange=()=>{
              if(!picker.files.length||proof.selected)return
              const file=picker.files[0], chosen=file.path||reqnode('electron').webUtils?.getPathForFile(file)
              if(chosen!==allowed){proof.error='unexpected reference';return}
              picker.remove();proof.selected=sha(fs.readFileSync(chosen))
              bridge.loadExportOption=function(input){
                const options=load.call(this,input)
                if(input.type!=='docx'||File.bundle.filePath!==fixture)return options
                bridge.loadExportOption=load
                proof.commands.push({type:input.type,option:options?.type,template:typeof options?.['reference-doc']})
                return {...options,'reference-doc':chosen}
              }
              api.recordLastExport=function(options,file,...rest){
                if(options?.type==='docx'){
                  proof.accepted=options['reference-doc']===chosen;proof.destination=route.basename(file)
                  api.recordLastExport=record
                }
                return record.call(this,options,file,...rest)
              }
              const cleanup=this.restoreIO
              this.restoreIO=()=>{bridge.loadExportOption=load;api.recordLastExport=record;cleanup()}
            }
            return
          }
          if(action==='print-only'){
            proof={renders,printCommand:typeof ClientCommand.print}
            if(typeof ClientCommand.print!=='function')throw Error('missing host print command')
            setTimeout(()=>{
              if(File.bundle.filePath===fixture&&p.source.isCurrent(p.source.lease())){
                proof.invoked=true;ClientCommand.print()
              }
            },1000)
            return
          }
          if(action==='finish')restorePublication()
          else if(action!=='read'){
            const [editorMode,exportMode,size]=action.split(':')
            this.app.commands.run('ranzhi.inkchapter:inkchapter.document.typography')
            const form=document.querySelector('.inkchapter-layout-dialog[open] form')
            if(form?.elements.scope.value!=='doc')throw Error('document scope not available')
            for(const [field,value] of Object.entries({editorMode,exportMode,size})){
              const el=form.elements.namedItem(field);el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}))
              if(el.value!==value)throw Error(field)
            }
            form.querySelector('button[type=submit]').click()
            if(form.closest('dialog').open)throw Error(form.querySelector('output').textContent)
            const css=[...document.head.querySelectorAll('style')].map(s=>s.textContent).filter(s=>s.includes('font-size:'+size+'pt;')&&s.includes('Times New Roman')).join('')
            await api.exportToHTML({forPrint:true})
            records.push({editorMode,exportMode,size,stored:JSON.parse(localStorage.getItem(typographyKey)),
              screen:css.includes('body:not(.typora-export) #write'),print:css.includes('@media print{body #write'),
              computed:getComputedStyle(document.querySelector('#write')).fontSize,result:renders.at(-1)})
          }
          proof={records,renders,clean:localStorage.getItem(typographyKey)===null}
        }
'''

copy_probe = r'''        let proof={}
        const copyStep=action=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter'], root=document.querySelector('#write')
          if(File.bundle.filePath!==fixture||!p.source.isCurrent(p.source.lease()))throw Error('wrong document')
          if(action==='select'){
            root.focus()
            const range=document.createRange(), selection=document.getSelection()
            range.selectNodeContents(root);selection.removeAllRanges();selection.addRange(range)
          }
          if(action==='clear'){
            const selection=document.getSelection()
            selection.collapse(root.lastElementChild,0)
          }
          if(action==='numbered')this.app.commands.run('ranzhi.inkchapter:inkchapter.numbering.copy-numbered-markdown')
          const headings=[...root.querySelectorAll('.inkchapter-numbered-heading')].map(x=>[x.dataset.inkchapterHeadingNumber,x.textContent.trim()])
          const formula=[...root.querySelectorAll('[data-inkchapter-formula-number]')].map(n=>n.textContent.trim())
          proof={headings,formula,collapsed:document.getSelection().isCollapsed,sourceMode:document.body.classList.contains('typora-sourceview-on')}
        }
'''

protection_probe = r'''
        let proof=null, protection, trace=[], staged
        const measureProtection=action=>{
          const result=metrics(action), p=monitor.p, s=p.source.protection||protection
          result.isolated=reqnode('os').homedir()===TEST_HOME
          result.stamp=Date.now()
          if(!s)return result
          if(!protection){
            protection=s
            if(!result.isolated||s.store.root!==reqnode('path').join(TEST_HOME,'.typora','inkchapter','userdata','recovery-v1'))throw Error('root')
            const observe=(obj,fn,tag,detail)=>{
              const original=obj[fn]
              obj[fn]=function(...args){
                const begin=Date.now(),value=original.apply(this,args)
                trace.push([tag,begin,Date.now(),detail(value)]);if(trace.length>120)trace.shift()
                return value
              }
            }
            observe(s.guard,'sample','read',v=>v.version.sha)
            observe(s.store,'capture','commit',v=>v.record.parts.disk?.sha)
            observe(s,'check','check',()=>[s.times.signal,s.status])
            observe(s,'beforeSave','save',()=>s.times.save)
          }
          if(action.startsWith('protect-')){
            const which=action.slice(8)
            if(which==='read')s.check()
            if(which==='copies'){
              const view=p.source.recoveryView,oldPick=view.pick,oldConfirm=view.confirm
              view.pick=async()=>reqnode('path').join(reqnode('path').dirname(fixture),'out')
              view.confirm=message=>message.startsWith('在所选目录创建独立 Markdown 副本')
              try{[...document.querySelectorAll('.ic-recovery button')].find(el=>el.textContent==='另存两个版本').click()}
              finally{setTimeout(()=>{view.pick=oldPick;view.confirm=oldConfirm},100)}
            }
            if(which==='compare')p.source.recoveryView.open()
            if(which==='dismiss')document.querySelector('.ic-recovery .ic-recovery-header button:last-child')?.click()
            if(which==='refuse'){
              const token=p.source.lease()
              try{p.source.commit(token.markdown+'WRONG','acceptance',token);result.refusal='written'}catch(e){result.refusal=e.message}
            }
            if(['disk','keep','stage','restore'].includes(which)){
              const v=s.preview()
              const selected=which==='restore'?s.store.list().entries.find(e=>!e.resolved&&e.record.parts.disk?.sha===JSON.parse(fs.readFileSync(reqnode('path').join(reqnode('path').dirname(fixture),'race.json'),'utf8')).slice(-1)[0].external):undefined
              const next=which==='disk'?v.disk.bytes.toString('utf8'):which==='restore'?s.store.read(selected,'disk').toString('utf8'):v.lease.markdown
              const plan=s.prepare(v,next,selected)
              if(which==='stage')staged=plan
              else result.outcome=s.apply(plan)
            }
            if(which==='stale'){
              try{result.outcome=s.apply(staged)}catch(e){result.rejected=e.message}
              staged=null
            }
            if(which==='audit'||which==='compare'){
              const report=s.store.list()
              result.records=report.entries.map(e=>{
                const parts={}
                for(const k of Object.keys(e.record.parts)){
                  try{const data=s.store.read(e,k);parts[k]=sha(data)}catch{parts[k]='DAMAGED'}
                }
                return {id:e.record.id,parts,resolved:e.resolved}
              })
              result.broken=[report.damaged,report.interrupted]
            }
          }
          result.protection={status:s.status,warning:s.warning,resources:s.resources,trace:trace.splice(0),
            active:s.active?.record.id,card:!!document.querySelector('.ic-protection'),columns:document.querySelectorAll('.ic-recovery pre').length}
          return result
        }
'''

ux_probe = r'''
        let uiLast,uiJobs=[],uiComposed=false,uiFailure=''
        const uiSample=()=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter']
          const owner=p||uiLast, guard=owner?.source.protection
          if(p)uiLast=p
          const count=q=>document.querySelectorAll(q).length
          const listeners=this.app.workspace?._listeners
          return {heap:performance.memory?.usedJSHeapSize,nodes:count('*'),owned:count('[class*="inkchapter-"], [class^="ic-"], [data-inkchapter-ui-root]'),
            registered:owner?._disposables?.length,workspace:['file:will-open','file:open','active-leaf:change','file:will-save'].map(k=>listeners?.[k]?.length??null),
            leftovers:!p?[...document.querySelectorAll('[class*="inkchapter-"], [class^="ic-"], [data-inkchapter-ui-root]')].map(n=>[n.tagName,n.id,n.className]).slice(0,18):[],
            focus:document.activeElement?.className,active:document.activeElement?.textContent?.trim().slice(0,8),
            editorLeft:document.querySelector('content')?.getBoundingClientRect().left,
            sidebarRight:document.querySelector('#typora-sidebar')?.getBoundingClientRect().right,
            icHints:count('.inkchapter-hint'),issues:count('.ic-issue'),menu:count('.inkchapter-caption-menu'),
            selected:document.querySelector('.inkchapter-doc-expand__tab[aria-selected=true]')?.dataset.tab,
            imageEnd:(()=>{const end=document.querySelector('.inkchapter-document-images output'),panel=end?.closest('.inkchapter-doc-expand__panel');if(!end||!panel)return null
              const box=end.getBoundingClientRect();return [Math.ceil(box.bottom-panel.getBoundingClientRect().bottom),Math.ceil(box.bottom-innerHeight)]})(),
            imageRefs:count('.inkchapter-document-images'),dialogs:count('.inkchapter-dialog-overlay,.inkchapter-caption-dialog-overlay'),
            failure:uiFailure,composed:uiComposed,problem:document.querySelector('.inkchapter-input-error')?.textContent,
            taskArea:document.querySelector('.inkchapter-tasks')?.hidden,openDetails:count('.ic-issue details[open]'),
            ownOverflow:[...document.querySelectorAll('.inkchapter-hint,.inkchapter-dialog,.inkchapter-caption-dialog,.inkchapter-task:not([hidden]),.inkchapter-document-images,.inkchapter-caption-menu')].map(n=>[n.className,n.scrollWidth-n.clientWidth,Math.round(n.getBoundingClientRect().right-innerWidth)]),
            activeTasks:owner?.tasks?.pending?.size,rows:count('.inkchapter-tasks .inkchapter-task'),
            tooltip:count('[role=tooltip]'),timers:guard?.resources.timers,observer:!!owner?.source.interaction?.observer,
            attached:!!p,disposed:owner?.source.disposed,menus:count('[role=menu]'),recovery:count('.ic-recovery'),
            overflow:[...document.querySelectorAll('.inkchapter-task,.ic-recovery,.inkchapter-doc-expand__panel:not([hidden])')].map(n=>[n.scrollWidth-n.clientWidth,n.getBoundingClientRect().right-innerWidth])}
        }
        let fixturePlan,fixtureVerdict
        const uxEvents=[]
        const uxEvent=name=>{uxEvents.push([Date.now(),name]);if(uxEvents.length>50)uxEvents.shift()}
        for(const event of ['file:open','file:will-open','active-leaf:change','file:will-save'])this.app.workspace.on(event,()=>uxEvent(event))
        for(const event of ['blur','focus','pagehide','beforeunload'])window.addEventListener(event,()=>uxEvent(event))
        const uxAction=action=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter'],s=p?.source.protection
          if(!s||File.bundle.filePath!==fixture||reqnode('os').homedir()!==TEST_HOME)return
          const q=x=>document.querySelector(x)
          const view=()=>{
            const queue=[this.app.workspace],seen=new Set()
            while(queue.length){
              const v=queue.pop();if(!v||seen.has(v))continue
              seen.add(v)
              if(Array.isArray(v.tabs)&&v.tabs.includes(p.imageSettingsTab))return v
              if(Array.isArray(v._children))queue.push(...v._children)
            }
            throw Error('settings view unavailable')
          }
          if(action==='ux-tip')q('.inkchapter-doc-status').focus({preventScroll:true})
          if(action==='ux-off')q('.inkchapter-doc-status').blur()
          if(action==='ux-menu')q('#write pre.md-fences').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:innerWidth-12,clientY:innerHeight-18}))
          if(action==='ux-menu-close')q('.inkchapter-caption-menu [role=menuitem]')?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
          if(action==='ux-images')q('.inkchapter-doc-expand__tab[data-tab=images]').click()
          if(action==='ux-image-end'){const panel=q('.inkchapter-doc-expand__panel');panel.scrollTop=panel.scrollHeight}
          if(action==='ux-heading'){
            const v=view();v.modal.open();v.openTab(v.tabs.find(t=>t.name==='标题编号'))
          }
          if(action==='ux-name')void view().activeTab.askName('新格式名称','')
          if(action==='ux-invalid'){
            const input=q('.inkchapter-caption-dialog__input');input.value=''
            input.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Enter',isComposing:true}))
            uiComposed=!!input.isConnected&&!q('.inkchapter-input-error').textContent
            input.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Enter'}))
          }
          if(action==='ux-ordinary')view().activeTab.showHidePresetConfirm('decimal-hierarchical','层级编号')
          if(action==='ux-danger')view().activeTab.showResetLibraryConfirm()
          if(action==='ux-dialog-esc')document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))
          if(action==='ux-image-setup'){const v=view();v.openTab(v.tabs.find(t=>t.name==='墨章 · 图片'))}
          if(action==='ux-end-settings')view().modal.close()
          if(action==='ux-inject'){
            const item={domain:'AUTH',stage:'upload',title:'图床认证未通过',explanation:'无法读取已保存的凭据。',action:'请检查安全存储和图床设置。',persistent:true,code:'CREDENTIAL_READ_FAILED'}
            p.tasks.issue(item);p.tasks.issue(item)
          }
          if(action==='ux-details')q('.ic-issue summary').click()
          if(action==='ux-clear')document.querySelectorAll('.inkchapter-tasks .inkchapter-task > button').forEach(b=>b.click())
          if(action==='ux-expand')q('.inkchapter-tasks > button')?.click()
          if(action==='ux-custom'){
            const theme=document.createElement('style');theme.id='fixture-newsprint'
            theme.textContent=fs.readFileSync(require('path').join(require('path').dirname(process.execPath),'resources/style/themes/newsprint.css'),'utf8');document.head.append(theme)
          }
          if(action==='ux-versions')p.source.recoveryView.open()
          if(action==='ux-jobs'){
            uiJobs=['导出带编号的 Word','下载图片','导出 HTML','生成长图'].map(t=>p.tasks.begin(t))
            uiJobs[1].progress('下载图片 2 / 5');uiJobs[3].progress('正在合成长图')
          }
          if(action==='ux-results'){
            uiJobs[0].success('已生成 Word 文件');uiJobs[1].error('图片下载超时，请检查网络连接后重试。')
            uiJobs[2].cancel('HTML 导出已取消');uiJobs[3].close();uiJobs=[]
          }
          if(action==='ux-hub'&&p.source.interaction?.available)document.querySelector('.inkchapter-doc-status')?.click()
          if(action==='ux-hub-close'&&p.source.interaction?.available)document.querySelector('.inkchapter-doc-drawer__action--close')?.click()
          if(action==='ux-long'&&p.source.interaction?.available){
            // Layout stress only: update the isolated notice's labels, never its protection state.
            const card=document.querySelector('.ic-protection')
            card.querySelector('strong').textContent='文档保护 · Document version comparison'
            card.querySelector('small').textContent='Conflicting versions · '+ 'ABC'.repeat(28)
            card.querySelector('div:last-child > button:nth-child(2)').textContent='Compare document versions'
          }
          if(action==='ux-busy')s.change('protecting') // presentation-only fault injection, never report backup success
          if(action==='ux-failure')s.store.capture=()=>{throw Error('INJECTED_STORAGE_FAILURE')}
          if(action==='ux-compare'&&document.hasFocus()&&p.source.interaction?.available){
            document.querySelector('.ic-protection > div:last-child > button:not([hidden])')?.click()
          }
          if(action==='ux-preview'&&document.hasFocus()&&p.source.interaction?.available){
            const row=[...document.querySelectorAll('.ic-recovery-actions')].find(n=>n.innerText.includes('磁盘原件'))
            ;[...row?.querySelectorAll('button')||[]].find(b=>b.innerText==='预览')?.click()
          }
          if(action==='ux-dismiss'&&document.hasFocus()&&p.source.interaction?.available)document.querySelector('.ic-recovery-header button:last-child')?.click()
          if(action==='ux-prepare-stale'){
            const v=s.preview()
            fixturePlan=s.prepare(v,v.disk.bytes.toString('utf8'))
            fixtureVerdict='prepared'
          }
          if(action==='ux-apply-stale'){
            if(!fixturePlan||fixturePlan.lease.markdown===s.preview().lease.markdown)throw Error('fixture not stale')
            try{fixtureVerdict=s.apply(fixturePlan)}catch(e){if(e.message!=='STALE_SOURCE')throw e;fixtureVerdict=e.message}
            finally{fixturePlan=undefined}
          }
          if(action==='ux-restore'){
            const v=s.preview(),entry=s.recovery
            const next=s.store.read(entry,'disk').toString('utf8')
            s.apply(s.prepare(v,next,entry))
          }
        }
        const uxState=box=>{
          const p=this.app.plugins.instances['ranzhi.inkchapter'],s=p?.source.protection
          const card=document.querySelector('.ic-protection'),panel=document.querySelector('.ic-recovery')
          const visible=[...document.body.children].filter(n=>!n.matches('script,style')&&box(n)).map(n=>[n.tagName,n.id,n.className]).slice(-30)
          const signals=[...document.querySelectorAll('[role=dialog],dialog,.modal,.modal-dialog,[id*=dialog],[class*=modal],[id*=confirm]')].filter(box).slice(-15).map(n=>[n.tagName,n.id,n.className])
          return {ui:uiSample(),verdict:fixtureVerdict,events:uxEvents,visible,signals,focus:document.hasFocus(),body:document.body.className,
            isolated:reqnode('os').homedir()===TEST_HOME&&(!s||s.store.root===reqnode('path').join(TEST_HOME,'.typora','inkchapter','userdata','recovery-v1')),
            status:s?.status,resources:s?.resources,warning:s?.warning,revision:p?.source.revision,epoch:p?.source.generation,
            record:s?.active?.record.id,parts:s?.active?.record.parts,card:box(card),cards:document.querySelectorAll('.ic-protection').length,
            primary:box(card?.querySelector(':scope > div:last-child > button:not([hidden])')),
            hub:!!document.querySelector('.inkchapter-doc-expand__panel:not([hidden])'),visibility:card&&getComputedStyle(card).visibility,
            overflow:card&&card.scrollWidth-card.clientWidth,
            columns:panel?.querySelectorAll('pre').length,changes:panel?.querySelectorAll('mark').length,
            nav:box(document.querySelector('.inkchapter-doc-navigator')),text:card?.innerText,panel:box(panel),panels:document.querySelectorAll('.ic-recovery').length,screen:[innerWidth,innerHeight,devicePixelRatio]}
        }
'''

def scenario_probe():
    if ux:return ux_probe.replace('TEST_HOME',json.dumps(str(test_home)))
    if suite.startswith('content-fold-protect'):
        return stability_probe+protection_probe.replace('TEST_HOME',json.dumps(str(test_home)))
    probes = {'png-guard':png_guard_probe,'publication':publication_probe,'copy':copy_probe,'profiles':profiles_probe,'insertion-control':insertion_probe,'insertion':insertion_probe,'project':handoff_probe,'handoff':handoff_probe,'offline':handoff_probe,'gallery':window_probe+gallery_probe,'interface':interface_probe,'scopes':window_probe+scope_probe,'presets': navigation_probe+preset_probe, 'duplicate': navigation_probe+source_probe+section_probe.replace('let proof={},sectionEvents','let sectionEvents'), 'formula': navigation_probe+formula_probe, 'reorder': navigation_probe+section_probe, 'section': navigation_probe+section_probe, 'move-control': navigation_probe, 'move': navigation_probe, 'chapters': navigation_probe, 'range': boundary_probe, 'boundary': boundary_probe, 'image-race': race_probe, 'repair': diagnostic_probe, 'badge': diagnostic_probe, 'diagnostic': diagnostic_probe, 'ime': ime_probe, 'extract': extract_probe, 'level': paste_probe,
              'clear': source_probe + clear_probe, 'lock': lock_probe, 'stability': 'let proof=null;' + stability_probe,
              'profile': profile_probe, 'download': download_probe, 'window': window_probe, 'peer': window_probe}
    for name in ('owner','save','external','eol','markers','marker-refusal','auto','autoswitch'):
        probes[name] = source_probe
    if suite in ('content-fold-window','content-fold-peer') and (vault/'settings-pair.txt').is_file():
        return window_probe+scope_probe
    return probes.get(suite.removeprefix('content-fold-'), '')


test_home = root/'test'/'protection-profiles'/vault.name

def prepare():
    require(suite in ('export', 'long-png', 'no-plugin', *fold_suites) and vault.parent == root/'artifacts'
            and vault.name.startswith('hp-'+suite+'-') and doc.is_file() and not config.exists(), 'unexpected fixture')
    wait(desktop, 4)
    require(test_home.resolve()==test_home and not test_home.exists(),'unexpected test profile')
    test_home.mkdir(parents=True)
    if ux or suite.startswith('content-fold-protect') or suite in ('content-fold-png-guard','content-fold-lifecycle','content-fold-image-life','content-fold-owner','content-fold-stability','content-fold-lock', 'content-fold-chapters','content-fold-image-race','content-fold-diagnostic','content-fold-extract','content-fold-autoswitch','content-fold-download'):
        with (vault/'Second.md').open('xb') as other:
            other.write(doc.read_bytes().replace(b'END-CODE',b'END-SECOND'))
    observer = config/'plugins'/'observer'
    observer.mkdir(parents=True)
    (config/'data').mkdir()
    for name in ('core.json', 'env.json'):
        shutil.copyfile(root/'test/vault/.typora'/name, config/name)
    if enabled:
        package = root/'dist' if suite in fold_suites and suite!='content-fold-ux-b' else root/'test/vault/.typora/plugins/dist'
        shutil.copytree(package, config/'plugins/dist')
        settings = {
            key:{'documentOverrides':{doc.name:{'storageMode':'source','syncTiming':'save'}}}
            for key in ['numberingPersistence','objectNumberingPersistence']}
        if suite in ('content-fold-clear','content-fold-duplicate'):
            settings['numberingPersistence']['documentOverrides'][doc.name]['existingNumberPolicy']='preserve'
            settings['objectNumberingPersistence']={'global':{'storageMode':'render','syncTiming':'manual'},'globalOrigin':'EXPLICIT_USER_SETTING'}
        if suite=='content-fold-marker-refusal':
            sidecars=config/'inkchapter'/'paragraph-layout'/'by-key'
            sidecars.mkdir(parents=True)
            with (sidecars/(hashlib.sha256(doc.name.encode()).hexdigest()+'.json')).open('xb') as out:
                out.write(b'not-a-valid-sidecar')
        if suite=='content-fold-level':
            settings['levelRange']={'defaultMaxLevel':3,'documentOverrides':{}}
        if ux or suite.startswith('content-fold-protect') or suite in ('content-fold-stability','content-fold-png-guard','content-fold-publication','content-fold-copy','content-fold-profiles','content-fold-insertion','content-fold-project','content-fold-handoff','content-fold-offline','content-fold-gallery','content-fold-interface','content-fold-scopes','content-fold-presets','content-fold-formula','content-fold-reorder','content-fold-section','content-fold-move','content-fold-repair','content-fold-badge','content-fold-diagnostic','content-fold-markers','content-fold-marker-refusal','content-fold-profile','content-fold-window','content-fold-peer'):
            settings={key:{'global':{'storageMode':'render','syncTiming':'manual'},'globalOrigin':'EXPLICIT_USER_SETTING'} for key in settings}
        if suite in ('content-fold-png-guard','content-fold-publication','content-fold-copy','content-fold-reorder','content-fold-formula','content-fold-duplicate'):
            scope=dict(resetLevel=2,prefixLevel=2,style='dash',missingLevelPolicy='nearest-ancestor')
            settings['captionFormula']=presets.formulas()
            settings['caption']=dict(schemaVersion=1,types={kind:dict(enabled=True,preset='chapter-dash',scope=scope)
                        for kind in ('figure','code','table')})
        if suite in fold_suites:
            # Obsolete settings must not re-enable non-code or summary projections.
            settings['ui'] = {'contentBlockFoldMode':'summary', 'contentBlockFoldModes':{'image':'preview','code':'summary'},
                              'codeBlockPreviewLines':10, 'codeBlockAutoExpandOnEdit':True}
        if suite in ('content-fold-clipboard','content-fold-extract','content-fold-scopes') or (ux and (vault/'mode.txt').read_text().strip() in ('govern','dense','image-panel')):
            settings['image']={'enabled':True,'placement':'document'}
        if suite in ('content-fold-insertion','content-fold-project','content-fold-handoff','content-fold-offline'):
            settings['image']={'enabled':True,'placement':'document','offline':{'root':str(vault/'offline')},'cache':{'mode':'off','root':str(vault/'cache')}}
        if suite=='content-fold-profiles':
            settings['image']={'enabled':True,'initialized':True,'uploadService':'none','defaultRemoteProfileId':'one',
                'remoteProfiles':[dict(remoteProfileId=name,provider='github',owner='localtest',repository=name,enabled=True,
                     credentialReferenceId='inkchapter.github.shared-fixture') for name in ('one','two')]}
        if suite=='content-fold-gallery':
            settings['image']={'enabled':True,'placement':'project','projectRoot':str(vault)}
        if suite=='content-fold-download':
            settings['image']={'enabled':True,'placement':'document','limits':{'maxTransientRetries':1,'maxConcurrentDownloads':2}}
        if suite in ('content-fold-image-assets','content-fold-image-picker','content-fold-image-race'):
            settings['image']={'globalLibrary':{'mode':'index','root':str(vault/'library')}}
            if suite=='content-fold-image-race':settings['image']['enabled']=True
        (config/'data/ranzhi.inkchapter.json').write_text(json.dumps({'settings': settings}))
    (config/'plugins.json').write_text(json.dumps({'ic.observer': True, 'ranzhi.inkchapter': enabled}))
    fault = suite in ('content-fold-png-guard','content-fold-marker-refusal') or (ux and (vault/'mode.txt').read_text().strip()=='fault')
    kind = 'fault-injection' if fault else 'regression'
    files = ['main.js','style.css','manifest.json','upload-cli.cjs','locales/.gitkeep']
    info = api.GetFileVersionInfo(str(exe), '\\')
    version = '.'.join(str(n) for k in ('FileVersionMS','FileVersionLS') for n in (info[k]>>16,info[k]&65535))
    preflight = presets.receipt(kind, doc, version, json.loads((package/'manifest.json').read_bytes())['version'] if enabled else None,
        {f:hashlib.sha256((package/f).read_bytes()).hexdigest() for f in files} if enabled else {},
        presets.preset(kind, settings if enabled else {}), suite)
    with (vault/'launch-preflight.json').open('x',encoding='utf8') as stream:
        json.dump(preflight,stream,ensure_ascii=False,indent=2)
    (observer/'manifest.json').write_text(json.dumps(dict(id='ic.observer', name='Observer', description='Isolated fixture observer', version='1.0.0',
        minCoreVersion='2.9.0', minAppVersion='1.6.0', platforms=['win32'])))
    # Observe only the disposable reload renderer; forward every message and retain counts, never payloads.
    console_probe = '''
        const counts={messages:0,detail:0,headingTables:0,lifecycle:0}
        const restore=[]
        for(const method of ['log','info','group']){
          const original=console[method]
          const observe=(...args)=>{
            const text=typeof args[0]==='string'?args[0]:''
            if(text.includes('[InkChapter')){
              counts.messages++
              if(/DOCUMENT-|OUTLINE-|CAPTION-|RUNTIME-IDENTITY|SIDECAR-CONTEXT|FORMULA-|SOURCE-SNAPSHOT|PARAGRAPH-|\\]\\[InkChapter\\]/.test(text))counts.detail++
              if(text.includes('Heading diagnostic'))counts.headingTables++
              if(text.includes('BOOT-ONLOAD-SUCCESS'))counts.lifecycle++
            }
            return original.apply(console,args)
          }
          console[method]=observe
          restore.push(()=>{if(console[method]===observe)console[method]=original})
        }
        this.restoreConsole=()=>restore.forEach(fn=>fn())
        this.sampleConsole=()=>{
          const nav=document.querySelector('.inkchapter-doc-navigator'), editor=document.querySelector('#write')?.closest('content')||document.querySelector('content')
          const svg=nav?.querySelector('button:enabled svg'), cs=svg&&getComputedStyle(svg)
          const rect=el=>{const r=el?.getBoundingClientRect();return r&&[r.left,r.right,r.width,r.height]}
          return {...counts,nav:rect(nav),editor:rect(editor),svg:rect(svg),stroke:cs?.stroke,opacity:cs?.opacity,visibility:cs?.visibility,display:cs?.display}
        }
    ''' if suite=='content-fold-reload' else ''
    # Confine Node user data to the disposable renderer; the launcher still needs its installed framework.
    (observer/'main.js').write_text('''reqnode('process').env.USERPROFILE=PROFILE_ROOT
    export default class {
      constructor(app){this.app=app}
      load(){
        const fs=reqnode('fs'), crypto=reqnode('crypto'), target=TARGET, fixture=FIXTURE
        const sha=value=>crypto.createHash('sha256').update(value,'utf8').digest('hex')
        const normalize=value=>value.replace(/^\\uFEFF/,'').replace(/\\r\\n?/g,'\\n')
        const exportCalls=[]
        const documentKey=fixture.trim().replaceAll('\\\\','/').toLowerCase()
        const layoutKey='inkchapter.layout:'+documentKey
        let previousLayout, layoutAck=null
        CONSOLE_PROBE
        RESIZE_PROBE
        const errors=[], errorDetails=[]
        addEventListener('error',e=>{
          errors.push(String(e.message).slice(0,180))
          errorDetails.push({kind:'error',message:String(e.message).slice(0,180),
            stack:String(e.error?.stack||'').slice(0,1200)})
        })
        addEventListener('unhandledrejection',e=>{
          errors.push(String(e.reason).slice(0,180))
          errorDetails.push({kind:'unhandledrejection',message:String(e.reason).slice(0,180),
            stack:String(e.reason?.stack||'').slice(0,1200)})
        })
        const events=[],composition=[]
        for(const type of ['compositionstart','compositionend'])window.addEventListener(type,e=>{
          if(e.target.closest?.('.ic-image-panel'))composition.push([type,e.isTrusted])
        },true)
        for(const type of ['click','keydown'])document.addEventListener(type,event=>{
          if(ack && File.bundle?.filePath===fixture && event.target.closest?.('[data-inkchapter-content-toolbar],[data-action="toggle-fold-bottom"]'))
            events.push([type,event.key,event.target.className,event.isTrusted])
        },true)
        let ack=null, switched=null, switching=false, originalOutline
        const second=reqnode('path').join(reqnode('path').dirname(fixture),'Second.md')
        const first=()=>document.querySelector('#write pre.md-fences')
        const control=name=>first()?.querySelector('[data-action="'+name+'"]')
        WORD_PROBE
        SOURCE_PROBE
        const handle=({id,action})=>{
          if(!action||ack===id)return
          const fence=first()
          if(!fence)return
          if(action==='ux-switch'){ack=id;this.app.workspace.activeEditor.openFile(second);return}
          if(action.startsWith('ux-')&&typeof uxAction==='function'){try{uxAction(action)}catch(e){uiFailure=String(e.message).slice(0,112)}ack=id;return}
          if(action.startsWith('guard-')&&typeof guardStep==='function'){
            try{guardStep(action.slice(6))}catch(e){proof={error:String(e.stack).slice(0,400)}}
            ack=id;return
          }
          if(action.startsWith('pub-')&&typeof publishStep==='function'){
            if(!busyPublication){
              busyPublication=true
              publishStep(action.slice(4)).catch(e=>{proof={error:String(e.stack).slice(0,500)}}).finally(()=>{busyPublication=false;ack=id})
            }
            return
          }
          if(action.startsWith('copy-')&&typeof copyStep==='function'){
            try{copyStep(action.slice(5))}catch(e){proof={error:String(e.stack).slice(0,250)}}
            ack=id;return
          }
          if(action.startsWith('profiles-')&&typeof profileStep==='function'){
            try{profileStep(action.slice(9))}catch(e){proof={error:String(e.stack).slice(0,220)}}
            ack=id;return
          }
          if(action.startsWith('insert-')&&typeof insertStep==='function'){
            try{insertStep(action.slice(7))}catch(e){proof.error=String(e.stack).slice(0,220)}
            ack=id;return
          }
          if(action.startsWith('handoff-')&&typeof handoffStep==='function'){
            try{handoffStep(action.slice(8))}catch(e){proof.error=String(e.stack).slice(0,250)}
            ack=id;return
          }
          if(action.startsWith('gallery-')&&typeof galleryStep==='function'){
            if(ack==='pending:'+id)return
            proof=null
            galleryStep(action.slice(8)).catch(e=>{proof={error:String(e.stack).slice(0,350)}}).finally(()=>{ack=id})
            ack='pending:'+id;return
          }
          if(action.startsWith('interface-')&&typeof interfaceStep==='function'){
            try{interfaceStep(action.slice(10))}catch(e){proof={error:String(e.stack).slice(0,350)}}
            ack=id;return
          }
          if(action.startsWith('scope-')&&typeof scopeStep==='function'){
            try{scopeStep(action.slice(6))}catch(e){proof={error:String(e.stack).slice(0,350)}}
            ack=id;return
          }
          if(action.startsWith('preset-')&&typeof presetStep==='function'){
            try{presetStep(action.slice(7))}catch(e){proof={error:String(e.stack).slice(0,350)}}
            ack=id;return
          }
          if(action.startsWith('eq-')&&typeof formulaStep==='function'){
            try{formulaStep(action.slice(3))}catch(e){proof={error:String(e.stack).slice(0,350)}}
            ack=id;return
          }
          if(action.startsWith('section-')&&typeof sectionStep==='function'){
            try{sectionStep(action.slice(8))}catch(e){proof={error:String(e.stack).slice(0,350)}}
            ack=id;return
          }
          if(action.startsWith('edge-')&&typeof boundaryStep==='function'){
            try{boundaryStep(action.slice(5))}catch(e){proof={error:String(e.stack).slice(0,350)}}
            ack=id;return
          }
          if(action.startsWith('race-')&&typeof raceStep==='function'){
            try{raceStep(action.slice(5))}catch(e){proof.error=String(e.stack).slice(0,400)}
            ack=id;return
          }
          if(action.startsWith('diag-')&&typeof diagStep==='function'){
            try{diagStep(action.slice(5))}catch(e){trace.error=String(e.stack).slice(0,400)}
            ack=id;return
          }
          if(action.startsWith('ime-')&&typeof imeStep==='function'){
            try{imeStep(action.slice(4))}catch(e){proof={error:String(e.stack).slice(0,350)}}
            ack=id;return
          }
          if(action.startsWith('extract-')&&typeof extractStep==='function'){
            try{extractStep(action.slice(8))}catch(e){proof={error:String(e.stack).slice(0,400)}}
            ack=id;return
          }
          if(action.startsWith('level-')&&typeof pasteStep==='function'){
            try{pasteStep(action.slice(6))}catch(e){proof={error:String(e.stack).slice(0,400)}}
            ack=id;return
          }
          if(action.startsWith('word-')&&typeof wordStep==='function'){
            try{wordStep(action)}catch(e){word.error=String(e.message).slice(0,120)}
            ack=id;return
          }
          if(action.startsWith('setting-')&&typeof settingTarget==='function'){
            settingTarget(action.slice(8))?.scrollIntoView({block:'center'});ack=id;return
          }
          if(action.startsWith('lock-')&&typeof lockStep==='function'){
            try{lockStep(action)}catch(e){proof={error:String(e.stack).slice(0,350)}}
            ack=id;return
          }
          if(action.startsWith('window-')&&typeof windowStep==='function'){
            try{windowStep(action.slice(7))}catch(e){proof={error:String(e.stack).slice(0,400)}}
            ack=id;return
          }
          if(action.startsWith('transfer-')&&typeof transferStep==='function'){
            try{transferStep(action.slice(9))}catch(e){proof={error:String(e.stack).slice(0,400)}}
            ack=id;return
          }
          if(typeof profile==='function'){
            profile(action)
            if(action.startsWith('profile-')){ack=id;return}
          }
          if(typeof measureProtection==='function'){
            try{proof=measureProtection(action)}catch(e){proof={failure:String(e.message).slice(0,100)}}
            if(action.startsWith('protect-')){ack=id;return}
          }else if(typeof metrics==='function')proof=metrics(action)
          if(action==='retired'){ack=id;return}
          if(['guard','commit','expired','policy','disk-conflict','marker-conflict','auto-on','auto-off'].includes(action)){
            if(typeof probe!=='function')return
            try{probe(action)}catch(e){proof={error:String(e.stack).slice(0,500)}}
          }else if(action==='manager'){
            this.app.plugins.instances['ranzhi.inkchapter'].documentUtilities.host.documentHub.switchTab('images')
          }else if(action==='outline-on'){
            originalOutline=File.option.canCollapseOutlinePanel
            File.setCanCollapsePinnedOutline(true)
          }else if(action==='outline-reset'){
            File.setCanCollapsePinnedOutline(originalOutline)
          }else if(action==='toc-prior'){
            const link=document.querySelectorAll('#write .md-toc a')[2]
            link.scrollIntoView({block:'center'});link.focus({preventScroll:true})
          }else if(action==='refresh-nav'){
            this.app.plugins.instances['ranzhi.inkchapter'].numberingService.reconcileAfterSourceWrite()
          }else if(action==='fold'||action==='unfold'){
            this.app.commands.run('ranzhi.inkchapter:inkchapter.code-block.'+action+'-all')
          }else if(['outline','files','expander'].includes(action)){
            const selector={outline:'#info-panel-tab-outline',files:'#info-panel-tab-file',expander:'#outline-content .outline-expander'}[action]
            const button=document.querySelector(selector)
            if(!button)return
            for(const type of ['mousedown','mouseup','click'])button.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,view:window}))
          }else if(action.startsWith('fixture-image:')){
            const [x,y]=action.slice(14).split(',').map(Number)
            const el=document.elementFromPoint(x,y)
            if(!document.hasFocus()||document.body.classList.contains('modal-open')||
                !el?.closest('#write .md-image img,.inkchapter-content-toolbar--image button'))return
            for(const type of ['pointerdown','mousedown','pointerup','mouseup','click']){
              const Ev=type.startsWith('pointer')?PointerEvent:MouseEvent
              el.dispatchEvent(new Ev(type,{clientX:x,clientY:y,bubbles:true,cancelable:true,view:window,button:0,detail:type.startsWith('pointer')?0:1,pointerType:'mouse'}))
            }
          }else if(action.startsWith('image-index-')){
            const el=document.querySelectorAll('#write img')[Number(action.slice(12))]
            if(!el)return
            el.scrollIntoView({block:'center'})
          }else if(['compose-name','end-name','set-file','preview-width'].includes(action)){
            const input=document.querySelector('.ic-image-panel input')
            if(!input)return
            if(action==='end-name')input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'中文样图'}))
            else {
              if(action==='compose-name')input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))
              input.value=action==='compose-name'?'中文样图':action==='set-file'?'small.png':'37'
              input.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:action==='compose-name'}))
              if(action==='compose-name')input.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Enter',isComposing:true}))
            }
          }else if(action==='dark'){
            const theme=document.createElement('style')
            theme.id='fixture-theme'
            theme.textContent=fs.readFileSync(require('path').join(require('path').dirname(process.execPath),'resources/style/themes/night.css'),'utf8')
            document.head.append(theme)
            fence.scrollIntoView({block:'center'})
          }else if(action==='light'){
            document.querySelector('#fixture-theme')?.remove()
          }else if(action==='switch'){
            switched=null
            switching=true
            this.app.workspace.activeEditor.openFile(second)
          }else if(action==='unload'){
            this.app.plugins.unloadPlugin('ranzhi.inkchapter')
          }else if(action==='numbered'){
            this.app.commands.run('ranzhi.inkchapter:inkchapter.numbering.export-numbered')
          }else if(action==='edit-code'){
            const cm=fence.querySelector('.CodeMirror')?.CodeMirror
            if(!cm)return
            cm.focus();cm.setCursor(1,0)
          }else if(action!=='snapshot'){
            const el=document.querySelector('#write '+action)
            if(!el)return
            el.scrollIntoView({block:'center'})
            el.dispatchEvent(new PointerEvent('pointerover',{bubbles:true,pointerType:'mouse'}))
          }
          ack=id
        }
        const report=()=>{
          const path=File.bundle?.filePath
          let bufferSha256=null, normalizedBufferMatchesDisk=null
          if(switching&&path===second&&first()?.querySelector('.inkchapter-content-toolbar--langbar')&&
            normalize(editor.getMarkdown())===normalize(fs.readFileSync(second,'utf8'))){
            switched={path,locked:typeof lockState==='function'?this.app.plugins.instances['ranzhi.inkchapter'].isSourceWriteBlocked():undefined, folded:first().hasAttribute('data-inkchapter-code-folded'),
              source:normalize(editor.getMarkdown())===normalize(fs.readFileSync(second,'utf8'))}
            switching=false
            this.app.workspace.activeEditor.openFile(fixture)
          }
          if(path===fixture||(typeof uxState==='function'&&path===second)||(typeof projectDoc==='string'&&path===projectDoc)||(typeof windowStep==='function'&&(path===neighbor||path===renamed))){
            try {
              const command=JSON.parse(fs.readFileSync(COMMAND,'utf8'))
              if(path!==second||typeof uxState!=='function')handle(command)
              if(command.layout&&command.id!==layoutAck){
                if(layoutAck===null) previousLayout=localStorage.getItem(layoutKey)
                localStorage.setItem(layoutKey,JSON.stringify(command.layout))
                layoutAck=command.id
              }
            } catch {}
            try {
              const buffer=typeof editor==='undefined'?null:editor.getMarkdown()
              if(typeof buffer==='string'){
                bufferSha256=sha(buffer)
                normalizedBufferMatchesDisk=normalize(buffer)===normalize(fs.readFileSync(path,'utf8'))
              }
            } catch {}
          }
          const loaded=!!this.app.plugins.instances['ranzhi.inkchapter']
          const exporter=typeof editor==='undefined'?null:editor.export
          if(path===fixture&&layoutAck&&exporter&&!this.exportProbe&&typeof exporter.exportToImage==='function'){
            const original=exporter.exportToImage
            const wrapped=function(options,...args){
              if(File.bundle?.filePath===fixture){
                exportCalls.push({width:options?.imageWidth,scale:options?.inkchapterScale,
                  snapshot:options?.inkchapterSnapshot===true,stamp:Date.now(),
                  sourceMatchesDisk:normalizedBufferMatchesDisk})
              }
              return original.call(this,options,...args)
            }
            exporter.exportToImage=wrapped
            this.exportProbe=()=>{if(exporter.exportToImage===wrapped) exporter.exportToImage=original}
          }
          const heading=document.querySelector('#write h2')?.textContent
          const images=[...document.querySelectorAll('#write img')].map(i=>[i.naturalWidth,i.naturalHeight,i.width])
          const blocks=[...document.querySelectorAll('#write > *')].filter(e=>e.querySelector('table,img')||e.matches('[class*=caption]')||/^[图表] /.test(e.textContent)).map(e=>[e.tagName,e.className,e.innerText.slice(0,90),e.querySelector('img')?.parentElement.className,e.querySelector('table')?.offsetWidth,e.offsetTop,e.offsetHeight])
          const toc=document.querySelector('#write .md-toc')
          const box=el=>{
            if(!el?.getClientRects().length)return null
            const r=el.getBoundingClientRect()
            return [r.x,r.y,r.width,r.height]
          }
          const hit=el=>{
            const rect=box(el)
            return !!rect&&el.contains(document.elementFromPoint(rect[0]+rect[2]/2,rect[1]+rect[3]/2))
          }
          const bar=document.querySelector('.inkchapter-content-toolbar--image')
          const imageUI=ack===null?null:{bar:box(bar),composition,
            count:document.querySelectorAll('.inkchapter-content-toolbar--image').length,
            sourceMode:document.body.classList.contains('typora-sourceview-on'),
            visible:!!box(bar)&&getComputedStyle(bar).visibility==='visible',
            hub:box(document.querySelector('.inkchapter-doc-status')),
            disclosure:/test-signature|data:image/i.test(bar?.innerText||''),
            inlineHash: [...document.querySelectorAll('#write img')].filter(el=>el.src.startsWith('data:')).map(el=>sha(el.src)),
            panel:box(bar?.querySelector('.ic-image-panel')), menu:box(bar?.querySelector('[role=menu]')),
            grip:box(bar?.querySelector('.inkchapter-image-grip')), focus:document.activeElement.getAttribute('aria-label'),
            inputs:Object.fromEntries([...bar?.querySelectorAll('input')||[]].map(el=>[el.name||el.type,box(el)])),
            actions:Object.fromEntries([...bar?.querySelectorAll('button')||[]].filter(box).map(el=>[el.getAttribute('aria-label')||el.innerText,box(el)])),
            labels:bar?.querySelector('[data-action=image-width]')?.textContent,
            feedback:bar?.querySelector('[role=status]')?.textContent,error:bar?.querySelector('output')?.textContent,
            inWrite:document.querySelectorAll('#write .ic-image-panel,#write .inkchapter-image-grip,#write .inkchapter-content-toolbar--image').length,
            selection:document.querySelectorAll('.inkchapter-image-actions-selected').length,
            caption:box(document.querySelector('#write .inkchapter-caption-figure')),
            pics:[...document.querySelectorAll('#write img')].map(el=>({rect:box(el),cls:el.parentElement.className,alt:el.alt,
              natural:el.naturalWidth,style:el.getAttribute('style'),data:!!el.closest('[data-src]'),src:el.src.startsWith('data:')?'inline':el.src.split('/').pop().split('?')[0]})),
          }
          const foldState=ack===null?null:{ack,switched,imageUI,insertion:typeof insertUI==='function'?insertUI(box):undefined,gallery:typeof galleryUI==='function'?galleryUI(box,hit):undefined,interface:typeof interfaceUI==='function'?interfaceUI(box,hit):undefined,scope:typeof scopeUI==='function'?scopeUI(box,hit):undefined,nav:typeof navState==='function'?navState(box,hit):undefined,diag:typeof diagState==='function'?diagState(box,hit):undefined,word:typeof wordStep==='function'?word:undefined,settings:typeof settingsState==='function'?settingsState(box,hit):undefined,lock:typeof lockState==='function'?lockState(box,hit):undefined,proof:typeof proof==='undefined'?null:proof,
            expander:box(document.querySelector('#outline-content .outline-expander')),
            nativeOutlineDisabled:!!document.querySelector('.no-collapse-outline'),
            manager:document.querySelector('.inkchapter-document-images')?{
              count:document.querySelectorAll('.ic-image-rows input[type=checkbox]').length,
              checks:[...document.querySelectorAll('.ic-image-rows input[type=checkbox]')].map(box),
              actions:Object.fromEntries([...document.querySelectorAll('.ic-image-ops button')].filter(box).map(b=>[b.innerText,box(b)])),
              message:document.querySelector('.inkchapter-document-images output')?.innerText}:null,
            nativeControls:document.querySelector('.md-toc')?{
              headings:[...document.querySelectorAll('#write h1 *,#write h2 *')].map(n=>n.className).filter(Boolean).slice(0,12),
              toc:[...new Set([...document.querySelectorAll('#write .md-toc *')].map(n=>n.className).filter(Boolean))].slice(0,20),
              visible:[...document.querySelectorAll('#outline-content .outline-item')].map(n=>!!box(n)),
              expanderHit:hit(document.querySelector('#outline-content .outline-expander'))}:null,
            navigation:{
              outline:[...document.querySelectorAll('#outline-content .outline-item-wrapper')].map(n=>[n.className,n.getAttribute('aria-expanded'),!!box(n)]),
              headings:[...document.querySelectorAll('#write h1,#write h2,#write h3')].map(n=>[n.textContent,n.className,n.getAttribute('aria-expanded')]),
              links:[...document.querySelectorAll('#write .md-toc a')].map(n=>[n.textContent,n.getAttribute('href')??n.getAttribute('data-href'),n.parentElement.className])},
            viewport:[innerWidth,innerHeight,devicePixelRatio],events:events.slice(-12),
            background:getComputedStyle(document.documentElement).getPropertyValue('--bg-color'),
            forbidden:document.querySelectorAll('.inkchapter-fold-bar,[data-inkchapter-object-folded],[data-inkchapter-fold-region-hidden],[data-action="toggle-object-fold"],[data-action="toggle-image-fold"]').length,
            images:[...document.querySelectorAll('#write .md-image img')].map(box),
            table:box(document.querySelector('#write td')),rows:[...document.querySelectorAll('#write tbody tr')].filter(box).length,
            mathBoxes:typeof formulaStep==='function'?[...document.querySelectorAll('#write .md-math-block')].map(box):undefined,
            formula:box(document.querySelector('#write .md-math-block')),mathEdit:!!document.querySelector('#write .md-math-block .CodeMirror'),
            focus:document.querySelector('#write .md-focus')?.className,cell:getSelection()?.anchorNode?.parentElement?.closest('td,th')?.innerText,
            editingCode:!!first()?.querySelector('.CodeMirror')?.CodeMirror?.hasFocus(),
            imageActive:!!document.querySelector('#write .md-image.md-focus,#write .md-image.md-expand,#write .md-focus .md-image,#write .md-image .md-expand'),
            imageClass:document.querySelector('#write .md-image')?.className,
            imageMeta:box(document.querySelector('#write .md-image .md-meta')),
            imageHandles:[...document.querySelectorAll('[class*=resize],[id*=resize]')].filter(box).map(n=>[n.id,n.className]).slice(0,12),
            cellActive:!!document.querySelector('#write td.md-focus,#write td .md-focus,#write .md-focus td'),
            active:document.activeElement?.className,
            tasks:[...document.querySelectorAll('.inkchapter-task')].map(t=>[t.dataset.state,t.innerText]),
            controls:Object.fromEntries(['toggle-fold','toggle-fold-bottom','copy-code'].map(name=>[name,{box:box(control(name)),hit:hit(control(name)),expanded:control(name)?.getAttribute('aria-expanded')}])),
            fences:[...document.querySelectorAll('#write pre.md-fences')].map(e=>({
              box:box(e), folded:e.hasAttribute('data-inkchapter-code-folded'),
              preview:e.getAttribute('data-inkchapter-fold-preview'),eligible:e.hasAttribute('data-inkchapter-fold-control'),
              caption:e.getAttribute('data-inkchapter-caption-label'),bars:[...e.querySelectorAll('.inkchapter-content-toolbar--langbar')].map(b=>b.innerText),
              codeLines:e.querySelector('.CodeMirror')?.CodeMirror?.lineCount(),
              style:['paddingTop','backgroundColor','borderRadius','borderTopWidth'].map(k=>getComputedStyle(e)[k]),
            })),
          }
          fs.writeFileSync(target,JSON.stringify({path,loaded,heading,images,blocks,
            mathSettings:{inline:File.option?.enableInlineMath,nativeNumber:File.option?.autoNumberingForMath,
              formula:this.app.plugins.instances['ranzhi.inkchapter']?.captionService?.getObjectNumberingEnabledState?.()?.formula},ux:typeof uxState==='function'?uxState(box):undefined,errors:errors.slice(-5),
            errorDetails:errorDetails.slice(-5),resizeLog:this.resizeLog,toc:toc?.querySelectorAll('a').length,
            consoleSample:this.sampleConsole?.(),focus:document.hasFocus(),layoutAck,bufferSha256,normalizedBufferMatchesDisk,exportCalls,foldState,stamp:Date.now()}))
        }
        this.timer=setInterval(report,typeof uxState==='function'?110:350)
        this.restoreLayout=()=>{
          if(layoutAck!==null){
            if(previousLayout===null) localStorage.removeItem(layoutKey)
            else localStorage.setItem(layoutKey,previousLayout)
          }
        }
      }
      unload(){clearInterval(this.timer);this.restoreConsole?.();this.exportProbe?.();this.restoreLayout?.();this.restoreResize?.();this.restoreWord?.();this.restoreIO?.()}
    }'''.replace('WORD_PROBE',word_probe if suite=='content-fold-window' and (vault/'interrupt.txt').is_file() and (vault/'interrupt.txt').read_text().strip()=='late' else '').replace('CONSOLE_PROBE',console_probe).replace('RESIZE_PROBE',resize_probe if suite in ('content-fold-resize','content-fold-badge') else resize_probe+resize_control if suite=='content-fold-resize-control' else '').replace('SOURCE_PROBE',scenario_probe()).replace('TARGET',json.dumps(str(snapshot))).replace('COMMAND',json.dumps(str(command)))
        .replace('FIXTURE',json.dumps(str(doc))).replace('PROFILE_ROOT',json.dumps(str(test_home))),encoding='utf8')


def export(h, pid, check, ext, y, stem='result',cancel=False,hold=False):
    out = vault/'out'/(stem+'.'+ext)
    require(not out.exists(), 'existing export')
    check()
    for x, top, click in [(33,41,True),(280,619,False),(380,y,True)]:
        check()
        require(win32process.GetWindowThreadProcessId(gui.WindowFromPoint((x,top)))[1] == pid,'menu owner')
        api.SetCursorPos((x,top))
        if click:
            api.mouse_event(c.MOUSEEVENTF_LEFTDOWN,0,0)
            api.mouse_event(c.MOUSEEVENTF_LEFTUP,0,0)
        time.sleep(.65)
    def dialog():
        d = gui.GetForegroundWindow()
        if ext=='png' and d and gui.GetClassName(d)=='#32770' and gui.GetWindowText(d)=='墨章：导出 PNG':
            chooser=win32process.GetWindowThreadProcessId(d)[1]
            for child in psutil.Process(pid).children(recursive=True):
                if child.pid==chooser and child.name().lower()=='powershell.exe' and any('INKCHAPTER_PNG_NAME' in a for a in child.cmdline()):
                    return d
        return d if d in windows(pid) and gui.GetClassName(d)=='#32770' and gui.GetWindow(d,4)==h else None
    try:
        d = wait(dialog)
    except TimeoutError:
        print(ext,[(gui.GetClassName(w),gui.GetWindow(w,4)==h,gui.GetForegroundWindow()==w) for w in windows(pid)],flush=True)
        if gui.GetForegroundWindow()==h:
            check()
            ImageGrab.grab(gui.GetWindowRect(h),all_screens=True).save(vault/(ext+'-timeout.png'))
        raise
    def edit():
        fields = []
        gui.EnumChildWindows(d,lambda w,_: fields.append(w) if gui.GetClassName(w)=='Edit' and
            gui.IsWindowVisible(w) and gui.GetDlgCtrlID(w)==1001 else None,None)
        return fields[0] if len(fields)==1 else None
    field = wait(edit)
    require(dialog()==d and not out.exists(), 'target changed')
    gui.SendMessage(field,c.WM_SETTEXT,0,str(out))
    buf = gui.PyMakeBuffer(4096)
    n = gui.SendMessage(field,c.WM_GETTEXT,2048,buf)
    require(bytes(buf)[:2*n].decode('utf-16-le')==str(out) and dialog()==d,'save path')
    if cancel:
        gui.PostMessage(d,c.WM_COMMAND,c.IDCANCEL,0)
        wait(lambda: not gui.IsWindow(d) and gui.IsWindowEnabled(h),8)
        time.sleep(.7)
        require(not out.exists(),'cancel wrote output')
        return dict(format=ext,hwnd=h,chooser=d,path=str(out),cancelled=True)
    gui.PostMessage(d,c.WM_COMMAND,1,0)
    if hold:
        wait(lambda: not gui.IsWindow(d),8)
        return out
    def exported():
        try:
            return out.stat().st_size and gui.IsWindowEnabled(h)
        except FileNotFoundError:
            return False  # PNG stitching can replace the original file atomically.
    wait(exported,120 if suite == 'long-png' else 35)
    time.sleep(1.5)


def verify_reloads():
    """Test deployment receipts on the disposable copy only. Keep both replaced trees for inspection."""
    import zipfile
    names={'main.js','manifest.json','style.css','upload-cli.cjs','locales/.gitkeep'}
    base=config/'plugins'/'dist'
    deployed=root/'test/vault/.typora/plugins/dist'
    backup=root/'artifacts'/(vault/'backup-name.txt').read_text().strip()
    require(backup.parent==root/'artifacts' and backup.name.startswith('vault-backup-') and
            backup.resolve()==backup and not backup.is_symlink(),'unexpected backup')
    manifest=backup/'deployment.json'
    require(manifest.resolve()==manifest and manifest.is_file(),'redirected manifest')
    record=json.loads(manifest.read_bytes())
    def inventory(folder):
        require(folder.resolve()==folder and folder.is_dir(),'unexpected directory')
        result={}
        for name in sorted(names):
            item=folder/name
            require(item.resolve()==item and item.is_file() and not item.is_symlink(),'resource redirected')
            result[name]=hashlib.sha256(item.read_bytes()).hexdigest().upper()
        return result
    project=inventory(root/'dist')
    require(record['project']==project==record['vault']==inventory(deployed)==inventory(base),'stale candidate')
    require(record['before']==inventory(backup) and record['before']!=project,'invalid previous version')
    with zipfile.ZipFile(root/'plugin.zip') as archive:
        entries=[e.filename for e in archive.infolist() if not e.is_dir()]
        require(set(entries)==names and len(entries)==len(names) and archive.testzip() is None,'archive entries or CRC')
        packaged={name:hashlib.sha256(archive.read(name)).hexdigest().upper() for name in entries}
        require(packaged==project,'zip contents')
    report=dict(project=project,previous=record['before'],crc=True,zipSha=hashlib.sha256((root/'plugin.zip').read_bytes()).hexdigest())
    def install(origin,expected,next_version,label):
        if inventory(base)!=expected or inventory(origin)!=next_version:
            raise ValueError('stale deployment manifest')
        stage=vault/('stage-'+label)
        stage.mkdir()
        for name in names:
            dst=stage/name
            dst.parent.mkdir(exist_ok=True)
            shutil.copyfile(origin/name,dst)
        require(inventory(stage)==next_version and inventory(base)==expected,'staging mismatch')
        base.rename(vault/('prior-'+label))
        stage.rename(base)
        require(inventory(base)==next_version,'installation mismatch')
    def load(label,expected):
        data=session(expected_resources=expected)
        require(data['resources']==expected,'incomplete runtime')
        (vault/(label+'-load.json')).write_bytes(receipt.read_bytes())
        report[label]=data
    install(backup,project,record['before'],'rollback')
    load('rollback',record['before'])
    try:
        install(backup,project,record['before'],'stale')
    except ValueError:
        report['rejectedStale']=inventory(base)==record['before'] and not (vault/'stage-stale').exists()
    require(report.get('rejectedStale'),'stale manifest accepted')
    install(deployed,record['before'],project,'reinstall')
    load('reinstall',project)
    return report

def session(reopen=False,expected_resources=None,resume_shared=False):
    if not resume_shared: wait(desktop)
    source_before = doc.read_bytes()
    start = time.time()
    shared=None
    if suite=='content-fold-window':
        peer=root/'artifacts'/(vault/'peer-name.txt').read_text().strip()
        require(peer.resolve()==peer and peer.parent==root/'artifacts' and peer.name.startswith('hp-content-fold-peer-'),'peer owner')
        shared=json.loads((peer/'windows.json').read_bytes())['open']
        p=psutil.Process(shared['pid'])
        require(p.create_time()==shared['created'] and p.cmdline()[1:]==[str(peer/'Content-Fold.md')] and
                Path(p.exe()).samefile(exe) and shared['hwnd'] in windows(p.pid),'invalid peer window')
        if resume_shared:
            require((vault/'cleanup.json').is_file() and json.loads((vault/'cleanup.json').read_bytes())['processExitCode']==0,'not forwarded')
            start=json.loads((vault/'cleanup.json').read_bytes())['created']-.1
        else:
            launcher=subprocess.Popen([str(exe),*launch_args],env=presets.host_env(launch_args),creationflags=subprocess.DETACHED_PROCESS,
                                      stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            require(launcher.wait(timeout=10)==0,'host did not forward the window')
        class SharedHandle:
            pid=p.pid
            def poll(self): return None if p.is_running() else 0
        process=SharedHandle()
    else:
        process = subprocess.Popen([str(exe),*launch_args],env=presets.host_env(launch_args),creationflags=subprocess.DETACHED_PROCESS,
                                   stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    pid = process.pid
    owner = psutil.Process(pid)
    born = owner.create_time()
    if not shared: require(Path(owner.exe()).samefile(exe) and str(doc) in owner.cmdline(), 'process command line')
    def target():
        matches = [h for h in windows(pid) if (not shared or h!=shared['hwnd']) and gui.GetWindowText(h) in
                   (doc.name+' - Typora', doc.name+'\u2022 - Typora')]
        return matches[0] if len(matches)==1 else None
    def current(require_heading=True):
        if not snapshot.is_file():
            return None
        try:
            data = json.loads(snapshot.read_bytes())
        except ValueError:
            return None
        stamp = data['stamp']/1000
        if (stamp >= start and time.time()-stamp < 2.5 and data.get('path') in {str(f) for f in owned_docs} and
                (data.get('heading') or not require_heading)):
            return data
    def owned():
        return process.poll() is None and psutil.Process(pid).create_time()==born and h in windows(pid)
    expected_loaded=enabled
    def check_reload(tag):
        require(gui.IsWindowEnabled(h),'native dialog active: '+tag)
        return False
    def check():
        data = wait(current,3)
        require(owned() and data['loaded']==expected_loaded and gui.IsWindowEnabled(h),'wrong host or plugin')
        require(gui.GetForegroundWindow()==h and not gui.IsIconic(h),'foreground changed')
    def activate_fixture():
        wait(lambda: owned() and target()==h and current() and gui.IsWindowEnabled(h),4)
        if gui.IsIconic(h):
            gui.ShowWindow(h,c.SW_RESTORE)
        if gui.GetForegroundWindow()!=h:
            win32com.client.Dispatch('WScript.Shell').AppActivate(pid)
        def active():
            if not owned() or target()!=h or not gui.IsWindowEnabled(h):
                return False
            if gui.GetForegroundWindow()!=h or gui.IsIconic(h):
                return False
            time.sleep(.25)
            return gui.GetForegroundWindow()==h and not gui.IsIconic(h)
        wait(active,3)
        check()
    def keys(*codes):
        check()
        for key in codes:
            api.keybd_event(key,api.MapVirtualKey(key,0),0,0)
        for key in reversed(codes):
            api.keybd_event(key,api.MapVirtualKey(key,0),2,0)
        time.sleep(1)
    try:
        h = wait(target)
        window_ms=round((time.time()-start)*1000)
        try:
            wait(current,18)
            open_ms=round((time.time()-start)*1000)
        except TimeoutError:
            if owned() and target()==h:
                ImageGrab.grab(gui.GetWindowRect(h),all_screens=True).save(vault/'unready.png')
            raise
        if ux and (vault/'mode.txt').read_text().strip()!='switch':
            gui.ShowWindow(h,c.SW_RESTORE);gui.MoveWindow(h,55,40,1230,825,True)
        elif suite=='content-fold-image-write':
            # Keep the editable column narrower than twice the 560px sample at 100% DPI.
            gui.ShowWindow(h,c.SW_RESTORE)
            gui.MoveWindow(h,45,32,1320,960,True)
        elif suite in ('content-fold-badge','content-fold-interface'):
            gui.ShowWindow(h,c.SW_RESTORE)
            gui.MoveWindow(h,100,65,950,760,True)
        else:
            gui.ShowWindow(h,3)
        time.sleep(2)
        if owned() and current() and gui.GetForegroundWindow()!=h:
            win32com.client.Dispatch('WScript.Shell').AppActivate(gui.GetWindowText(h))
            time.sleep(.6)
        if owned() and target()==h and current() and gui.GetForegroundWindow()!=h:
            x,y,_,_=gui.GetWindowRect(h)
            point=(x+350,y+24)
            require(gui.GetAncestor(gui.WindowFromPoint(point),2)==h,'window is obscured')
            api.SetCursorPos(point)
            api.mouse_event(c.MOUSEEVENTF_LEFTDOWN,0,0)
            api.mouse_event(c.MOUSEEVENTF_LEFTUP,0,0)
            time.sleep(.4)
        check()
        data = wait(lambda: (d if (d:=current()) and all(i[0] and i[1] for i in d['images']) else None),12)
        if enabled:
            load = json.loads(receipt.read_bytes())
            require(receipt.stat().st_mtime>=start and load['loadSource']=='vault' and
                    Path(load['pluginRoot']).samefile(config/'plugins/dist'),'plugin root')
            for name in ('main.js','style.css','upload-cli.cjs','manifest.json','locales/.gitkeep'):
                location=root/'test/vault/.typora/plugins/dist' if suite=='content-fold-ux-b' else root/'dist'
                expected=expected_resources[name] if expected_resources else hashlib.sha256((location/name).read_bytes()).hexdigest().upper()
                if suite=='content-fold-ux-b' and name=='main.js':require(expected.lower()=='d321e76494a0fcc728596b151459e471e425640e828b38025f3414b4f9f89a22','historical package')
                require(expected==load['resources'][name] and expected==hashlib.sha256((config/'plugins/dist'/name).read_bytes()).hexdigest().upper(),
                        'build mismatch: '+name)
            require(load['initializationCount']==1 and Path(load['mainJsPath']).samefile(config/'plugins/dist/main.js') and
                    load['mainJsSha256'].upper()==load['resources']['main.js'] and load['pluginId']=='ranzhi.inkchapter','instance identity')
            data['resources'] = load['resources']
        else:
            require(not receipt.exists() and (ux or suite in ('content-fold-insertion-control','content-fold-native','content-fold-resize-control','content-fold-move-control') or '1. 仅源码编号' in data['heading']),'unexpected plugin or heading')
        effective = json.loads((vault/'launch-preflight.json').read_bytes())
        math = {k:v for k,v in data.get('mathSettings',{}).items() if type(v) is bool}
        expected_formula = effective['expectedSettings'].get('formula')
        effective.update(pid=pid, born=born, loaded=data['loaded'], resources=data.get('resources',{}),
                         nativeMath={k:v for k,v in math.items() if k!='formula'}, effective=math,
                         differences=['formula'] if expected_formula is not None and math.get('formula') is not expected_formula else [])
        with (vault/f'launch-effective-{pid}-{time.time_ns()}.json').open('x',encoding='utf8') as stream:
            json.dump(effective,stream,indent=2)
        ImageGrab.grab(gui.GetWindowRect(h),all_screens=True).save(vault/('reopen.png' if reopen else 'open.png'))
        if ux:
            log=[]
            def record(label,shot=False):
                d=wait(lambda: current(False),5)
                require(owned() and d['path'] in {str(f) for f in owned_docs} and d['ux']['isolated'],'unexpected binding')
                foreground=gui.GetForegroundWindow()
                owned_modal=foreground in windows(pid) and gui.GetWindow(foreground,4)==h and gui.GetClassName(foreground)=='#32770'
                row=dict(label=label,file=Path(d['path']).name,when=time.time_ns()/1e6,enabled=bool(gui.IsWindowEnabled(h)),modal=owned_modal,
                         title=gui.GetWindowText(h),loaded=d['loaded'],observer=d['stamp'],buffer=d['bufferSha256'],
                         disk=hashlib.sha256(doc.read_bytes()).hexdigest(),errors=d['errors'],**d['ux'])
                log.append(row)
                (vault/('restart-interaction.json' if reopen else 'interaction.json')).write_text(json.dumps(log,ensure_ascii=False,indent=1),encoding='utf8')
                if shot and (foreground==h or owned_modal):
                    ImageGrab.grab(gui.GetWindowRect(h),all_screens=True).save(vault/(label+'.png'))
                return row
            def issue(tag,action):
                check();command.write_text(json.dumps(dict(id=tag,action=action)),encoding='utf8')
                wait(lambda: ((current() or {}).get('foldState') or {}).get('ack')==tag,6)
            def input_space(tag):
                issue(tag,'edit-code');keys(c.VK_SPACE)
                d=record(tag)
                require(d['buffer']!=d['disk'],'input not applied')
                return d
            def external(tag):
                check();raw=doc.read_bytes().replace(b'END-CODE',b'EXTERNAL-'+tag.encode())
                require(doc.resolve()==doc and b'EXTERNAL-' in raw,'sentinel')
                doc.write_bytes(raw)
                return time.time_ns()/1e6
            initial=record('start')
            mode=(vault/'mode.txt').read_text().strip()
            data.update(pid=pid,created=born,hwnd=h,mode=mode,group=suite)
            if mode in ('sizing','govern','dense','feedback','image-panel','sidebar'):
                interaction_errors=initial['errors']
                def show(action,delay=.3,shot=True):
                    issue(action+str(len(log)),action);time.sleep(delay)
                    row=record(action[3:],shot)
                    require(not row['ui']['failure'],row['ui']['failure'])
                    require(row['errors']==interaction_errors and row['buffer']==initial['buffer'] and row['disk']==initial['disk'],'unexpected edit or error '+action)
                    return row['ui']
                if mode=='sidebar':
                    original=initial['ui']['editorLeft']
                    require(original>100,'sidebar not initially visible')
                    keys(c.VK_CONTROL,c.VK_SHIFT,ord('L'))
                    hidden=record('sidebar-hidden',True)
                    require(hidden['ui']['editorLeft']<30,'sidebar did not close')
                    try:
                        issue('panel','ux-hub');time.sleep(.6)
                        panel=record('panel',True)
                        require(panel['hub'] and not panel['ui']['failure'],'panel did not open')
                        issue('dismiss','ux-hub-close');time.sleep(.4)
                    finally:
                        keys(c.VK_CONTROL,c.VK_SHIFT,ord('L'))
                    back=record('sidebar-restored',True)
                    require(abs(back['ui']['editorLeft']-original)<2 and not back['hub'],'sidebar not restored')
                    require(all(r['buffer']==initial['buffer'] and r['disk']==initial['disk'] for r in [hidden,panel,back]),'sidebar changed source')
                    return data
                if mode=='image-panel':
                    show('ux-hub',.6,False)
                    require(show('ux-images')['imageRefs']==1,'missing image list')
                    require(max(show('ux-image-end')['imageEnd'])<=1,'last action clipped')
                    require(not show('ux-hub-close',.25,False)['imageRefs'],'retained image references')
                    return data
                if mode=='dense':
                    require(show('ux-tip',.62)['icHints']==1,'tooltip missing')
                    require(not show('ux-off',.15,False)['icHints'],'tooltip orphan')
                    require(show('ux-menu')['menu']==1,'caption menu missing')
                    require(not show('ux-menu-close',.2,False)['menu'],'menu orphan')
                    show('ux-hub',.6)
                    require(show('ux-images')['imageRefs']==1,'reference panel missing')
                    require(not show('ux-hub-close',.25,False)['imageRefs'],'image lease retained')
                if mode in ('govern','dense'):
                    show('ux-heading',.65)
                    require(show('ux-name',.2,False)['dialogs']==1,'missing name input')
                    v=show('ux-invalid');require(v['composed'] and v['problem'] and v['dialogs']==1,'invalid name accepted')
                    require(not show('ux-dialog-esc',.2,False)['dialogs'],'input stayed open')
                    for action in ('ux-ordinary','ux-danger'):
                        v=show(action);require(v['dialogs']==1 and 'danger' not in v['focus'],'unsafe dialog focus')
                        require(not show('ux-dialog-esc',.2,False)['dialogs'],'confirmation stayed open')
                    show('ux-image-setup',.55);show('ux-end-settings',.3,False)
                gui.ShowWindow(h,c.SW_RESTORE);gui.MoveWindow(h,50,42,round(650*initial['screen'][2]),round(610*initial['screen'][2]),True);time.sleep(.4)
                resized=record('resized')
                issue('dark-chrome','dark');time.sleep(.6)
                themed=record('theme-change')
                data['layoutErrors']=[initial['errors'],resized['errors'],themed['errors']]
                if mode=='sizing':return data
                interaction_errors=themed['errors']
                require(show('ux-inject')['issues']==1,'duplicate issue')
                require(show('ux-details')['openDetails']==1,'technical details missing')
                require(show('ux-jobs',.5)['rows']==5,'lost a task')
                require(show('ux-expand')['rows']==5 and show('ux-results')['rows']==4,'terminal state')
                require(not show('ux-clear',.2,False)['rows'],'dismissal left rows')
                issue('light-chrome','light');issue('newsprint','ux-custom');time.sleep(.6)
                custom=record('newsprint');data['layoutErrors'].append(custom['errors']);interaction_errors=custom['errors']
                show('ux-hub',.65)
                show('ux-hub-close',.2,False)
                check();keys(c.VK_CONTROL,191);time.sleep(.6)
                source=record('source',True);require('typora-sourceview-on' in source['body'] and not source['ui']['icHints'],'source mode')
                require(gui.IsWindowEnabled(h) and gui.GetForegroundWindow()==h and owned(),'lost foreground')
                keys(c.VK_CONTROL,191);time.sleep(.65)
                final=record('rendered');require(final['disk']==initial['disk'] and final['buffer']==initial['buffer'] and not final['ui']['dialogs'],'render return')
                data['layoutErrors'].extend([source['errors'],final['errors']])
                require(all(error=='ResizeObserver loop limit exceeded' for sample in data['layoutErrors'] for error in sample),'unexpected host error')
                return data
            if mode=='stale':
                original=input_space('first-edit')
                issue('plan','ux-prepare-stale')
                ready=record('prepared')
                require(ready.get('verdict')=='prepared' and ready['buffer']==original['buffer'],'comparison not prepared')
                edited=input_space('newer-edit')
                require(edited['buffer']!=ready['buffer'] and edited['disk']==initial['disk'],'new edit missing')
                issue('apply','ux-apply-stale')
                refused=record('refused',True)
                require(refused.get('verdict')=='STALE_SOURCE' and refused['buffer']==edited['buffer'] and
                        refused['disk']==initial['disk'] and not refused['ui']['failure'],'stale comparison wrote')
                return data
            if mode=='measure':
                data.update(windowMs=window_ms,openMs=open_ms,initReceiptMs=round((receipt.stat().st_mtime-start)*1000) if enabled else None)
                def resource(label,shot=False):
                    row=record(label,shot)
                    group=[owner,*owner.children(recursive=True)]
                    row['cost']=dict(cpuMs=0,readBytes=0,private=0,rss=0)
                    for task in group:
                        try:
                            cpu=task.cpu_times(); mem=task.memory_info();io=task.io_counters()
                            row['cost']['cpuMs']+=round((cpu.user+cpu.system)*1000)
                            row['cost']['readBytes']+=io.read_bytes
                            row['cost']['private']+=mem.private;row['cost']['rss']+=mem.rss
                        except psutil.NoSuchProcess:pass
                    (vault/'cost.json').write_text(json.dumps(log,ensure_ascii=False,indent=1),encoding='utf8')
                    return row
                before=resource('ready');time.sleep(2);idle=resource('idle',True)
                require(idle['buffer']==before['buffer'] and idle['disk']==before['disk'],'unstable idle')
                if enabled:
                    issue('open-hub','ux-hub');time.sleep(.6);hub=resource('hub',True)
                    require(hub['hub'],'document hub missing')
                    issue('images','manager');time.sleep(.45);require(resource('images',True)['ui']['selected']=='images','image tab missing')
                    issue('close-hub','ux-hub-close');time.sleep(.4);resource('closed-hub')
                    issue('versions','ux-versions');time.sleep(.3);compare=resource('versions',True)
                    require(compare['columns']==2 and compare['panels']==1,'comparison missing')
                    issue('dismiss','ux-dismiss');time.sleep(.3);resource('closed-versions')
                    issue('jobs','ux-jobs');time.sleep(.6);resource('simulated-jobs',True)
                    issue('results','ux-results');time.sleep(.35);resource('simulated-results',True)
                    issue('release','unload');time.sleep(.7);end=resource('unloaded',True)
                    require(not end['loaded'] and not end['panels'] and not end['cards'] and not end['ui']['rows'] and
                            not end['ui']['leftovers'] and not end['ui']['registered'] and not end['ui']['activeTasks'],'unload residue')
                else:end=idle
                require(end['buffer']==idle['buffer'] and end['disk']==idle['disk'] and end['errors']==idle['errors'],'new error or edit')
                return data
            if mode in ('close','switch'):
                require(all(e=='ResizeObserver loop limit exceeded' for e in initial['errors']),'unexpected initial host error')
                if mode=='close':
                    typed=input_space('ordinary-edit');keys(c.VK_CONTROL,ord('S'));saved=record('ordinary-save')
                    require(saved['buffer']==saved['disk']==typed['buffer'],'save mismatch')
                    more=input_space('competition');data['externalSave']=external('save');keys(c.VK_CONTROL,ord('S'))
                    written=record('after-save',True)
                    require(written['buffer']==written['disk']==more['buffer'],'unexpected native result')
                dirty=input_space('unfinished')
                data['external']=external(mode)
                time.sleep(.14);check()
                if mode=='close':gui.PostMessage(h,c.WM_CLOSE,0,0)
                else:command.write_text(json.dumps(dict(id='requested-switch',action='ux-switch')),encoding='utf8')
                data['request']=time.time_ns()/1e6
                time.sleep(.42);record('first',True)
                time.sleep(1.45);last=record('overlap',True)
                require(last['errors']==initial['errors'],'new host error')
                if mode=='switch':require(last['file']=='Second.md' and last['cards']==0,'switch failed or stale card')
                elif last.get('resources'):
                    require(last['modal'] and 'modal-open' in last['body'] and not last['card'] and not last['panel'] and
                            last['parts']['disk']['sha']==last['disk'] and last['parts']['local']['sha']==dirty['buffer'],'modal protection')
                else:require(last['disk']!=dirty['buffer'] and last['buffer']==dirty['buffer'],'fixture unexpectedly saved')
                return data
            if mode in ('external','visual','night','fault','restart','restore','busy','late','hub'):
                if mode=='night':
                    gui.ShowWindow(h,c.SW_RESTORE);gui.MoveWindow(h,55,40,760,770,True);time.sleep(.35)
                    issue('night-theme','dark');time.sleep(.4)
                if mode=='restart' and reopen:
                    row=record('restart',True)
                    saved=json.loads((vault/'interaction.json').read_bytes())[-1]
                    require(row['warning'] and row['status'] in ('recoverable','overwritten') and row['parts']==saved['parts'] and
                            row['record']==saved['record'] and row['disk']==row['buffer']==saved['parts']['local']['sha'] and
                            row['parts']['disk']['sha']!=row['disk'] and row['resources']['captures']==0,'restart not protected')
                    issue('open-history','ux-compare');issue('show-history','ux-preview')
                    panel=record('history-diff',True)
                    require(panel['panels']==1 and panel['columns']==2 and panel['changes'] and not panel['cards'],'no recovery diff')
                    issue('close-history','ux-dismiss')
                    closed=record('closed')
                    require(not closed['panels'] and not closed['cards'] and closed['warning'],'dismissal changed protection')
                    issue('restore','ux-restore')
                    pending=record('restart-pending')
                    require(pending['status']=='pending-save' and pending['buffer']==row['parts']['disk']['sha'],'restored buffer')
                    keys(c.VK_CONTROL,ord('S'));final=record('restart-saved',True)
                    require(not final['warning'] and final['disk']==pending['buffer']==final['buffer'],'restart recovery mismatch')
                    return data
                if mode=='busy':
                    issue('inject','ux-busy');record('injected-protecting',True);return data
                baseline=record('layout')
                require(all(e=='ResizeObserver loop limit exceeded' for e in baseline['errors']),'unexpected startup error')
                if mode!='external':input_space('dirty')
                if mode=='fault':issue('inject','ux-failure')
                data['external']=external(mode)
                if mode=='late':
                    time.sleep(1)
                    late=record('late',True)
                    require(late['warning'] and late['parts']['disk']['sha']==late['disk'] and late['parts']['local']['sha']==late['buffer'],'late capture')
                    if late['modal'] or not late['enabled'] or gui.GetForegroundWindow()!=h:
                        data['noInputAfterExternal']=True
                        return data
                    # A modal may have opened between the observer and the final OS check. Never send input then.
                    try:keys(c.VK_CONTROL,ord('S'))
                    except RuntimeError:
                        if not owned() or (gui.IsWindowEnabled(h) and gui.GetForegroundWindow()==h):raise
                        data['noInputAfterExternal']=True
                        record('blocked-late',True)
                        return data
                    saved=record('late-saved',True)
                    require(saved['buffer']==saved['disk']==late['buffer'] and saved['status']=='overwritten','late outcome')
                    return data
                if mode in ('restore','restart','hub'):
                    if mode=='hub':
                        wait(lambda:(d:=current()) and d['ux']['cards']==1,2)
                        time.sleep(.09);record('protected',True)
                    keys(c.VK_CONTROL,ord('S'))
                    row=record('saved',True)
                    require(row['status']=='overwritten' and row['buffer']==row['disk'],'overwrite not observed')
                    if mode=='restart':return data
                    if mode=='hub':
                        issue('hub','ux-hub');time.sleep(.58);opened=record('hub-open',True)
                        require(opened['hub'] and opened['visibility']=='hidden','notice did not yield to hub')
                        issue('hub-close','ux-hub-close');time.sleep(.32);closed=record('hub-closed',True)
                        require(not closed['hub'] and closed['visibility']=='visible' and closed['record']==row['record'],'card not restored')
                        issue('long','ux-long');time.sleep(.24);long=record('injected-labels',True)
                        require(long['overflow']<=0 and long['cards']==1 and long['buffer']==long['disk']==row['buffer'] and
                                long['resources']['captures']==row['resources']['captures'],'label overflow or unexpected write')
                        return data
                    issue('restore','ux-restore')
                    pending=record('restore-pending')
                    require(pending['status']=='pending-save' and pending['buffer']==row['parts']['disk']['sha'],'restored buffer')
                    keys(c.VK_CONTROL,ord('S'))
                    final=record('restored',True)
                    require(not final['warning'] and final['disk']==pending['buffer']==final['buffer'],'not restored')
                    return data
                wait(lambda:(d:=current()) and d['ux']['cards']==1,3)
                row=record('notice',True)
                require(row['cards']==1 and row['panels']==0 and row['card'][2]<=300 and row['errors']==baseline['errors'],'notification')
                if mode in ('visual','night') and gui.IsWindowEnabled(h):
                    issue('compare','ux-compare')
                    panel=record('comparison',True)
                    require(panel['panels']==1 and panel['panel'] and panel['columns']==2 and panel['changes'] and not panel['cards'],'comparison not visible')
                time.sleep(1.3)
                record('native',True)
                return data
            raise RuntimeError('unknown UX scenario')
        if suite.startswith('content-fold-protect'):
            samples=[]
            def sample(label,action='snapshot'):
                require(owned() and target()==h and current(),'fixture changed')
                command.write_text(json.dumps(dict(id=label,action=action)),encoding='utf8')
                state=wait(lambda: d if (d:=current()) and (f:=d.get('foldState')) and f.get('ack')==label and
                           (action!='switch' or f.get('switched')) else None,16)
                require(owned() and state['path']==str(doc) and not state['errors'],'observer error or wrong document')
                proof=state['foldState']['proof']
                require(proof and not proof.get('failure') and proof['isolated'],'sample: '+str((proof or {}).get('failure','home')))
                memory=[p.memory_info() for p in [owner,*owner.children(recursive=True)] if p.is_running()]
                record=dict(proof,label=label,buffer=state['bufferSha256'],loaded=state['loaded'],disk=hashlib.sha256(doc.read_bytes()).hexdigest(),
                            private=sum(m.private for m in memory),rss=sum(m.rss for m in memory))
                samples.append(record)
                (vault/('reopen-samples.json' if reopen else 'samples.json')).write_text(json.dumps(samples,indent=1))
                return record
            data.update(pid=pid,created=born,hwnd=h,windowMs=window_ms,openMs=open_ms,home=test_home.name)
            initial=sample('initial')
            require(initial['loaded'] and data['normalizedBufferMatchesDisk'],'initial buffer')
            if suite=='content-fold-protect-perf':
                time.sleep(1.5)
                sample('idle')
                for i in range(3):
                    activate_fixture()
                    sample('caret'+str(i),'edit-code')
                    for n in range(4):
                        check()
                        api.keybd_event(c.VK_SPACE,api.MapVirtualKey(c.VK_SPACE,0),0,0)
                        api.keybd_event(c.VK_SPACE,api.MapVirtualKey(c.VK_SPACE,0),2,0)
                        time.sleep(.22)
                    typed=sample('typed'+str(i))
                    require(typed['buffer']!=initial['buffer'] and typed['disk']==initial['disk'],'input')
                    keys(c.VK_CONTROL,ord('Z'))
                    undo=sample('undo'+str(i))
                    require(undo['buffer']==initial['buffer'],'undo')
                    sample('switch'+str(i),'switch')
                    time.sleep(.8)
                    back=sample('back'+str(i))
                    require(back['buffer']==initial['buffer'] and back['gen']>initial['gen'],'switch')
                sample('disable','unload')
                time.sleep(.8)
                retired=sample('retired','retired')
                require(retired['disposed'] and not retired['loaded'] and retired['refusal']!='written','disposal')
                return data
            if suite=='content-fold-protect':
                require(initial.get('protection'),'protection missing')
                if reopen:
                    previous=json.loads((vault/'race.json').read_bytes())[-1]
                    audit=sample('restart','protect-audit')
                    require(audit['protection']['warning'] and any(not row['resolved'] and row['parts'].get('disk')==previous['external'] for row in audit['records']),'missing on restart')
                    result=sample('restore','protect-restore')
                    require(result['buffer']==previous['external'] and result['disk']==previous['final'],'restoration')
                    if result['outcome']=='pending-save':keys(c.VK_CONTROL,ord('S'))
                    check_result=sample('restored','protect-audit')
                    require(check_result['disk']==previous['external'],'restored bytes')
                    data['restored']=check_result['disk']
                    return data
                races=[]
                for n,delay in enumerate([0,10,50,100,250,500,1000]):
                    tag=str(delay)+'ms'
                    activate_fixture()
                    sample(tag+'-focus','edit-code')
                    keys(c.VK_SPACE)
                    typed=sample(tag+'-local')
                    require(typed['buffer']!=typed['disk'] and not typed['protection']['warning'],'dirty local')
                    external=doc.read_bytes().replace(b'END-CODE',b'END-REMOTE-'+str(n).encode())
                    digest=hashlib.sha256(external).hexdigest()
                    require(digest!=typed['disk'] and doc.resolve()==doc,'external sentinel')
                    check()
                    doc.write_bytes(external)
                    written=time.time_ns()/1e6
                    if delay: time.sleep(delay/1000)
                    if not gui.IsWindowEnabled(h) or gui.GetForegroundWindow()!=h:
                        data['blockedByHostInteraction']=tag
                        (vault/'native-block.json').write_text(json.dumps(dict(ms=delay,external=digest,local=typed['buffer'])))
                        break
                    prompt=check_reload(tag)
                    check()
                    pressed=time.time_ns()/1e6
                    for key in (c.VK_CONTROL,ord('S')):api.keybd_event(key,api.MapVirtualKey(key,0),0,0)
                    for key in (ord('S'),c.VK_CONTROL):api.keybd_event(key,api.MapVirtualKey(key,0),2,0)
                    deadline=time.monotonic()+3
                    changed=None
                    while time.monotonic()<deadline:
                        if doc.read_bytes()!=external:
                            changed=time.time_ns()/1e6
                            break
                        time.sleep(.003)
                    time.sleep(.6)
                    audit=sample(tag+'-saved','protect-audit')
                    trace=audit['protection']['trace']
                    captured=[r for r in audit['records'] if r['parts'].get('disk')==digest]
                    recoverable=any(r['parts'].get('local')==typed['buffer'] for r in audit['records'])
                    row=dict(ms=delay,nativePrompt=prompt,written=written,key=pressed,actualMs=round(pressed-written,3),firstDiskChange=changed,
                             final=audit['disk'],local=typed['buffer'],external=digest,trace=trace,captured=bool(captured),
                             localSnapshot=recoverable,localAvailable=recoverable or audit['disk']==typed['buffer'],
                             detected=audit['protection']['warning'],lost=not captured and audit['disk']!=digest,
                             confirmed=audit['disk'] in (digest,typed['buffer']) and audit['buffer']==typed['buffer'])
                    races.append(row)
                    (vault/'race.json').write_text(json.dumps(races,indent=1))
                    if n==0 and row['detected']:
                        compare=sample('compare','protect-compare')
                        require(compare['protection']['columns']==2,'compare')
                        check();ImageGrab.grab(gui.GetWindowRect(h),all_screens=True).save(vault/'compare.png')
                        require(sample('dismiss','protect-dismiss')['protection']['columns']==0,'dismiss')
                        refusal=sample('refused','protect-refuse')
                        require(refusal['refusal']=='SOURCE_DISK_CONFLICT' and refusal['buffer']==typed['buffer'],'ordinary write')
                    if n!=6 and row['detected']:
                        outcome=sample(tag+'-settle','protect-keep')
                        if outcome['outcome']=='pending-save':keys(c.VK_CONTROL,ord('S'))
                        done=sample(tag+'-done')
                        require(not done['protection']['warning'] and done['disk']==typed['buffer'],'resolution')
                data['raceCount']=len(races)
                return data
            if suite in ('content-fold-protect-files','content-fold-protect-large'):
                import win32file
                from threading import Thread, Event
                def digest(raw):return hashlib.sha256(raw).hexdigest()
                require(not initial['protection']['warning'] and initial['protection']['resources']['handles']==1,'no monitor')
                activate_fixture()
                sample('caret','edit-code')
                keys(c.VK_SPACE)
                typed=sample('typed')
                keys(c.VK_CONTROL,ord('Z'))
                require(sample('undo')['buffer']==initial['buffer'],'undo')
                keys(c.VK_CONTROL,ord('Y'))
                require(sample('redo')['buffer']==typed['buffer'],'redo')
                keys(c.VK_CONTROL,ord('S'))
                saved=sample('save','protect-audit')
                require(not saved['records'] and not saved['protection']['warning'] and saved['buffer']==saved['disk']==typed['buffer'],'ordinary save')
                startBytes=doc.read_bytes()
                external=startBytes.replace(b'END-CODE',b'END-OUTSIDE')
                require(external!=startBytes and doc.resolve()==doc,'owned changes')
                if suite=='content-fold-protect-large':
                    # Keep the initial editor buffer loadable: stress the outside change, not the host's file-open limit.
                    external+=b'\n\n```text\ndata:image/png;base64,'+b'A'*(2*1024*1024)+b'\n```\n'
                    stop=Event();stats=[]
                    def monitor():
                        while not stop.wait(.04):
                            try:
                                mem=[p.memory_info() for p in [owner,*owner.children(recursive=True)] if p.is_running()]
                                stats.append([time.time(),sum(m.private for m in mem),sum(m.rss for m in mem)])
                            except psutil.Error:pass
                    thread=Thread(target=monitor,daemon=True);thread.start()
                    try:
                        check();doc.write_bytes(external)
                        result=sample('large-diff','protect-compare')
                        if not result['records']:result=sample('large-complete','protect-compare')
                        require(any(x['parts'].get('disk')==digest(external) for x in result['records']),'large disk')
                        require(result['protection']['columns']==2,'large diff not opened')
                        closed=sample('large-closed','protect-dismiss')
                        require(not closed['protection']['columns'] and closed['protection']['warning'],'large dismissal')
                    finally:
                        stop.set();thread.join(2)
                        (vault/'peak.json').write_text(json.dumps(stats))
                    data['nativePromptAfterCapture']=not gui.IsWindowEnabled(h)
                    return data
                check();doc.write_bytes(external)
                time.sleep(.14)
                clean=sample('clean','protect-compare')
                require(clean['protection']['status']=='external' and clean['protection']['columns']==2,'clean change')
                sample('copies','protect-copies')
                wait(lambda:len(list((vault/'out').glob('InkChapter-*.md')))==2,4)
                require({digest(f.read_bytes()) for f in (vault/'out').glob('InkChapter-*.md')}=={digest(external),digest(startBytes)},'both copies')
                sample('later','protect-dismiss')
                loaded=sample('loaded','protect-disk')
                require(loaded['buffer']==loaded['disk']==digest(external) and not loaded['protection']['warning'],'load external')
                activate_fixture();sample('new-caret','edit-code');keys(c.VK_SPACE)
                local=sample('changed')
                check();doc.write_bytes(startBytes)
                time.sleep(.15)
                staged=sample('plan','protect-stage')
                require(staged['protection']['warning'],'stage conflict')
                more=[]
                for k in range(3):
                    check();raw=startBytes+b'\nchanged-'+str(k).encode()+b'\n';more.append(digest(raw))
                    if k==2:
                        temp=vault/'replacement.tmp'
                        with temp.open('xb') as f:f.write(raw)
                        temp.replace(doc)
                    else:doc.write_bytes(raw)
                    time.sleep(.13)
                stale=sample('stale','protect-stale')
                require(stale.get('rejected') and stale['buffer']==local['buffer'] and stale['disk']==more[-1],'stale plan')
                check_reload('atomic')
                check();moved=vault/'moved.md';doc.rename(moved)
                try:time.sleep(.23)
                finally:
                    require(not doc.exists(),'unexpected recreation');moved.rename(doc)
                time.sleep(.16);sample('renamed','protect-audit')
                check_reload('rename')
                check();doc.unlink()
                try:time.sleep(.22)
                finally:
                    with doc.open('xb') as f:f.write(startBytes+b'\nrecreated\n')
                time.sleep(.16);sample('recreated','protect-audit')
                check_reload('recreated')
                check();lock=win32file.CreateFile(str(doc),c.GENERIC_READ,0,None,c.OPEN_EXISTING,0,None)
                try:
                    command.write_text(json.dumps(dict(id='locked',action='protect-read')),encoding='utf8')
                    wait(lambda: (d:=current()) and (d.get('foldState') or {}).get('ack')=='locked',2)
                    locked=current()['foldState']['proof']['protection']
                    require(locked['status']=='unknown' and locked['warning'],'unreadable')
                    data['locked']=locked
                finally:lock.Close()
                check_reload('locked')
                time.sleep(.12);audit=sample('files','protect-audit')
                require(set(more)<={x['parts'].get('disk') for x in audit['records']},'missed update')
                require(audit['buffer']==local['buffer'] and audit['protection']['warning'],'local unexpected')
                check_reload('end')
                return data
            raise RuntimeError('no scenario')
        if suite=='content-fold-reload':
            require(data['normalizedBufferMatchesDisk'] and doc.read_bytes()==source_before,'reload modified fixture')
            data.update(pid=pid,hwnd=h,title=gui.GetWindowText(h),created=born)
            return data
        if suite=='content-fold-resize-control':
            require(not data['loaded'] and not (config/'plugins/dist').exists() and not receipt.exists(),'unexpected plugin')
            if (vault/'narrow.txt').is_file():
                gui.ShowWindow(h,c.SW_RESTORE)
                gui.MoveWindow(h,100,65,950,760,True)
                time.sleep(2)
                check()
                data=wait(current,3)
            require(data['resizeLog']['events'] and data['normalizedBufferMatchesDisk'] and doc.read_bytes()==source_before,'no control sample')
            return data
        if suite=='content-fold-native':
            require(not data['loaded'] and not (config/'plugins/dist').exists() and not receipt.exists(),'unexpected plugin')
            check()
            if (vault/'portable.json').is_file():
                expected=json.loads((vault/'portable.json').read_bytes())
                require(expected['source']==hashlib.sha256(source_before).hexdigest() and data['normalizedBufferMatchesDisk'],'portable source')
                require(len(data['images'])==len(expected['assets']) and all(i[0] and i[1] for i in data['images']),'missing portable images')
                for name,digest in expected['assets'].items():
                    item=vault/'assets'/name
                    require(item.resolve()==item and item.parent==vault/'assets' and hashlib.sha256(item.read_bytes()).hexdigest()==digest,'portable asset mismatch')
                require(b'https://' not in source_before and b'http://' not in source_before and doc.read_bytes()==source_before,'network dependency')
                data.update(portable=expected,networkRules=launch_args[:-1],pid=pid,hwnd=h)
                return data
            if b'\r' in source_before and b'\n' not in source_before:
                require(doc.read_bytes()==source_before,'source changed before native control')
                keys(c.VK_CONTROL,ord('S'))
                time.sleep(2.8)
                data.update(pid=pid,hwnd=h,initialSha=hashlib.sha256(source_before).hexdigest(),
                            initialBuffer=data['bufferSha256'],postSaveBuffer=current()['bufferSha256'],
                            postSaveSha=hashlib.sha256(doc.read_bytes()).hexdigest(),loadedAfter=current()['loaded'])
                return data
            require(doc.read_bytes()==source_before and current()['normalizedBufferMatchesDisk'],'initial content')
            external=source_before.replace(b'END-MIX',b'END-EXTERNAL')
            require(external!=source_before,'sentinel')
            doc.write_bytes(external)
            keys(c.VK_CONTROL,ord('S'))
            time.sleep(2.8)
            after=doc.read_bytes()
            (vault/'after-conflict.md').write_bytes(after)
            data.update(pid=pid,hwnd=h,sourceSha=hashlib.sha256(source_before).hexdigest(),
                        externalPreserved=b'END-EXTERNAL' in after,restoredOriginal=after==source_before,
                        postSaveErrors=current()['errors'],loadedAfter=current()['loaded'])
            return data
        if not reopen and suite not in fold_suites and (not enabled or not (vault/'fixture.json').exists()):
            if not enabled:
                keys(17,191)
                keys(17,191)
            keys(17,83)
            time.sleep(2)
            check()
        if suite in fold_suites:
            steps = data['steps'] = {}
            def observe(label, action='snapshot', changed=False):
                activate_fixture()
                command.write_text(json.dumps(dict(id=label, action=action)),encoding='utf8')
                wait(lambda: (f:=(current() or {}).get('foldState') or {}).get('ack')==label and
                     (action!='switch' or f.get('switched')),12 if action=='switch' else 6)
                time.sleep(.65)
                state = current()
                require(owned() and state and gui.GetForegroundWindow()==h,'fixture changed')
                facts = steps[label] = state['foldState']
                facts.update(buffer=state['bufferSha256'],loaded=state['loaded'],errors=state['errors'])
                (vault/'steps.json').write_text(json.dumps(steps,ensure_ascii=False,indent=2),encoding='utf8')
                ImageGrab.grab(gui.GetWindowRect(h),all_screens=True).save(vault/(label+'.png'))
                if not changed:
                    require(state['normalizedBufferMatchesDisk'] and doc.read_bytes()==source_before, 'source changed: '+label)
                require(not facts['forbidden'], 'non-code fold controls: '+label)
                return facts
            expanded = observe('reopened' if reopen else 'expanded',changed=suite=='content-fold-markers')
            long, short = expanded['fences'][:2]
            if enabled:
                require(long['eligible'] and not short['eligible'] and len(long['bars'])==1,'fence eligibility or language bar')
            require(all(expanded['images']) and expanded['rows']==(136 if suite in ('content-fold-publication','content-fold-png-guard') else 16) and expanded['formula'], 'non-code content')
            def click_fixture(rect, twice=False):
                check()
                width,height,scale = current()['foldState']['viewport']
                _,_,right,bottom = gui.GetClientRect(h)
                x = (right-width*scale)/2 + scale*(rect[0]+rect[2]/2)
                y = bottom-height*scale + scale*(rect[1]+rect[3]/2)
                if suite in ('content-fold-image-write','content-fold-image-ime') and rect[3]>200:
                    top_edge=max(32,rect[1]);bottom_edge=min(height-34,rect[1]+rect[3])
                    require(bottom_edge-top_edge>20,'no visible section of test image')
                    y=bottom-height*scale+scale*(top_edge+bottom_edge)/2
                point = gui.ClientToScreen(h,(round(x),round(y)))
                require(gui.GetAncestor(gui.WindowFromPoint(point),2)==h,'obscured fixture')
                if suite=='content-fold-image-write' and (vault/'dom-input.txt').is_file():
                    # Explicit synthetic input, only on the isolated image and its hit-tested buttons.
                    check()
                    observe('dom-'+str(len(steps)),'fixture-image:'+str(rect[0]+rect[2]/2)+','+str(rect[1]+rect[3]/2),True)
                    return
                api.SetCursorPos(point)
                time.sleep(.45)
                for _ in range(2 if twice else 1):
                    check()
                    require(gui.GetCursorPos()==point and gui.GetAncestor(gui.WindowFromPoint(point),2)==h,'fixture lost pointer '+str((gui.GetCursorPos(),point)))
                    api.mouse_event(c.MOUSEEVENTF_LEFTDOWN,0,0)
                    api.mouse_event(c.MOUSEEVENTF_LEFTUP,0,0)
                    time.sleep(.06)
                time.sleep(.55)
            def press(name):
                button=current()['foldState']['controls'][name]
                require(button['hit'], 'unreachable '+name)
                click_fixture(button['box'])
            if suite=='content-fold-ui':
                import win32clipboard as clipboard
                source=source_before.decode('utf8').replace('\r\n','\n').split('```',2)[1].split('\n',1)[1].rstrip('\n')
                def verify_copy(label):
                    old=ctypes.windll.user32.GetClipboardSequenceNumber()
                    press('copy-code')
                    wait(lambda: ctypes.windll.user32.GetClipboardSequenceNumber()!=old,3)
                    clipboard.OpenClipboard()
                    try:
                        text=clipboard.GetClipboardData(c.CF_UNICODETEXT).replace('\r\n','\n')
                    finally:
                        clipboard.CloseClipboard()
                    require(text.rstrip('\n')==source,'incomplete copy')
                    data[label]=dict(lines=len(text.splitlines()),hash=hashlib.sha256(text.encode()).hexdigest())
                verify_copy('copyExpanded')
                press('toggle-fold')
                folded=observe('folded')
                require(folded['fences'][0]['preview']=='10' and all(folded['controls'][name]['expanded']=='false'
                    for name in ('toggle-fold','toggle-fold-bottom')), 'top fold')
                verify_copy('copyFolded')
                press('toggle-fold-bottom')
                require(not observe('restored')['fences'][0]['folded'], 'bottom expansion')
                observe('bottom','[data-action="toggle-fold-bottom"]')
                press('toggle-fold-bottom')
                require(observe('bottom-folded','[data-action="toggle-fold"]')['fences'][0]['folded'],'bottom fold')
                press('toggle-fold')
                require(not observe('top-restored')['fences'][0]['folded'],'top expansion')
                observe('preview','fold')
                gui.ShowWindow(h,c.SW_RESTORE)
                gui.MoveWindow(h,100,65,950,700,True)
                time.sleep(.8)
                dark=observe('night','dark')
                require(dark['background']!=expanded['background'] and all(b['hit'] for b in dark['controls'].values()),'dark narrow controls')
                observe('light','light')
                require(not observe('batch-unfold','unfold')['fences'][0]['folded'],'batch expansion')
            if suite=='content-fold-edit':
                observe('folded','fold')
                ready = observe('caret','edit-code')
                require(ready['fences'][0]['folded'] and ready['editingCode'], 'no native folded code caret')
                keys(c.VK_SPACE)
                edited=observe('typed',changed=True)
                require(not edited['fences'][0]['folded'] and edited['buffer']!=ready['buffer'], 'edit did not expand')
                keys(c.VK_CONTROL,ord('Z'))
                restored=observe('undo')
                require(restored['buffer']==expanded['buffer'], 'native undo')
                table=observe('table','td')
                click_fixture(table['table'])
                cell=observe('table-active')
                math=observe('math','.md-math-block')
                click_fixture(math['formula'],True)
                require(observe('math-active')['mathEdit'], 'native math editor')
                keys(c.VK_ESCAPE)
                observe('after-edit')
                require(cell.get('cell') or cell['cellActive'], 'native table focus')
            if suite.startswith('content-fold-image-'):
                def snap(label, action='snapshot', changed=False):
                    state=observe(label,action,changed)
                    ui=state['imageUI']
                    require(ui['count']<=1 and not ui['inWrite'] and not set(state['errors'])-{'ResizeObserver loop limit exceeded'}, 'UI isolation or exception: '+label)
                    for rect in (ui['bar'],ui['panel'],ui['menu']):
                        if rect:
                            x,y,w,t=rect
                            require(x>=0 and y>=0 and x+w<=state['viewport'][0]+1 and y+t<=state['viewport'][1]+1, 'outside viewport: '+label)
                    return ui
                def pick(ui,name):
                    require(name in ui['actions'],'missing image action: '+name)
                    click_fixture(ui['actions'][name])
                def select(label,i=0,changed=False):
                    ui=snap(label+'-clean','.md-image img',changed)
                    click_fixture(ui['pics'][i]['rect'])
                    return snap(label,changed=changed)
                selected=select('selected')
                require(selected['count']==1 and selected['selection']==1,'select one image')
                pick(selected,'显示宽度')
                width=snap('width')
                require(width['panel'] and '50%' in width['actions'],'light width panel')
            if suite in ('content-fold-image-picker','content-fold-image-race'):
                keys(c.VK_ESCAPE)
                pick(selected,'更多图片操作')
                pick(snap('more'),'替换当前图片…')
                panel=snap('replacement')
                def choose(label,file=None):
                    check()
                    pick(panel,label)
                    def dialog():
                        win=gui.GetForegroundWindow()
                        if not owned() or gui.GetClassName(win)!='#32770' or gui.GetWindowText(win)!='仅替换当前图片引用':
                            return None
                        child=win32process.GetWindowThreadProcessId(win)[1]
                        return win if any(p.pid==child and p.name().lower()=='powershell.exe' and p.create_time()>=born for p in owner.children(recursive=True)) else None
                    win=wait(dialog,7)
                    try:
                        if file is None:
                            require(dialog()==win,'test chooser ownership')
                            gui.PostMessage(win,c.WM_COMMAND,2,0)
                        else:
                            file=file.resolve()
                            require(file.is_file() and file.is_relative_to(vault) and dialog()==win,'test picker path')
                            def filename_field():
                                if dialog()!=win:
                                    return None
                                fields=[]
                                def inspect(w,_):
                                    if gui.GetClassName(w)=='Edit' and gui.IsWindowVisible(w) and gui.IsWindowEnabled(w) and (
                                        gui.GetDlgCtrlID(w) in (1001,1148) or gui.GetClassName(gui.GetParent(w))=='ComboBox'):
                                        fields.append(w)
                                gui.EnumChildWindows(win,inspect,None)
                                return fields[0] if len(fields)==1 else None
                            field=wait(filename_field,5)
                            require(dialog()==win,'test picker changed')
                            gui.SendMessage(field,c.WM_SETTEXT,0,str(file))
                            buf=gui.PyMakeBuffer(4096)
                            n=gui.SendMessage(field,c.WM_GETTEXT,2048,buf)
                            require(bytes(buf)[:2*n].decode('utf-16-le')==str(file) and dialog()==win,'test picker path changed')
                            gui.PostMessage(win,c.WM_COMMAND,1,0)
                        wait(lambda: not gui.IsWindow(win),6)
                    finally:
                        if gui.IsWindow(win) and dialog()==win:
                            gui.PostMessage(win,c.WM_COMMAND,2,0)
                    time.sleep(.5)
                if suite=='content-fold-image-race':
                    second=vault/'Second.md'
                    def files():
                        return {str(f.relative_to(vault)):hashlib.sha256(f.read_bytes()).hexdigest()
                                for f in vault.rglob('*') if f.is_file() and (f.suffix in ('.md','.png') and f.parent==vault/'library' or f in (doc,second,vault/'chart.png',vault/'small.png',vault/'large.png'))}
                    baseline=files()
                    require(baseline['chart.png']!=baseline[str(Path('library/chart.png'))],'identical sentinels')
                    snap('held','race-hold')
                    choose('从图库选择…',vault/'library/chart.png')
                    snap('picked')
                    pending=steps['picked']['proof']
                    require(pending['picker'] and pending['query'] and 'views' not in pending,'no pending picker and library')
                    observe('back','switch')
                    snap('released','race-release')
                    result=snap('settled')
                    late=steps['settled']['proof']
                    require(late['released'] and late['returned']!=pending['generation'] and late['views']==0 and not late['writes'] and
                            not result['panel'] and not result['selection'] and not late.get('error'),'stale lookup or picker')
                    snap('new-query','race-retry')
                    snap('fresh')
                    proof=steps['fresh']['proof']
                    require(proof['fresh'] and not proof.get('error') and files()==baseline and steps['back']['switched']['source'] and
                            second.read_bytes()==source_before.replace(b'END-CODE',b'END-SECOND'),'fresh or sentinel')
                    data['sourceAndTarget']=baseline
                else:
                    choose('选择本地图片…')
                    panel=snap('cancelled')
                    require(panel['inputs']['src'] and panel['pics'][0]['src']=='large.png','cancel changes')
                    choose('从图库选择…',vault/'library/chart.png')
                    selected_file=snap('chosen')
                    pick(selected_file,'确定')
                    result=snap('confirmed',changed=True)
                    require(result['pics'][0]['src']=='chart.png' and result['pics'][1]['src']=='small.png','picker target')
                    keys(c.VK_CONTROL,ord('Z'))
                    snap('picker-undo')
            if suite=='content-fold-image-source':
                keys(c.VK_ESCAPE)
                keys(c.VK_CONTROL,191)
                state=wait(lambda: (s if (s:=current(False)) and s['foldState']['imageUI']['sourceMode'] else None),5)
                require(owned() and gui.GetForegroundWindow()==h and state['normalizedBufferMatchesDisk'],'source ownership')
                ImageGrab.grab(gui.GetWindowRect(h),all_screens=True).save(vault/'source.png')
                data['sourceView']=state['foldState']['imageUI']
                for key in (c.VK_CONTROL,191):
                    api.keybd_event(key,api.MapVirtualKey(key,0),0,0)
                for key in (191,c.VK_CONTROL):
                    api.keybd_event(key,api.MapVirtualKey(key,0),2,0)
                time.sleep(1)
                back=snap('after-source')
                require(not data['sourceView']['visible'] and not back['sourceMode'] and not back['count'],'source mode image residue')
            if suite=='content-fold-image-guard':
                keys(c.VK_ESCAPE)
                click_fixture(selected['hub'],True)
                locked=snap('locked')
                require(not locked['count'],'click outside closes editor')
                click_fixture(locked['pics'][0]['rect'])
                guarded=snap('guarded')
                require(not guarded['grip'],'locked resize handle')
                if '更多图片操作' in guarded['actions']:
                    pick(guarded,'更多图片操作')
                    read_only=snap('read-only')
                    require(not any(k in read_only['actions'] for k in ('编辑图片名称','替换当前图片…','图片边框','内嵌至 Markdown')),'mutations under lock')
                click_fixture(locked['hub'],True)
                unlocked=snap('unlocked')
                click_fixture(unlocked['pics'][0]['rect'])
                live=snap('unlocked-image')
                require(live['grip'],'unlock did not restore resize')
                pick(live,'更多图片操作')
                pick(snap('menu'),'编辑图片名称')
                conflict=snap('conflict')
                require('使用引用名称' in conflict['actions'] and '使用题注' in conflict['actions'],'explicit caption choice')
                pick(conflict,'使用题注')
                resolved=snap('resolved',changed=True)
                require(resolved['pics'][0]['alt']=='来源标题' and resolved['pics'][1]['alt']=='小图','only current name')
                keys(c.VK_CONTROL,ord('Z'))
                original=snap('undo-conflict')
                click_fixture(original['pics'][0]['rect'])
                pick(snap('local-convert'),'更多图片操作')
                pick(snap('convert-menu'),'内嵌至 Markdown')
                wait(lambda: current()['foldState']['imageUI']['inlineHash'],8)
                embedded=snap('embedded',changed=True)
                require(embedded['pics'][0]['alt']=='纵向样图' and len(embedded['inlineHash'])==1,'embed scope')
                keys(c.VK_CONTROL,ord('Z'))
                snap('undo-embed')
            if suite=='content-fold-image-save':
                if reopen:
                    require(selected['labels']=='50%' and '50%' in selected['pics'][0]['style'],'width on reopen')
                    require(selected['pics'][1]['alt']=='同图第二处' and not selected['pics'][1]['style'],'other reference on reopen')
                else:
                    pick(width,'50%')
                    saved=snap('before-save',changed=True)
                    require('50%' in saved['pics'][0]['style'] and not saved['pics'][1]['style'],'independent layout')
                    keys(c.VK_CONTROL,ord('S'))
                    wait(lambda: current() and current()['normalizedBufferMatchesDisk'] and doc.read_bytes()!=source_before,8)
                    state=snap('saved',changed=True)
                    require(state['pics'][1]['alt']=='同图第二处' and not state['pics'][1]['style'],'other reference on save')
            if suite=='content-fold-image-ime':
                keys(c.VK_ESCAPE)
                click_fixture(selected['caption'])
                ui=snap('name')
                require('alt' in ui['inputs'] and ui['focus']=='图片名称（不含编号）','name focus')
                tid=win32process.GetWindowThreadProcessId(h)[0]
                data['inputLanguage']=ctypes.windll.user32.GetKeyboardLayout(tid)&65535
                require(data['inputLanguage']==0x804,'no active Chinese IME in fixture')
                for char in 'ZHONGWEN':
                    check()
                    key=ord(char)
                    api.keybd_event(key,api.MapVirtualKey(key,0),0,0)
                    api.keybd_event(key,api.MapVirtualKey(key,0),2,0)
                    time.sleep(.08)
                pending=snap('ime-pending')
                require(pending['composition'][:1]==[['compositionstart',True]],'trusted composition not active')
                keys(c.VK_SPACE)
                complete=snap('ime-complete')
                require(complete['focus']=='图片名称（不含编号）','lost edit focus')
                keys(c.VK_RETURN)
                done=snap('ime-commit',changed=True)
                require(done['pics'][0]['alt']=='中文' and steps['ime-commit']['buffer']!=expanded['buffer']
                        and not done['panel'] and not done['count'],'actual IME commit')
                keys(c.VK_CONTROL,ord('Z'))
                restored=snap('ime-undo')
                require(restored['pics'][0]['alt']=='纵向样图','IME undo')
                check()
                api.keybd_event(c.VK_MENU,api.MapVirtualKey(c.VK_MENU,0),0,0)
                try:
                    click_fixture(restored['pics'][0]['rect'])
                finally:
                    api.keybd_event(c.VK_MENU,api.MapVirtualKey(c.VK_MENU,0),2,0)
                native=observe('alt-native')
                require(not native['imageUI']['count'] and (native['imageMeta'] or native['imageActive']),'Alt native editor')
            if suite=='content-fold-image-assets':
                import win32clipboard as clipboard
                keys(c.VK_ESCAPE)
                def copy_probe(ui,label,format_id):
                    old=ctypes.windll.user32.GetClipboardSequenceNumber()
                    pick(ui,label)
                    wait(lambda: ctypes.windll.user32.GetClipboardSequenceNumber()!=old and clipboard.IsClipboardFormatAvailable(format_id),5)
                copy_probe(selected,'复制图片',c.CF_DIB)
                pick(selected,'更多图片操作')
                local=snap('local-menu')
                require('打开所在目录' in local['actions'] and '内嵌至 Markdown' in local['actions'],'local menu')
                copy_probe(local,'复制 Markdown 引用',c.CF_UNICODETEXT)
                clipboard.OpenClipboard()
                try:
                    require(clipboard.GetClipboardData(c.CF_UNICODETEXT)=='![纵向样图](large.png)','clipboard reference')
                finally:
                    clipboard.CloseClipboard()
                for i,kind,required in [(2,'library','在图库中查看'),(3,'remote','复制云端链接'),(4,'inline','提取至图库…')]:
                    state=snap(kind+'-before','image-index-'+str(i))
                    click_fixture(state['pics'][i]['rect'])
                    active=snap(kind)
                    pick(active,'更多图片操作')
                    menu=snap(kind+'-menu')
                    require(required in menu['actions'] and '打开所在目录' not in menu['actions'],kind+' menu')
                    pick(menu,'资源信息')
                    panel=snap(kind+'-info')
                    require(panel['panel'] and not panel['disclosure'],kind+' disclosure')
                    keys(c.VK_ESCAPE)
                pick(active,'显示宽度')
                pick(snap('inline-width'),'25%')
                resized=snap('inline-resized',changed=True)
                require(resized['inlineHash']==active['inlineHash'] and resized['inlineHash'] and '25%' in resized['pics'][4]['style'],'inline bytes')
                require(resized['pics'][1]['alt']=='小图' and not resized['pics'][1]['style'],'duplicate isolation')
                keys(c.VK_CONTROL,ord('Z'))
                snap('inline-undo')
            if suite=='content-fold-image-life':
                keys(c.VK_ESCAPE)
                keys(c.VK_ESCAPE)
                info=snap('clean')
                require(not info['count'],'escape')
                for i in [1,0,1,0]:
                    click_fixture(info['pics'][i]['rect'])
                    ui=snap('switch-image-'+str(len(steps)))
                    require(ui['selection']==1 and ui['count']==1,'one active image')
                keys(c.VK_TAB)
                focused=snap('tab')
                require(focused['focus']=='显示宽度','keyboard entry')
                rect=focused['grip']
                check()
                w,t,scale=current()['foldState']['viewport']
                _,_,right,bottom=gui.GetClientRect(h)
                pos=gui.ClientToScreen(h,(round((right-w*scale)/2+scale*(rect[0]+6)),round(bottom-t*scale+scale*(rect[1]+6))))
                require(gui.GetAncestor(gui.WindowFromPoint(pos),2)==h,'obscured handle')
                api.SetCursorPos(pos)
                api.mouse_event(c.MOUSEEVENTF_LEFTDOWN,0,0)
                try:
                    for dx in range(10,81,10):
                        check()
                        point=(pos[0]-dx,pos[1]-dx)
                        require(gui.GetAncestor(gui.WindowFromPoint(point),2)==h,'obscured drag')
                        api.SetCursorPos(point)
                        time.sleep(.04)
                    preview=snap('drag')
                    require(preview['pics'][0]['rect'][2]<info['pics'][0]['rect'][2],'live resizing')
                finally:
                    api.mouse_event(c.MOUSEEVENTF_LEFTUP,0,0)
                resized=snap('resized',changed=True)
                require(abs(resized['pics'][0]['rect'][2]-preview['pics'][0]['rect'][2])<1 and steps['resized']['buffer']!=expanded['buffer'],'one committed resize')
                keys(c.VK_CONTROL,ord('Z'))
                snap('resize-undo')
                select('before-switch')
                command.write_text(json.dumps(dict(id='switch',action='switch')),encoding='utf8')
                wait(lambda: target()==h and (d:=current()) and (d.get('foldState') or {}).get('switched')
                     and d['normalizedBufferMatchesDisk'] and d['bufferSha256']==expanded['buffer'],12)
                back=snap('returned')
                require(not back['count'] and not back['selection'],'cross-document residue')
                again=select('before-unload')
                pick(again,'显示宽度')
                snap('before-dispose','preview-width')
                clean=snap('unloaded','unload')
                require(not steps['unloaded']['loaded'] and not clean['count'] and not clean['selection'] and clean['pics'][0]['rect'][2]==info['pics'][0]['rect'][2], 'dispose residue')
            if suite=='content-fold-image-custom':
                def edit_text(text):
                    keys(c.VK_CONTROL,ord('A'))
                    for char in text:
                        check()
                        key=api.VkKeyScan(char)
                        require(key!=-1 and key>>8==0,'test character')
                        api.keybd_event(key,api.MapVirtualKey(key,0),0,0)
                        api.keybd_event(key,api.MapVirtualKey(key,0),2,0)
                    time.sleep(.35)
                edit_text('42')
                draft=snap('draft')
                require(draft['labels']=='42%' and draft['pics'][0]['rect'][2]<width['pics'][0]['rect'][2], 'live draft')
                keys(c.VK_ESCAPE)
                cancel=snap('cancel')
                require(cancel['pics'][0]['rect']==width['pics'][0]['rect'] and not cancel['panel'],'restore preview')
                pick(cancel,'显示宽度')
                edit_text('42')
                keys(c.VK_RETURN)
                percent=snap('custom-percent',changed=True)
                require('42%' in percent['pics'][0]['style'],'custom percent')
                def again(label):
                    before=snap(label+'-before','img',True)
                    click_fixture(before['pics'][0]['rect'])
                    return snap(label,changed=True)
                sel=again('custom')
                pick(sel,'显示宽度')
                units=snap('units',changed=True)
                pick(units,'px')
                pixels=snap('px',changed=True)
                require(abs(pixels['pics'][0]['rect'][2]-percent['pics'][0]['rect'][2])<1, 'unit drift')
                click_fixture(pixels['inputs']['width'])
                edit_text('310')
                keys(c.VK_RETURN)
                small=snap('pixels',changed=True)
                require(abs(small['pics'][0]['rect'][2]-310)<1,'pixel width')
            if suite=='content-fold-image-name':
                keys(c.VK_ESCAPE)
                def again(label):
                    before=snap(label+'-before','img',True)
                    click_fixture(before['pics'][0]['rect'])
                    return snap(label,changed=True)
                click_fixture(selected['caption'])
                caption=snap('caption',changed=True)
                require('alt' in caption['inputs'],'caption input')
                composing=snap('composing','compose-name')
                require('alt' in composing['inputs'],'composition must not commit')
                snap('composed','end-name')
                keys(c.VK_RETURN)
                named=snap('named',changed=True)
                require(named['pics'][0]['alt']=='中文样图','rename')
                click_fixture(named['caption'])
                pick(snap('edit-name',changed=True),'清除名称')
                cleared=snap('cleared',changed=True)
                require(not cleared['pics'][0]['alt'] and cleared['caption'],'clear name keeps number')
                def more_action(label,name):
                    sel=again(label)
                    pick(sel,'更多图片操作')
                    pick(snap(label+'-menu',changed=True),name)
                    return snap(label+'-result',changed=True)
                border=more_action('border','图片边框')
                require('border' in border['pics'][0]['style'],'border')
                reset=more_action('reset','恢复默认排版')
                require(not reset['pics'][0]['style'] and reset['pics'][0]['src']=='large.png','reset')
                replace=more_action('replace','替换当前图片…')
                keys(c.VK_ESCAPE)
                require(snap('cancel-file',changed=True)['pics'][0]['src']=='large.png','cancel replacement')
                more_action('new-file','替换当前图片…')
                snap('new-path','set-file',True)
                keys(c.VK_RETURN)
                done=snap('replaced',changed=True)
                require(done['pics'][0]['natural']==100 and done['pics'][1]==dict(done['pics'][1],alt='小图'),'replacement')
            if suite=='content-fold-image-write':
                pick(width,'50%')
                half=snap('half',changed=True)
                require(steps['half']['buffer']!=expanded['buffer'] and half['pics'][0]['rect'][2]<width['pics'][0]['rect'][2],'50% committed')
                keys(c.VK_CONTROL,ord('Z'))
                undone=snap('undo',changed=True)
                require(expanded['buffer']==steps['undo']['buffer'],'single undo restores original')
                keys(c.VK_CONTROL,ord('Y'))
                redone=snap('redo',changed=True)
                require(steps['half']['buffer']==steps['redo']['buffer'],'redo exact image')
                def selected_again(label):
                    state=snap(label+'-before','img',True)
                    click_fixture(state['pics'][0]['rect'])
                    return snap(label,changed=True)
                for index,alignment in enumerate(['左对齐','居中','右对齐','默认对齐']):
                    sel=selected_again('alignment'+str(index))
                    if '图片对齐' in sel['actions']:
                        pick(sel,'图片对齐')
                        sel=snap('choices'+str(index),changed=True)
                    pick(sel,alignment)
                    snap('align'+str(index),changed=True)
                for index,value in enumerate(['25%','75%','100%','自适应']):
                    sel=selected_again('preset'+str(index))
                    pick(sel,'显示宽度')
                    pick(snap('panel'+str(index),changed=True),value)
                    snap('commit'+str(index),changed=True)
            if suite=='content-fold-image-ui':
                keys(c.VK_ESCAPE)
                pick(selected,'更多图片操作')
                more=snap('more')
                pick(more,'资源信息')
                snap('info')
                keys(c.VK_ESCAPE)
                gui.ShowWindow(h,c.SW_RESTORE)
                gui.MoveWindow(h,100,65,770,690,True)
                time.sleep(.6)
                observe('theme','dark')
                dark=select('night')
                pick(dark,'显示宽度')
                snap('night-width')
                keys(c.VK_ESCAPE)
                keys(c.VK_ESCAPE)
                clean=snap('unselected','light')
                require(not clean['count'] and not clean['selection'],'selection residue')
                click_fixture(clean['pics'][0]['rect'],True)
                native=observe('native')
                require((native['imageActive'] or native['imageMeta']) and not native['imageUI']['count'],'native image editing')
            if suite=='content-fold-image':
                image=observe('image','.md-image img')
                click_fixture(image['images'][0],True)
                native=observe('image-active')
                require(native['imageActive'] or native['imageMeta'], 'native image editor')
            if suite=='content-fold-lifecycle':
                require(observe('before-switch','fold')['fences'][0]['folded'],'pre-switch fold')
                command.write_text(json.dumps(dict(id='switch',action='switch')),encoding='utf8')
                wait(lambda: target()==h and (d:=current()) and (d.get('foldState') or {}).get('switched')
                     and d['normalizedBufferMatchesDisk'] and d['bufferSha256']==expanded['buffer'],12)
                back=observe('returned')
                require(back['switched']['source'] and not back['switched']['folded'] and
                        not back['fences'][0]['folded'] and len(back['fences'][0]['bars'])==1,'stale fold across documents')
                require(observe('before-unload','fold')['fences'][0]['folded'],'pre-unload fold')
                clean=observe('unloaded','unload')
                require(not clean['loaded'] and not any(e['bars'] or e['folded'] or e['eligible'] for e in clean['fences'])
                        and not any(b['box'] for b in clean['controls'].values()),'retained plugin state')
            if suite in ('content-fold-window','content-fold-peer'):
                saved=vault/'saved'/'Content-Fold.md'
                renamed=saved.with_name('Renamed.md')
                rows={}
                def window_record(label,active,action='inspect'):
                    require(owned() and active in (doc,saved,renamed) and active.is_file() and active.resolve()==active,'window file')
                    wait(lambda: (state:=current(False)) and state['path']==str(active),12)
                    time.sleep(.85)
                    command.write_text(json.dumps(dict(id=label,action='window-'+action)),encoding='utf8')
                    if action in ('back','renamed'):
                        return
                    state=wait(lambda: d if (d:=current()) and (d.get('foldState') or {}).get('ack')==label else None,8)
                    item=rows[label]=state['foldState']['proof']
                    item.update(pid=pid,hwnd=h,created=born,resources=data['resources'])
                    (vault/'windows.json').write_text(json.dumps(rows,indent=2),encoding='utf8')
                    require(item.get('matches') and item.get('path')==str(active) and item.get('active')==str(active) and
                            doc.read_bytes()==source_before and state['loaded'],'stale window or source')
                    return item
                origin=window_record('open',doc)
                if (vault/'settings-pair.txt').is_file():
                    is_peer=suite=='content-fold-peer'
                    mode='letter-mixed' if is_peer else 'roman-mixed'
                    def written_preset():
                        try:
                            raw=json.loads((config/'data/ranzhi.inkchapter.json').read_bytes())['settings']
                            return raw['headingNumberingScopes']['documentOverrides'][doc.name]['settings']['preset']
                        except (ValueError,KeyError,FileNotFoundError):return None
                    require(observe('slow','scope-hold')['scope']['held'],'missing delayed config write')
                    if is_peer:
                        require(observe('letter','scope-letter')['proof']['preset']==mode,'peer preset')
                        (vault/'held.flag').touch(exist_ok=False)
                        wait(lambda: (vault/'finish.flag').is_file(),100)
                        final=window_record('final',doc)
                        require(final['source']==origin['source'] and final['gen']==origin['gen'] and final['originalCurrent'],'peer changed')
                    else:
                        require(origin['renderer']!=shared['renderer'] and origin['source']!=shared['source'],'same renderer or document')
                        require((peer/'held.flag').is_file() and not (peer/'finish.flag').exists(),'missing held peer')
                        sibling=saved
                        require(sibling.resolve()==sibling and sibling.read_bytes()==source_before.replace(b'END-CODE',b'END-ALT'),'wrong sibling')
                        def quick(tag,action,active):
                            command.write_text(json.dumps(dict(id=tag,action='scope-'+action)),encoding='utf8')
                            state=wait(lambda:d if (d:=current()) and d['path']==str(active) and d['normalizedBufferMatchesDisk'] and
                                       (d.get('foldState') or {}).get('ack')==tag else None,8)
                            require(owned() and state['loaded'] and state['foldState']['scope']['held'],'lost slow write')
                            return state['stamp']
                        entered=quick('fast-b','neighbor',saved)
                        returned=quick('fast-a','back',doc)
                        final=window_record('final',doc)
                        require(not final['originalCurrent'] and returned>=entered and final['gen']>origin['gen'],'switch did not retire lease')
                        data['switchMs']=returned-entered
                    require(written_preset()!=mode,'premature write')
                    require(not observe('retire','unload')['loaded'],'plugin still active')
                    expected_loaded=False
                    writes=observe('released','scope-release')['scope']
                    require(writes['closed'] and all(w['done'] for w in writes['writes']) and written_preset()==mode,'wrong retired config')
                    data['preset']=mode
                elif suite=='content-fold-peer':
                    wait(lambda: (vault/'finish.flag').is_file(),165)
                    final=window_record('final',doc)
                    require(final['source']==origin['source'] and final['gen']==origin['gen'] and final['originalCurrent'],'peer changed')
                elif (vault/'interrupt.txt').is_file():
                    kind=(vault/'interrupt.txt').read_text().strip()
                    require(kind in ('docx','png','late'),'unexpected interruption')
                    if kind=='late':
                        (vault/'out').mkdir()
                        observe('pending','word-start')
                        target_docx=export(h,pid,check,'docx',652,'interrupted',hold=True)
                        wait(lambda: (d:=current()) and (d['foldState']['word'] or {}).get('original'),12)
                        pending=observe('held')['word']
                        require(pending['calls']==1 and pending['returned']==0 and pending['pandoc'],'native callback not held')
                        observe('unload','unload')
                        expected_loaded=False
                        done=observe('released','word-release')['word']
                        require(done['returned']==1 and done['received']==pending['original'] and done['restored'] and done['released'],'late Word mutation')
                        import zipfile
                        wait(lambda: target_docx.exists() and zipfile.is_zipfile(target_docx),25)
                        with zipfile.ZipFile(target_docx) as package:
                            require(package.testzip() is None and b'END-CODE' in package.read('word/document.xml'),'incomplete host document')
                        data['interruption']=done
                    else:
                        (vault/'out').mkdir()
                        cancelled_export=export(h,pid,check,kind,652 if kind=='docx' else 608,'interrupted',cancel=True)
                        check()
                        returned=observe('cancelled')
                        require(not list((vault/'out').iterdir()) and not returned['tasks'] and not returned['errors'],'cancelled export affected state')
                        data['interruption']=cancelled_export
                else:
                    require(not saved.exists() and not renamed.exists() and saved.parent.resolve()==saved.parent,'unexpected files')
                    saved.parent.mkdir()
                    for name in ('large.png','small.png'):
                        shutil.copyfile(vault/name,saved.parent/name)
                    activate_fixture()
                    keys(c.VK_CONTROL,c.VK_SHIFT,ord('S'))
                    def save_box():
                        d=gui.GetForegroundWindow()
                        return d if d in windows(pid) and gui.GetWindow(d,4)==h and gui.GetClassName(d)=='#32770' else None
                    d=wait(save_box,8)
                    fields=[]
                    gui.EnumChildWindows(d,lambda x,_: fields.append(x) if gui.GetClassName(x)=='Edit' and
                        gui.GetDlgCtrlID(x)==1001 and gui.IsWindowVisible(x) else None,None)
                    require(len(fields)==1 and d==save_box() and not saved.exists(),'save as field')
                    gui.SendMessage(fields[0],c.WM_SETTEXT,0,str(saved))
                    buf=gui.PyMakeBuffer(4096)
                    n=gui.SendMessage(fields[0],c.WM_GETTEXT,2048,buf)
                    require(bytes(buf)[:2*n].decode('utf-16-le')==str(saved) and d==save_box() and not saved.exists(),'save as target')
                    gui.PostMessage(d,c.WM_COMMAND,1,0)
                    wait(lambda: saved.exists() and gui.IsWindowEnabled(h),12)
                    after=window_record('saved',saved,'old')
                    require(after['late'] in ('SOURCE_DISK_CONFLICT','STALE_SOURCE') and not after['originalCurrent'],'old after save as')
                    require(after['gen']!=origin['gen'] and after['late']=='STALE_SOURCE','save as identity was not advanced')
                    fresh=window_record('current-copy',saved,'fresh')
                    require(fresh['written'] and saved.read_bytes()==source_before,'live copy rejected')
                    keys(c.VK_CONTROL,ord('Z'))
                    require(window_record('copy-undo',saved)['source']==origin['source'],'undo wrong target')
                    window_record('back',saved,'back')
                    back=window_record('return',doc,'old')
                    require(back['gen']!=origin['gen'] and back['late']=='STALE_SOURCE','old action after return')
                    require(saved.is_file() and saved.resolve()==saved and not renamed.exists() and saved.read_bytes()==source_before,'renaming inactive copy')
                    saved.rename(renamed)
                    window_record('open-renamed',doc,'renamed')
                    other=window_record('renamed',renamed,'old')
                    require(not other['originalCurrent'] and other['late'] in ('SOURCE_DISK_CONFLICT','STALE_SOURCE'),'old action after rename')
                    window_record('back-again',renamed,'back')
                    final=window_record('final',doc,'old')
                    require(final['late']=='STALE_SOURCE' and renamed.read_bytes()==source_before,'final return')
                data['windowChecks']=rows
            if suite in ('content-fold-repair','content-fold-diagnostic','content-fold-badge'):
                def diag(tag,action='snapshot',changed=False):
                    row=observe(tag,action,changed)
                    state=row['diag']
                    require(not row['errors'] and not state['trace'].get('error') and state['doc']==doc.name,'wrong diagnostics owner: '+tag)
                    return state
                def tap(control):
                    require(control and control[2] and not control[3], 'inaccessible control: '+str(control))
                    click_fixture(control[1])
                def button(state,label):
                    tap(next((b for b in state['buttons'] if b[4]==label or b[0].startswith(label)),None))
                def show(tag):
                    if current()['foldState']['diag']['mode']!='expanded':click_fixture(current()['foldState']['imageUI']['hub'])
                    return diag(tag)
                def item(state,fragment,fix=False):
                    row=next(r for r in state['rows'] if fragment in r[0])
                    tap(row[2 if fix else 1])
                    return row[0]
            if suite=='content-fold-diagnostic':
                diag('isolated','diag-hook')
                drawer=show('drawer')
                target_id=item(drawer,'small.png')
                located=diag('located')
                require(located['selected']==target_id,'wrong diagnostic')
                item(located,'small.png',True)
                naming=diag('naming')
                button(naming,'取消')
                prior=diag('armed','diag-hold')
                item(prior,'CHECK-ONE',True)
                held=diag('held',changed=True)
                require(held['trace'].get('held')==60 and len(held['trace']['writes'])==1,'missing deferred recheck')
                keys(c.VK_CONTROL,ord('Z'))
                diag('undo')
                back=diag('returned','switch')
                require(not back['busy'] and not back['selected'] and steps['returned']['switched']['source'],'stale drawer')
                other=show('next')
                item(other,'large.png',True)
                fresh=diag('new-panel')
                released=diag('released','diag-release')
                before,after=released['trace']['released']
                require(fresh['fields'] and released['fields']==fresh['fields'] and before==after and after[2]==1,'stale callback')
                button(released,'取消')
                diag('dismissed')
                newdrawer=show('reopened-drawer')
                require(not newdrawer['selected'] and not newdrawer['highlights'],'stale highlight')
                newer=item(newdrawer,'large.png')
                moved=diag('new-target')
                require(moved['selected']==newer and moved['phase']=='ACTIVE' and moved['highlights']==[newer],'wrong target after switch')
                item(moved,'large.png',True)
                filled=diag('filled','diag-name')
                button(filled,'预览修复')
                preview=diag('preview')
                button(preview,'同类修复')
                same=diag('same')
                button(same,'取消')
                item(diag('again'),'large.png',True)
                button(diag('new-value','diag-name'),'预览修复')
                diag('prior-preview')
                replaced=diag('replacement','diag-replace',True)
                require(replaced['trace']['replacement']==steps['replacement']['buffer'],'wrong replacement')
                button(replaced,'确认修复')
                refused=diag('refused',changed=True)
                require(steps['refused']['buffer']==replaced['trace']['replacement'] and len(refused['trace']['writes'])==1,'stale confirmation wrote')
            if suite=='content-fold-repair':
                def outstanding(state):
                    return sorted(item[0] for item in state['items'])==['CODE_MISSING_NAME']*2+['FIGURE_DUPLICATE_NAME','TABLE_MISSING_NAME']
                if reopen or (vault/'expected.md').is_file():
                    expected=(vault/'expected.md').read_bytes()
                    final=show('post-reopen')
                    require(source_before==expected and outstanding(final),'wrong reopened diagnostics')
                else:
                    def exact(tag,expected,count):
                        result=diag(tag,changed=True)
                        expected_hash=hashlib.sha256(expected).hexdigest()
                        require(steps[tag]['buffer']==expected_hash and len(result['trace']['writes'])==count and not result['busy'],'non-atomic '+tag)
                        return result
                    def history(tag,before,after,count):
                        keys(c.VK_CONTROL,ord('Z'))
                        exact(tag+'-undo',before,count)
                        keys(c.VK_CONTROL,ord('Y'))
                        return exact(tag+'-redo',after,count)
                    diag('observe-writes','diag-hook')
                    item(show('issues'),'small.png',True)
                    button(diag('input','diag-name'),'预览修复')
                    button(diag('one'),'同类修复')
                    button(diag('two'),'确认修复')
                    named=source_before.replace(b'![](',b'![Demo](')
                    require(named.count(b'![Demo](')==2,'fixture')
                    exact('named',named,1)
                    after=history('names',source_before,named,1)
                    button(after,'一键修复可处理项')
                    fixed=named.replace(b'\n'*6,b'\n'*2)
                    exact('fixed',fixed,2)
                    history('gaps',named,fixed,2)
                    require(doc.read_bytes()==source_before,'premature disk write')
                    keys(c.VK_CONTROL,ord('S'))
                    wait(lambda:doc.read_bytes()==fixed,6)
                    submitted=exact('saved',fixed,2)
                    require(current()['normalizedBufferMatchesDisk'] and outstanding(submitted),'recheck')
                    (vault/'expected.md').write_bytes(fixed)
                    (vault/'repair-steps.json').write_bytes((vault/'steps.json').read_bytes())
            if suite=='content-fold-badge':
                require(expanded['viewport'][0]<800,'not a narrow viewport')
                for label in ('light','dark'):
                    diag(label,label)
                    button(show(label+'-open'),'重新检测')
                    refreshed=diag(label+'-refresh')
                    button(refreshed,'关闭文档管理中心')
                    caret_state=diag(label+'-caret','diag-caret')
                    require(caret_state['anchor']=='BADGE-CARET' and caret_state['offset']==5 and caret_state['active']=='write','missing caret')
                    require(caret_state['chips'],'no heading badge')
                    target_id,chip,_=caret_state['chips'][0]
                    tap(chip)
                    end=diag(label+'-located')
                    require(end['selected']==target_id and end['highlights']==[target_id] and end['mode']=='expanded','wrong badge target')
                    require(end['anchor']==caret_state['anchor'] and end['offset']==5,'badge moved caret')
                    require(any(r[0]==target_id and r[1][2] for r in end['rows']),'covered drawer')
                    for state in (caret_state,end):
                        rects=[entry[1][1] for entry in state['chips']]
                        y=min(r[1] for r in rects); bottom=max(r[1]+r[3] for r in rects)
                        _,hy,_,hh=state['heading']
                        require(y<hy+hh and bottom>hy,'stale theme coordinates')
                        require(all(entry[1][2] for entry in state['chips']) and max(r[0]+r[2] for r in rects)<=state['drawer'][0],'obscured badge')
                    button(end,'关闭文档管理中心')
                require(steps['light']['background']!=steps['dark']['background'],'theme not applied')
            if suite in ('content-fold-boundary','content-fold-range'):
                def edge(tag,action='read'):
                    row=observe(tag,'edge-'+action,True)
                    require(not row['errors'] and not row['proof'].get('error') and doc.read_bytes()==source_before,'boundary or source error: '+tag)
                    return row['proof']
            if suite=='content-fold-range':
                selection=edge('drag-start','range')
                def to_screen(pt):
                    width,height,scale=current()['foldState']['viewport']
                    _,_,right,bottom=gui.GetClientRect(h)
                    return gui.ClientToScreen(h,(round((right-width*scale)/2+pt[0]*scale),round(bottom-height*scale+pt[1]*scale)))
                begin_pt,end_pt=map(to_screen,selection['drag'])
                check()
                require(all(gui.GetAncestor(gui.WindowFromPoint(pt),2)==h for pt in (begin_pt,end_pt)),'obscured range')
                api.SetCursorPos(begin_pt)
                api.mouse_event(c.MOUSEEVENTF_LEFTDOWN,0,0)
                try:
                    for n in range(1,9):
                        check()
                        pt=tuple(round(a+(b-a)*n/8) for a,b in zip(begin_pt,end_pt))
                        require(gui.GetAncestor(gui.WindowFromPoint(pt),2)==h,'drag left fixture')
                        api.SetCursorPos(pt)
                        time.sleep(.05)
                finally:
                    api.mouse_event(c.MOUSEEVENTF_LEFTUP,0,0)
                dragged=edge('selected-range')
                require(dragged['selection']=='ABC' and dragged['guard']['reason']=='RANGE_SELECTION','not an ordinary range')
                keys(c.VK_DELETE)
                edge('cut-range')
                require(steps['cut-range']['buffer']==selection['expected'],'range deletion mismatch')
                for key,tag,expected in [('Z','undo-range','drag-start'),('Y','redo-range','cut-range'),('Z','restored-range','drag-start')]:
                    keys(c.VK_CONTROL,ord(key))
                    edge(tag)
                    require(steps[tag]['buffer']==steps[expected]['buffer'],'history mismatch: '+tag)
            if suite=='content-fold-boundary':
                for kind in ('list','quote','code','image','math','table'):
                    pos=edge('before-'+kind,kind)
                    require(pos['focus'] and pos['text'].strip()=='EDGE-'+kind,'wrong paragraph')
                    keys(c.VK_RETURN)
                    pre=edge('indented-'+kind,'indent')
                    require(pre['guard']['blocked'] and pre['guard']['kind']==kind and pre['mode']=='force-indent','wrong guard: '+kind)
                    keys(c.VK_DELETE)
                    post=edge('blocked-'+kind)
                    require(post['guard']==pre['guard'] and post['strokes'][-1]==['Delete',True] and
                            steps['blocked-'+kind]['buffer']==steps['indented-'+kind]['buffer'],'unprotected '+kind)
                edge('end','eof')
                keys(c.VK_DELETE)
                end_state=edge('end-delete')
                require(not end_state['guard']['blocked'] and steps['end']['buffer']==steps['end-delete']['buffer'],'end changed')
            if suite=='content-fold-ime':
                tid=win32process.GetWindowThreadProcessId(h)[0]
                data['inputLanguage']=ctypes.windll.user32.GetKeyboardLayout(tid)&65535
                require(data['inputLanguage']==0x804,'no active Chinese IME in fixture')
                def ime(tag,action='read',changed=False):
                    row=observe(tag,'ime-'+action,changed)
                    require(not row['errors'] and doc.read_bytes()==source_before and not row['proof'].get('error'),'IME fixture error')
                    return row['proof']
                def compose(tag):
                    ready=ime(tag+'-caret','caret')
                    require(ready['focus'] and ready['anchor']=='IME-ANCHOR' and not ready['composing'],'IME focus')
                    for char in 'ZHONGWEN':
                        check()
                        key=ord(char)
                        api.keybd_event(key,api.MapVirtualKey(key,0),0,0)
                        api.keybd_event(key,api.MapVirtualKey(key,0),2,0)
                        time.sleep(.08)
                    mid=ime(tag+'-pending',changed=True)
                    require(mid['focus'] and not mid['pending'] and mid['owners']==int(mid['composing']),'unexpected input owner')
                    return mid
                preedit=compose('cancel')
                external=ime('external','external',True)
                require(external['composing']==preedit['composing'] and external['owners']==preedit['owners'] and not external['pending'],'foreign end unlocked input')
                keys(c.VK_ESCAPE)
                end=ime('cancelled')
                require(not end['composing'] and end['anchor']=='IME-ANCHOR' and steps['cancelled']['buffer']==expanded['buffer'],'cancel')
                root_test=ime('replaced','replace')
                require(root_test['started'] and root_test['retained'] and root_test['retired'],'old root not retired')
                compose('confirm')
                keys(c.VK_SPACE)
                final=ime('composed',changed=True)
                require(not final['composing'] and final['anchor']=='IME-ANCHOR中文' and any(e[0]=='input' and e[2] for e in final['trusted']),'IME commit')
                keys(c.VK_SPACE)
                after=ime('continued',changed=True)
                require(after['anchor'].startswith('IME-ANCHOR中文') and steps['continued']['buffer']!=steps['composed']['buffer'] and
                        not after['pending'],'input not resumed')
                for idx in range(3):
                    keys(c.VK_CONTROL,ord('Z'))
                    if observe('ime-undo-'+str(idx),changed=True)['buffer']==expanded['buffer']:break
                require(current()['normalizedBufferMatchesDisk'],'IME history did not return to original')
            if suite=='content-fold-extract':
                folder=vault/'Content-Fold.assets'
                original=(vault/'small.png').read_bytes()
                dest=folder/(hashlib.sha256(original).hexdigest()+'.png')
                sentinel=folder/'existing.txt'
                second=vault/'Second.md'
                peer_bytes=second.read_bytes()
                def approve_extract():
                    def prompt():
                        d=gui.GetForegroundWindow()
                        if d not in windows(pid) or gui.GetWindow(d,4)!=h or gui.GetClassName(d)!='#32770': return None
                        if not (vault/'prompt.json').is_file(): return None
                        token=json.loads((vault/'prompt.json').read_bytes())
                        if not token['bound'] or token['stage']!=stage or token['owner']!=str(doc) or abs(token['stamp']/1000-time.time())>5:return None
                        buttons=[]
                        gui.EnumChildWindows(d,lambda w,_:buttons.append(w) if gui.IsWindowVisible(w) and gui.GetClassName(w)=='Button' and
                                             gui.GetWindowText(w).replace('&','').strip() in ('确定','OK') else None,None)
                        return (d,buttons[0]) if len(buttons)==1 else None
                    d,button=wait(prompt,6)
                    require((d,button)==prompt() and owned() and gui.IsWindowEnabled(button),'extraction dialog identity')
                    gui.PostMessage(button,c.BM_CLICK,0,0)
                    wait(lambda: not gui.IsWindow(d),6)
                for stage in ('mkdir','write','switch','success'):
                    observe(stage+'-arm','extract-'+stage)
                    panel=observe(stage+'-manager','manager')['manager']
                    require(panel and panel['count']==2 and '提取全部' in panel['actions'],'extraction action')
                    click_fixture(panel['actions']['提取全部'])
                    approve_extract()
                    if stage!='success':
                        wait(lambda: (d:=current()) and (d['foldState']['proof'] or {}).get('phase'),8)
                        require(folder.resolve()==folder and folder.is_dir(),'unexpected gallery')
                        if stage=='mkdir':
                            with sentinel.open('xb') as f: f.write(b'PRESERVE')
                        else: require(dest.is_file() and dest.read_bytes()==original,'write was not in flight')
                        held=observe(stage+'-held')
                        if stage=='switch':
                            observe('other-during-write','switch')
                        else:
                            click_fixture(held['manager']['actions']['取消转换'])
                        released=observe(stage+'-released','extract-release')['proof']
                        if stage!='switch': require(released['aborted'],'cancel missed active job')
                        wait(lambda: not dest.exists(),5)
                    else: wait(lambda: dest.exists() and (d:=current()) and not d['normalizedBufferMatchesDisk'],8)
                    end=observe(stage+'-result','extract-finish',stage=='success')['proof']
                    require(not end['busy'] and sentinel.read_bytes()==b'PRESERVE' and second.read_bytes()==peer_bytes and
                            doc.read_bytes()==source_before and not end.get('error'),'task residue')
                    if stage=='switch':require(end['generation']>end['start'],'switch missed')
                    if stage!='success':
                        require(list(folder.iterdir())==[sentinel] and end['before']==end['after'],'cancel left residue')
                    else:
                        require(dest.read_bytes()==original and set(folder.iterdir())=={dest,sentinel} and end['after']!=end['before'],'asset mismatch')
                        keys(c.VK_ESCAPE)
                        keys(c.VK_CONTROL,ord('Z'))
                        require(observe('undo-extraction')['buffer']==expanded['buffer'],'extraction undo')
            if suite=='content-fold-level':
                import win32clipboard as clipboard
                def level(label,action='read'):
                    row=observe(label,'level-'+action,True)
                    require(doc.read_bytes()==source_before and not row['errors'] and not row['proof'].get('error'),'invalid level sample')
                    return row['proof']
                start_level=level('selection','PASTE-HERE')
                require(start_level['selected']=='PASTE-HERE' and start_level['focus'] and start_level['level']==3,'paste focus or limit')
                check()
                clipboard.OpenClipboard()
                try:
                    clipboard.EmptyClipboard()
                    clipboard.SetClipboardText('##### PASTE-CHECK',c.CF_UNICODETEXT)
                finally: clipboard.CloseClipboard()
                seq=ctypes.windll.user32.GetClipboardSequenceNumber()
                require(seq==ctypes.windll.user32.GetClipboardSequenceNumber(),'clipboard changed')
                keys(c.VK_CONTROL,ord('V'))
                pasted=level('pasted')
                expected=start_level['text'].replace('PASTE-HERE',chr(92)+'#'+(chr(92)+'#')*4+' PASTE-CHECK')
                require(pasted['received']==[True] and pasted['text']==expected,'unexpected corrected paste')
                before=level('create','LIMIT-CHANGE')
                require(before['focus'] and before['level']==3,'new heading focus')
                keys(c.VK_CONTROL,ord('5'))
                changed=level('changed')
                require(changed['level']==6 and changed['text']==expected.replace('LIMIT-CHANGE','##### LIMIT-CHANGE') and
                        any(e.get('released')==6 for e in changed['changes']) and
                        not any('write' in e for e in changed['changes'][len(before['changes']):]),'late limit correction')
            if suite=='content-fold-lock':
                import win32clipboard as clipboard
                def get_button(state,name):
                    return next(r for r in state['buttons'] if r[0]==name)
                def lock_menu(state,label,tag):
                    if state['open']!='true':
                        click_fixture(expanded['imageUI']['hub'])
                        state=observe(tag+'-menu')['lock']
                    click_fixture(get_button(state,'lock')[1])
                    state=observe(tag+'-tab')['lock']
                    click_fixture(get_button(state,label)[1])
                    return observe(tag)['lock']
                locked=lock_menu(expanded['lock'],'锁定','locked')
                require(locked['locked'] and locked['ui']=='1','menu lock not effective')
                if locked['open']=='true': keys(c.VK_ESCAPE)
                selected=observe('select','lock-select')['lock']
                require(selected['selected'],'not fixture text')
                before=ctypes.windll.user32.GetClipboardSequenceNumber()
                keys(c.VK_CONTROL,ord('C'))
                seq=ctypes.windll.user32.GetClipboardSequenceNumber()
                clipboard.OpenClipboard()
                try: require(seq!=before and clipboard.GetClipboardData(c.CF_UNICODETEXT).strip()=='LOCK-TEXT','fixture copy failed')
                finally: clipboard.CloseClipboard()
                observe('caret','lock-caret')
                probe=observe('reselect','lock-select')['lock']
                require(probe['selected'],'caret outside fixture')
                keys(ord('X'))
                require(observe('typed-locked')['lock']['selected'],'locked typing replaced selection')
                keys(c.VK_BACK)
                require(observe('delete-locked')['lock']['selected'],'locked deletion replaced selection')
                require(seq==ctypes.windll.user32.GetClipboardSequenceNumber(),'clipboard changed')
                keys(c.VK_CONTROL,ord('V'))
                denied=observe('denied','lock-deny')['lock']
                require(denied['attempts']==[[k,'SOURCE_WRITE_DENIED'] for k in ('diagnostic','image')],'write not denied')
                require(denied['modify']==denied['rootModify']=='read-only' and denied['ownEditable']=='true' and
                        denied['selected'] and denied['original'],'locked selection or native attributes changed')
                require({'KeyX','Backspace','KeyV','paste'} <= {x['action'] for x in denied['inputs'] if x['editor']} and
                        {'Backspace','paste'} <= {x['action'] for x in denied['inputs'] if x['blocked']},'missing native input')
                other=observe('other','switch')['switched']
                require(other['source'] and other['locked']==False,'neighbor lock leak')
                returned=observe('returned')['lock']
                require(returned['locked'] and returned['generation']>locked['generation'],'lost lock')
                unlocked=lock_menu(returned,'解锁','unlocked')
                require(not unlocked['locked'] and unlocked['ui']=='0','unlock failed')
                if unlocked['open']=='true': keys(c.VK_ESCAPE)
                editable=observe('editable','lock-caret')['lock']
                require(editable['editable'] and editable['modify']=='read-write' and editable.get('caret')=='LOCK-TEXT','editor not restored')
                keys(c.VK_SPACE)
                written=observe('edited',changed=True)
                require(written['buffer']!=expanded['buffer'] and doc.read_bytes()==source_before,'no unlocked input')
                keys(c.VK_CONTROL,ord('Z'))
                require(observe('undone')['buffer']==expanded['buffer'],'native undo')
            if suite=='content-fold-png-guard':
                def guard_info():
                    return ((current() or {}).get('foldState') or {}).get('proof') or {}
                def guard(tag,action):
                    command.write_text(json.dumps(dict(id=tag,action='guard-'+action)),encoding='utf8')
                    wait(lambda: ((current() or {}).get('foldState') or {}).get('ack')==tag,10)
                    facts=guard_info()
                    require(not facts.get('error') and doc.read_bytes()==source_before,str(facts.get('error',tag)))
                    return facts
                joint=(vault/'joint.txt').is_file()
                layout=dict(width=860,scale=1 if (vault/'external.txt').is_file() else 2 if joint else 3,horizontal=48,vertical=40,paper='A4',landscape=False,margin=25,
                            background='light',caption=87.5,gap=6,group=16,bodyWidth=0,bodyFont=0)

                command.write_text(json.dumps(dict(id='canvas',layout=layout)),encoding='utf8')
                wait(lambda: (current() or {}).get('layoutAck')=='canvas',5)
                cases=['cancel','collision','revision','switchback','corrupt','partial','complete']
                if (vault/'cases.json').is_file():
                    selected=json.loads((vault/'cases.json').read_bytes())
                    require(set(selected)<=set(cases),'invalid cases')
                    cases=selected
                external_sample=vault/'external.txt'
                if external_sample.is_file():
                    import tempfile
                    external=Path(external_sample.read_text('utf8'))
                    require(external.resolve()==external and external.parent.parent==Path(tempfile.gettempdir()).resolve() and
                            external.drive!=doc.drive and external.parent.name.startswith('inkchapter-check-') and external.name=='small.png' and
                            external.read_bytes()==(vault/'small.png').read_bytes(),'cross-volume sandbox')
                    cases=['denied','external']
                    data['networkRules']=launch_args[:-1]
                def decide_external(name,accept):
                    prompt=vault/(name+'-consent.json')
                    def locate_prompt():
                        d=gui.GetForegroundWindow()
                        if not prompt.is_file() or not owned() or d not in windows(pid) or gui.GetClassName(d)!='#32770' or gui.GetWindow(d,4)!=h:return None
                        event=json.loads(prompt.read_bytes())
                        require(event['fixture']==str(doc) and event['scenario']==name and Path(event['message'].splitlines()[-1])==external,'unexpected consent')
                        buttons=[]
                        gui.EnumChildWindows(d,lambda w,_:buttons.append(w) if gui.IsWindowVisible(w) and gui.GetClassName(w)=='Button' and
                            gui.GetWindowText(w).replace('&','').strip() in (('确定','OK') if accept else ('取消','Cancel')) else None,None)
                        return (d,buttons[0]) if len(buttons)==1 else None
                    d,button=wait(locate_prompt,12)
                    require((d,button)==locate_prompt() and gui.IsWindowEnabled(button),'image approval changed')
                    gui.PostMessage(button,c.BM_CLICK,0,0)
                    wait(lambda:not gui.IsWindow(d),8)
                import threading
                stop_cost=threading.Event()
                costs=[]
                def track_exports():
                    while not stop_cost.wait(.25):
                        try:
                            if process.poll() is not None or owner.create_time()!=born:break
                            group=[owner,*owner.children(recursive=True)]
                            costs.append((time.time(),sum(p.memory_info().private for p in group)))
                        except psutil.NoSuchProcess:pass
                cost_worker=threading.Thread(target=track_exports,daemon=True)
                cost_worker.start()
                for name in cases:
                    guard(name,name)
                    activate_fixture()
                    export(h,pid,check,'png',608,name,cancel=name=='cancel',hold=True)
                    if name in ('denied','external'):decide_external(name,name=='external')
                    if name in ('switchback','revision'):
                        wait(lambda:guard_info().get('held')==name,12)
                        if name=='switchback':
                            command.write_text(json.dumps(dict(id='other-and-back',action='switch')),encoding='utf8')
                            def returned_to_source():
                                entry=current() or {}
                                f=entry.get('foldState') or {}
                                return (f.get('ack')=='other-and-back' and (f.get('switched') or {}).get('source') and
                                        entry.get('bufferSha256')==expanded['buffer'] and entry.get('normalizedBufferMatchesDisk'))
                            wait(returned_to_source,15)
                            data['switchback']=current()['foldState']['switched']
                            require(doc.read_bytes()==source_before and (vault/'Second.md').read_bytes()==source_before.replace(b'END-CODE',b'END-SECOND'),'switch changed source')
                        else:
                            keys(c.VK_CONTROL,c.VK_END)
                            keys(c.VK_SPACE)
                            require(not current()['normalizedBufferMatchesDisk'],'no edit')
                            keys(c.VK_CONTROL,ord('Z'))
                            require(current()['normalizedBufferMatchesDisk'],'undo')
                        guard('release-'+name,'release')
                    wait(lambda: name in guard_info().get('done',[]),45)
                    if name=='complete':wait(lambda:(vault/'out'/'complete.png').exists(),45)
                    facts=guard_info()
                    (vault/'guard.json').write_text(json.dumps(facts,ensure_ascii=False,indent=2),encoding='utf8')
                    print(name,facts['events'][-2:],flush=True)
                    item=vault/'out'/(name+'.png')
                    require(current()['normalizedBufferMatchesDisk'] and doc.read_bytes()==source_before,'changed source')
                    require((item.read_bytes()==b'preserve' if name=='collision' else item.exists()==(name in ('complete','external'))),'file '+name)
                    require([a[0] for a in facts['success']].count(name)==int(name in ('complete','external')),'success '+name)
                    require([a[0] for a in facts['targets']].count(name)==int(name not in ['cancel','collision']),'destination '+name)
                    if name=='partial':require(facts.get('shortWrite') and any(e[0]==name and e[1]=='error' for e in facts['events']),'failed write')
                    if name=='corrupt':require(facts.get('truncated') and any(e[0]==name and e[1]=='error' for e in facts['events']),'bad stripe')
                    if name in ('revision','switchback'):require(any(e[0]==name and e[1]=='cancel' for e in facts['events']),'stale job')
                if external_sample.is_file():
                    require(facts['consent']==[['denied',False],['external',True]] and facts.get('blockedDns') and
                            facts['embedded']==[hashlib.sha256((vault/pic).read_bytes()).hexdigest() for pic in ('large.png','small.png')] and
                            external.read_bytes()==(vault/'small.png').read_bytes(),'offline cross-volume verification')
                data['pngGuard']=guard('finished','finish')
                if joint:
                    require(cases==['partial','complete'] and not external_sample.exists(),'unexpected joint sample')
                    require(observe('fold-at-export','fold')['fences'][0]['preview']=='10','fold not applied')
                    for fmt,menu in [('docx',652),('html',547),('pdf',517)]:
                        activate_fixture()
                        export(h,pid,check,fmt,menu,'joint')
                        state=current()
                        require(state and state['bufferSha256']==expanded['buffer'] and doc.read_bytes()==source_before and
                                state['foldState']['fences'][0]['folded'],'joint altered source or projection')
                    data['joint']=dict(errors=current()['errorDetails'],outputs=sorted(f.name for f in (vault/'out').iterdir()))
                stop_cost.set();cost_worker.join(2)
                data['exportCost']=dict(samples=len(costs),peakPrivate=max((v for _,v in costs),default=None))
                (vault/'export-cost.json').write_text(json.dumps(data['exportCost']),encoding='utf8')
                if joint:require(not data['joint']['errors'],'joint host error')
            if suite=='content-fold-publication':
                def publish(label,mode):
                    command.write_text(json.dumps(dict(id=label,action='pub-'+mode)),encoding='utf8')
                    facts=wait(lambda: (f if (f:=(current() or {}).get('foldState') or {}).get('ack')==label else None),20)
                    info=facts['proof']
                    (vault/'publication.json').write_text(json.dumps(info,ensure_ascii=False,indent=2),encoding='utf8')
                    require('error' not in info and doc.read_bytes()==source_before and current()['normalizedBufferMatchesDisk'],str(info.get('error',label)))
                    return info
                layout=dict(width=960,scale=2,horizontal=48,vertical=40,paper='A4',landscape=False,margin=25,
                            background='light',caption=87.5,gap=6,group=16,bodyWidth=0,bodyFont=0)
                command.write_text(json.dumps(dict(id='canvas',layout=layout)),encoding='utf8')
                wait(lambda: (current() or {}).get('layoutAck')=='canvas',5)
                reference=vault/'reference.docx'
                if reference.is_file() or (vault/'print-only.txt').is_file():
                    publish('style-for-print','professional:native:15')
                    if reference.is_file():
                        require(reference.resolve()==reference,'redirected reference')
                        digest=hashlib.sha256(reference.read_bytes()).hexdigest()
                        picker=publish('choose-template','template')
                        click_fixture(picker['box'])
                        def owned_chooser():
                            d=gui.GetForegroundWindow()
                            return d if d in windows(pid) and gui.GetClassName(d)=='#32770' and gui.GetWindow(d,4)==h else None
                        d=wait(owned_chooser,8)
                        try:
                            def reference_path_fields():
                                fields=[]
                                gui.EnumChildWindows(d,lambda w,_:fields.append(w) if gui.IsWindowVisible(w) and gui.IsWindowEnabled(w) and
                                    gui.GetClassName(w)=='Edit' and (gui.GetDlgCtrlID(w) in (1001,1148) or gui.GetClassName(gui.GetParent(w))=='ComboBox') else None,None)
                                return fields if len(fields)==1 and owned_chooser()==d else None
                            fields=wait(reference_path_fields,6)
                            gui.SendMessage(fields[0],c.WM_SETTEXT,0,str(reference))
                            buf=gui.PyMakeBuffer(4096)
                            n=gui.SendMessage(fields[0],c.WM_GETTEXT,2048,buf)
                            require(bytes(buf)[:2*n].decode('utf-16-le')==str(reference) and owned_chooser()==d,'template filename')
                            gui.PostMessage(d,c.WM_COMMAND,1,0)
                            wait(lambda:not gui.IsWindow(d),7)
                        finally:
                            if gui.IsWindow(d) and owned_chooser()==d:gui.PostMessage(d,c.WM_COMMAND,c.IDCANCEL,0)
                        def template_state():return ((current() or {}).get('foldState') or {}).get('proof') or {}
                        wait(lambda:template_state().get('selected')==digest,8)
                        activate_fixture()
                        export(h,pid,check,'docx',652,'template')
                        data['template']=template_state()
                        (vault/'template.json').write_text(json.dumps(data['template'],ensure_ascii=False,indent=2),encoding='utf8')
                        require(data['template']['accepted'] and data['template']['destination']=='template.docx' and hashlib.sha256(reference.read_bytes()).hexdigest()==digest,'template options')
                    state=publish('print-hook','print-only')
                    baseline=len(state['renders'])
                    require(state['printCommand']=='function','print unavailable')
                    def print_dialog():
                        d=gui.GetForegroundWindow()
                        if (owned() and d in windows(pid) and gui.GetClassName(d)=='#32770' and gui.GetWindow(d,4) in (0,h)
                                and gui.GetWindowText(d) in ('打印','Print') and gui.GetDlgItem(d,c.IDCANCEL)):return d
                    try:
                        d=wait(print_dialog,12)
                        require(print_dialog()==d and gui.IsWindowEnabled(d),'print dialog owner')
                        data['printDialog']=dict(title=gui.GetWindowText(d),pid=pid,hwnd=d,owner=gui.GetWindow(d,4))
                        gui.PostMessage(gui.GetDlgItem(d,c.IDCANCEL),c.BM_CLICK,0,0)
                        wait(lambda:not gui.IsWindow(d),8)
                    finally:
                        if print_dialog():gui.PostMessage(print_dialog(),c.WM_COMMAND,c.IDCANCEL,0)
                    data['printProof']=publish('print-finished','finish')
                    require(len(data['printProof']['renders'])>baseline and not data['printProof']['renders'][-1]['style'],'native print isolation')
                    data.update(pid=pid,hwnd=h)
                    return data
                combos=[('native','inherit',''),('professional','native','html'),('native','professional','pdf'),
                        ('professional','professional','docx'),('native','native',''),('professional','inherit','png')]
                for i,(screen,formal,ext) in enumerate(combos):
                    label=screen+'-'+formal
                    info=publish(label,label.replace('-',':')+':'+str(11+i))
                    record=info['records'][-1]
                    print(label,record,flush=True)
                    if ext:
                        activate_fixture()
                        export(h,pid,check,ext,dict(docx=652,html=547,pdf=517,png=608)[ext],label)
                        publish(label+'-saved','read')
                data['publication']=publish('finished','finish')
                for record in data['publication']['records']:
                    formal=record['exportMode'] if record['exportMode']!='inherit' else record['editorMode']
                    result=record['result']
                    require(record['screen']==(record['editorMode']=='professional') and record['print']==result['style']==(formal=='professional') and
                            result['tail'] and (not result['style'] or result['size']==record['size']),str(record))
                require(data['publication']['clean'] and not current()['errors'],'cleanup or host error')
            if suite=='content-fold-copy':
                import win32clipboard as clipboard,re
                from html.parser import HTMLParser
                class Plain(HTMLParser):
                    def __init__(self):
                        super().__init__()
                        self.parts=[]
                    def handle_data(self,content):self.parts.append(content)
                def payload(old,html=False):
                    wait(lambda:ctypes.windll.user32.GetClipboardSequenceNumber()!=old and clipboard.IsClipboardFormatAvailable(c.CF_UNICODETEXT),6)
                    clipboard.OpenClipboard(h)
                    try:
                        text=clipboard.GetClipboardData(c.CF_UNICODETEXT).replace('\r\n','\n')
                        if not html:return text
                        raw=clipboard.GetClipboardData(clipboard.RegisterClipboardFormat('HTML Format'))
                        offsets=[int(re.search(key+rb':(\d+)',raw).group(1)) for key in (b'StartFragment',b'EndFragment')]
                        fragment=raw[offsets[0]:offsets[1]].decode('utf8')
                        return text,fragment
                    finally:clipboard.CloseClipboard()
                chosen=observe('whole','copy-select')['proof']
                require(chosen.get('headings') and len(chosen['formula'])==2 and not chosen['collapsed'],'missing rendered labels')
                old=ctypes.windll.user32.GetClipboardSequenceNumber()
                keys(17,67)
                text,fragment=payload(old,True)
                parser=Plain()
                parser.feed(fragment)
                visible=''.join(parser.parts)
                def write_payload(name,value):
                    with (vault/name).open('x',encoding='utf8',newline='') as output:output.write(value)
                write_payload('plain.txt',text)
                write_payload('fragment.html',fragment)
                for value in (text,visible):
                    compact=re.sub(r'\s+','',value)
                    for number,title in chosen['headings']:
                        require(re.sub(r'\s+','',number+title) in compact,'missing numbered heading: '+title)
                    for number in chosen['formula']:
                        require(compact.count(re.sub(r'\s+','',number))==1,'missing or duplicate math label: '+number)
                    require('echo line-30' in value and 'END-CODE' in value,'truncated selection')
                require('data-inkchapter-' not in fragment and '<button' not in fragment,'plugin markup copied')
                observe('clear-selection','copy-clear')
                old=ctypes.windll.user32.GetClipboardSequenceNumber()
                observe('with-numbers','copy-numbered')
                numbered=payload(old)
                write_payload('numbered.md',numbered)
                require('END-CODE' in numbered and 'a+b=c' in numbered and 'echo line-30' in numbered,'numbered Markdown incomplete')
                keys(17,191)
                require(observe('source-mode','copy-state')['proof']['sourceMode'],'not in source mode')
                keys(17,65)
                old=ctypes.windll.user32.GetClipboardSequenceNumber()
                keys(17,67)
                raw=payload(old)
                require(raw==source_before.decode('utf8'),'source clipboard changed Markdown')
                keys(17,191)
                observe('restored','copy-state')
                data['clipboard']={name:hashlib.sha256(value.encode()).hexdigest() for name,value in [('plain',text),('html',fragment),('numbered',numbered),('source',raw)]}
            if suite=='content-fold-profiles':
                def profiles(tag,kind='read'):
                    fact=observe(tag,'profiles-'+kind)['proof']
                    require(not fact.get('error') and fact['blank'],'unexpected profile state: '+tag)
                    return fact
                def field(tag,kind):
                    fact=profiles(tag,kind)
                    require(fact['hit'],'profile control: '+tag)
                    click_fixture(fact['rect'])
                def switch_profile(tag,which):
                    field(tag+'-select','select')
                    keys(c.VK_HOME)
                    for _ in range(which):keys(c.VK_DOWN)
                    keys(c.VK_RETURN)
                    item=profiles(tag)
                    require(item['selection']==item['def']==item['profiles'][which-1][0] and item['repo']==item['profiles'][which-1][2],'switch: '+tag)
                    return item
                keys(17,0xBE)
                first=profiles('settings-entry','entry')
                if not first['visible']:
                    require(first['hit'],'missing image settings')
                    click_fixture(first['rect'])
                loaded=profiles('initial-profile','select')
                saved=loaded['profiles']
                require(saved[0][3]==saved[1][3] and [p[2] for p in saved[:2]]==['one','two'],'lost shared references')
                if not reopen:
                    field('add-profile','add')
                    draft=profiles('blank-draft','owner')
                    require(not draft['owner'] and not draft['repo'] and not draft['selection'] and draft['profiles']==saved,'new profile inherited existing fields')
                    for name,value in (('owner','localtest'),('repository','three')):
                        field('enter-'+name,name)
                        import win32clipboard as clipboard
                        check()
                        clipboard.OpenClipboard(h)
                        try:
                            clipboard.EmptyClipboard()
                            clipboard.SetClipboardText(value,c.CF_UNICODETEXT)
                        finally:clipboard.CloseClipboard()
                        keys(17,86)
                        keys(c.VK_TAB)
                    field('save-profile','save')
                    added=profiles('saved-profile')
                    require(added['profiles'][:2]==saved and len(added['profiles'])==3 and added['repo']=='three' and added['profiles'][2][3]!=saved[0][3],'creation overwrote profile')
                    switch_profile('first',1)
                    before=switch_profile('second',2)
                    with (vault/'profiles.json').open('x',encoding='utf8') as f:json.dump(before,f)
                    (vault/'profile-steps.json').write_bytes((vault/'steps.json').read_bytes())
                else:
                    before=json.loads((vault/'profiles.json').read_bytes())
                    require(saved==before['profiles'] and loaded['def']==before['def'] and loaded['repo']=='two','profiles changed across restart')
                    field('clear-current','clear')
                    after=profiles('retained')
                    require(after['profiles']==[saved[0],saved[2]] and after['def']==saved[0][0] and after['repo']=='one','cleared another profile')
                    require(switch_profile('last',2)['repo']=='three','lost new profile')
                keys(c.VK_ESCAPE)
            if suite in ('content-fold-insertion','content-fold-insertion-control'):
                import base64,struct,win32clipboard as clipboard
                original=source_before.decode('utf8')
                picture=vault/'small.png'
                def insertion(tag,action='read',changed=False):
                    row=observe(tag,'insert-'+action,changed)
                    require(not row['proof'].get('error') and doc.read_bytes()==source_before,'insertion changed disk or scope')
                    return row['insertion']
                def focus_tail(tag,mode='locate'):
                    ui=insertion(tag+'-locate',mode)
                    require(ui['box'] and (mode=='locate' or steps[tag+'-locate']['proof']['mode']==mode),'not a plain paragraph')
                    click_fixture(ui['box'])
                    keys(c.VK_END)
                    ui=current()['foldState']['insertion']
                    require(ui['focus'] and ui['collapsed'],'paragraph focus')
                    return ui['box']
                def paste_asset(file=None,text=None):
                    check()
                    clipboard.OpenClipboard(h)
                    try:
                        clipboard.EmptyClipboard()
                        if file:
                            require(file.resolve()==file and file.parent==vault and file.is_file(),'paste asset boundary')
                            payload=struct.pack('<IiiII',20,0,0,0,1)+(str(file)+chr(0)*2).encode('utf-16-le')
                            clipboard.SetClipboardData(c.CF_HDROP,payload)
                        else:clipboard.SetClipboardText(text,c.CF_UNICODETEXT)
                    finally:clipboard.CloseClipboard()
                    keys(17,86)
                def check_inline(tag):
                    state=insertion(tag,changed=True)
                    token='![small](data:image/png;base64,'+base64.b64encode(picture.read_bytes()).decode()+')'
                    require(state['sourceHash']==hashlib.sha256((original.rstrip('\n')+'\n\n'+token+'\n').encode()).hexdigest() and state['images'][-1]==100,'inline source/pixels: '+tag)
                    keys(17,90)
                    insertion(tag+'-undo')
                def native_drop(file,tag):
                    import pythoncom as ole,winerror,win32com.server.util as server
                    from win32com.shell import shell
                    ole.OleInitialize()
                    require(file.resolve()==file and file.is_file() and file.parent==vault,'drop source')
                    item=shell.SHParseDisplayName(str(file),0)[0]
                    source=shell.SHCreateDataObject(item[:-1],[item[-1:]],None,ole.IID_IDataObject)
                    rect=focus_tail(tag,'inline-only')
                    width,height,scale=current()['foldState']['viewport']
                    _,_,right,bottom=gui.GetClientRect(h)
                    point=gui.ClientToScreen(h,(round((right-width*scale)/2+scale*(rect[0]+42)),round(bottom-height*scale+scale*(rect[1]+rect[3]/2))))
                    class Source:
                        _com_interfaces_=[ole.IID_IDropSource]
                        _public_methods_=['QueryContinueDrag','GiveFeedback']
                        def GiveFeedback(self,effect):return winerror.DRAGDROP_S_USEDEFAULTCURSORS
                        def QueryContinueDrag(self,escape,key):
                            if escape or not owned() or gui.GetForegroundWindow()!=h or gui.GetAncestor(gui.WindowFromPoint(gui.GetCursorPos()),2)!=h:
                                return winerror.DRAGDROP_S_CANCEL
                            elapsed=time.monotonic()-started
                            if elapsed>2:return winerror.DRAGDROP_S_CANCEL
                            if elapsed>.65:return winerror.DRAGDROP_S_DROP
                            return 0
                    check()
                    require(gui.GetAncestor(gui.WindowFromPoint(point),2)==h,'drop point blocked')
                    api.SetCursorPos(point)
                    started=time.monotonic()
                    try:effect=ole.DoDragDrop(source,server.wrap(Source(),ole.IID_IDropSource),1)
                    finally:
                        del source
                        ole.CoUninitialize()
                    time.sleep(.8)
                    steps[tag+'-effect']=dict(effect=effect)
                if suite=='content-fold-insertion-control':
                    require(not data['loaded'] and not (config/'plugins/dist').exists() and not receipt.exists(),'unexpected plugin')
                    focus_tail('native')
                    keys(c.VK_RETURN)
                    paste_asset(text='![RemoteName](small.png)')
                    time.sleep(2)
                    pasted=insertion('pasted',changed=True)
                    require(len(pasted['images'])==3 and pasted['images'][-1]==100 and 'RemoteName' in pasted['tail'],'native paste')
                    for n in range(3):
                        keys(c.VK_CONTROL,ord('Z'))
                        if insertion('undo-'+str(n),changed=True)['sourceHash']==expanded['buffer']:break
                    insertion('restored')
                    data['errorDetails']=current()['errorDetails']
                    data.update(pid=pid,hwnd=h)
                    return data
                if (vault/'modes.txt').is_file():
                    mode=(vault/'modes.txt').read_text().strip()
                    for mode in mode.split(','):
                        require(mode in ('inline','remote-url','local-relative'),'invalid mode')
                        focus_tail('mode-'+mode,mode)
                        url='https://www.w3.org/Icons/valid-html401.png'
                        value='small.png' if mode=='inline' else url
                        token='![RemoteName]('+value+')'
                        keys(c.VK_RETURN)
                        paste_asset(text=token)
                        time.sleep(2.0)
                        result=insertion(mode+'-new-image',changed=True)
                        require(len(result['images'])==3,'paste did not add image')
                        require(result['tail'].count('![RemoteName](')==1,'image name')
                        if mode=='inline':
                            encoded=base64.b64encode(picture.read_bytes()).decode()
                            expected=original+'\n![RemoteName](data:image/png;base64,'+encoded+')\n'
                            require(result['sourceHash']==hashlib.sha256(expected.encode()).hexdigest(),'inline changed unrelated text')
                        if mode=='remote-url':
                            require(token in result['tail'] and not result['inline'],'URL not preserved')
                        elif mode=='inline':
                            require(result['inline']==1 and result['images'][-1]==100,'local embed')
                        else:
                            require(url not in result['tail'] and '.assets/' in result['tail'] and result['images'][-1]==88,'localize remote')
                        if mode!='remote-url':
                            keys(17,90)
                            prior=insertion(mode+'-undo-rewrite',changed=True)
                            expected_ref='![RemoteName]('+picture.as_posix()+')' if mode=='inline' else token
                            require(prior['tail']=='\n\n'+expected_ref+'\n','undo did not restore the native reference')
                        keys(17,90)
                        removed=insertion(mode+'-undo-input',changed=True)
                        if mode=='inline' and removed['tail']=='\n\n'+token+'\n':
                            # Typora records relative-to-absolute resolution as a separate native edit.
                            keys(17,90)
                            removed=insertion(mode+'-undo-native',changed=True)
                        require(len(removed['images'])==2 and 'RemoteName' not in removed['tail'],'undo inserted image')
                        if removed['sourceHash']!=expanded['buffer']:keys(17,90)
                        insertion(mode+'-original')
                    return data
                if (vault/'drop.txt').is_file():
                    native_drop(picture,'drop')
                    check_inline('real-drop')
                    require(steps['real-drop']['proof']['inputs'][-1][:2]==['drop',True],'not a trusted drop')
                    return data
                focus_tail('select','inline-only')
                rect=current()['foldState']['insertion']['textBox']
                width,height,scale=current()['foldState']['viewport']
                _,_,right,bottom=gui.GetClientRect(h)
                def paragraph_point(x):
                    point=gui.ClientToScreen(h,(round((right-width*scale)/2+scale*x),round(bottom-height*scale+scale*(rect[1]+rect[3]/2))))
                    require(gui.GetAncestor(gui.WindowFromPoint(point),2)==h,'paragraph obscured')
                    return point
                check()
                api.SetCursorPos(paragraph_point(rect[0]+rect[2]-1))
                api.mouse_event(c.MOUSEEVENTF_LEFTDOWN,0,0)
                try:
                    for step in range(1,10):
                        check()
                        api.SetCursorPos(paragraph_point(rect[0]+rect[2]-step*4))
                        time.sleep(.04)
                finally:api.mouse_event(c.MOUSEEVENTF_LEFTUP,0,0)
                selected=insertion('selection')
                require(not selected['collapsed'] and selected['selected'] and '末段 END-CODE'.endswith(selected['selected']),'missing selection')
                paste_asset(picture)
                insertion('selection-refused')
                keys(c.VK_END)
                paste_asset(vault/'broken.png')
                insertion('invalid-refused')
                paste_asset(picture)
                check_inline('first-paste')
                focus_tail('again')
                paste_asset(picture)
                check_inline('repeat-paste')
                require(not (vault/'Content-Fold.assets'/'small-1.png').exists(),'unexpected copy')
            if suite=='content-fold-clipboard':
                def paste_word(name,picture,rect):
                    import io,zipfile
                    from PIL import Image
                    seq=ctypes.windll.user32.GetClipboardSequenceNumber()
                    click_fixture(rect)
                    wait(lambda: ctypes.windll.user32.GetClipboardSequenceNumber()!=seq,5)
                    require(not any((p.info['name'] or '').lower()=='winword.exe' for p in psutil.process_iter(['name'])),'existing Word')
                    word=win32com.client.DispatchEx('Word.Application')
                    scratch=None
                    out=vault/(name+'.docx')
                    try:
                        require(word.Documents.Count==0 and not out.exists(),'Word owner')
                        word.Visible=False; word.DisplayAlerts=0; word.AutomationSecurity=3
                        scratch=word.Documents.Add(Visible=False)
                        scratch.Range(0,0).Paste()
                        require(scratch.InlineShapes.Count==1,'expected one pasted image')
                        scratch.SaveAs2(str(out),FileFormat=16,AddToRecentFiles=False)
                        require(Path(scratch.FullName).samefile(out),'wrong scratch file')
                    finally:
                        if scratch is not None: scratch.Close(False)
                        if word.Documents.Count==0: word.Quit(False)
                    with zipfile.ZipFile(out) as package:
                        files=[n for n in package.namelist() if n.startswith('word/media/')]
                        require(len(files)==1,'unexpected paste media')
                        imported=Image.open(io.BytesIO(package.read(files[0]))).convert('RGB')
                        original=Image.open(vault/picture).convert('RGB')
                        result=dict(source=picture,size=imported.size,sourcePixels=hashlib.sha256(original.tobytes()).hexdigest(),
                                    pastedPixels=hashlib.sha256(imported.tobytes()).hexdigest(),media=files[0])
                        (vault/(name+'.json')).write_text(json.dumps(result,indent=2))
                        require(imported.size==original.size and original.tobytes()==imported.tobytes(),'pasted pixel mismatch')
                    activate_fixture()
                current_image=observe('picture','image-index-1')['imageUI']
                click_fixture(current_image['pics'][1]['rect'])
                selected=observe('selected')['imageUI']
                paste_word('toolbar-word','small.png',selected['actions']['复制图片'])
                keys(c.VK_ESCAPE)
                page=observe('manager','manager')
                require(page['manager']['count']==2,'image reference count')
                require('复制图片' in page['manager']['actions'],'management pixel command absent')
                seq=ctypes.windll.user32.GetClipboardSequenceNumber()
                click_fixture(page['manager']['actions']['复制图片'])
                empty=observe('empty-selection')['manager']
                require('一张' in empty['message'] and ctypes.windll.user32.GetClipboardSequenceNumber()==seq,'empty selection clipboard write')
                click_fixture(empty['checks'][0])
                chosen=observe('chosen')
                paste_word('manager-word','large.png',chosen['manager']['actions']['复制图片'])
                require('已复制图片' in observe('copied')['manager']['message'],'missing copy confirmation')
            def verify_projections(nav):
                require(len(nav['heads'])==len(nav['links'])==len(nav['labels']) and nav['heads'],'projection count')
                for heading,link,(ref,num) in zip(nav['heads'],nav['links'],nav['labels']):
                    require(ref==heading[3]['cid'] and num==heading[3].get('data-inkchapter-heading-number') and
                            link[0]==((num+' ') if num else '')+heading[0],'projection mismatch: '+heading[0])
            if suite=='content-fold-interface':
                def inspect_ui(tag,action='read'):
                    row=observe(tag,'interface-'+action)
                    require(not row['proof'].get('error'),'interface: '+tag)
                    return row['interface']
                def ui_click(kind):
                    node,hit,*_=inspect_ui('goto-'+kind,kind)['targets'][kind]
                    require(node and hit,'unreachable: '+kind)
                    click_fixture(node)
                gap_only=(vault/'table-only.txt').is_file()
                if not reopen and not gap_only:inspect_ui('seed','seed')
                try:
                    inspect_ui('apply-style','professional')
                    for theme in ['light','dark']:
                        observe('theme-'+theme,theme)
                        cell=observe(theme+'-table','td')
                        click_fixture(cell['table'])
                        active=observe(theme+'-editing')
                        require(active.get('cell') or active['cellActive'],'no table editing')
                        layout=active['interface']
                        cap=layout['caption']
                        bar=next(t for t in layout['tools'] if 'md-table-edit' in t[0])
                        require(layout['style'] and layout['align']=='center' and abs(cap[0]+cap[2]/2-layout['table'][0]-layout['table'][2]/2)<1,'table alignment')
                        require(bar[2] and cap[1]+cap[3]<=bar[1][1]+.5 and bar[1][1]+bar[1][3]<=layout['table'][1]+1,'caption collision')
                        keys(c.VK_ESCAPE)
                finally:
                    if owned() and target()==h and current() and gui.GetForegroundWindow()==h:
                        inspect_ui('reset-style','reset')
                        observe('restore-light','light')
                if gap_only:
                    if not reopen:(vault/'interface-steps.json').write_bytes((vault/'steps.json').read_bytes())
                    data.update(pid=pid,hwnd=h,reopened=reopen)
                    return data
                keys(17,0xBE)
                if not inspect_ui('settings')['targets']['format'][0]:ui_click('head')
                ui_click('format')
                cards=inspect_ui('cards','card')['cards']
                require([x[0] for x in cards]==['验收二','验收一'],'format order')
                ui_click('ui')
                before=inspect_ui('before','preview')
                require(before['count']==1,'duplicate preview')
                if not reopen:
                    ui_click('preview')
                    keys(c.VK_END)
                    keys(c.VK_RETURN)
                    inspect_ui('changed-lines')
                    ui_click('auto')
                after=inspect_ui('effective','auto')
                require(after['lines']==5 and not after['expand'] and after['targets']['preview'][3]=='5' and not after['targets']['auto'][2],'UI settings')
                keys(c.VK_ESCAPE)
                if reopen:
                    ready=observe('fold-five','fold')
                    require(ready['fences'][0]['folded'] and ready['fences'][0]['preview']=='5','five lines')
                    require(observe('caret','edit-code')['editingCode'],'code focus')
                    keys(c.VK_SPACE)
                    typed=observe('edit-five',changed=True)
                    require(typed['buffer']!=ready['buffer'] and typed['fences'][0]['folded'],'edit expanded')
                    keys(17,ord('Z'))
                    observe('undone')
                else:
                    (vault/'interface-steps.json').write_bytes((vault/'steps.json').read_bytes())
            if suite in ('content-fold-project','content-fold-handoff','content-fold-offline'):
                outdir=vault/'out'
                package=outdir/'Content-Fold-Package'
                received=outdir/'Content-Fold-Received'
                def run_action(kind,label):
                    nonlocal purpose
                    purpose=kind
                    page=observe(kind+'-panel','manager')
                    armed=observe(kind+'-armed','handoff-'+kind)
                    require(not armed['proof'].get('error') and label in page['manager']['actions'],'invalid action: '+kind)
                    click_fixture(armed['manager']['actions'][label])
                def handoff_result(tag):
                    row=observe(tag)
                    require(not row['proof'].get('error') and all(x['match'] for x in row['proof']['pickers']),'picker mismatch')
                    return row
                purpose=''
                def choose_folder(folder,label):
                    require(folder.is_relative_to(vault) and folder.resolve()==folder and folder.is_dir(),'unowned output')
                    def picker():
                        token=read_prompt()
                        if not token or token.get('folder')!=str(folder) or not token.get('label','').startswith(label):return None
                        d=gui.GetForegroundWindow()
                        if not d or gui.GetClassName(d)!='#32770' or not owned():return None
                        child=win32process.GetWindowThreadProcessId(d)[1]
                        if child!=token.get('pid') or not any(p.pid==child and p.name().lower()=='powershell.exe' and p.create_time()>=born for p in owner.children(recursive=True)):return None
                        labels=[]
                        gui.EnumChildWindows(d,lambda w,_:labels.append(gui.GetWindowText(w)) if gui.IsWindowVisible(w) and gui.GetClassName(w)=='Static' else None,None)
                        return d if token['label'] in labels else None
                    d=wait(picker,10)
                    try:
                        time.sleep(.6)
                        ok=gui.GetDlgItem(d,c.IDOK)
                        require(d==picker() and gui.IsWindowEnabled(ok) and gui.IsWindowVisible(ok),'folder dialog disabled')
                        gui.PostMessage(ok,c.BM_CLICK,0,0)
                        wait(lambda:not gui.IsWindow(d),6)
                    finally:
                        if gui.IsWindow(d) and picker()==d:gui.PostMessage(d,c.WM_COMMAND,c.IDCANCEL,0)
                def read_prompt():
                    try: token=json.loads((vault/'chooser.json').read_bytes())
                    except (ValueError,FileNotFoundError):return None
                    if token['purpose']==purpose and token['owner']==str(vault/'saved'/doc.name if purpose=='opened' else doc) and abs(token['stamp']/1000-time.time())<15:return token
                def consent(prefix,scope,accept=True):
                    def identify():
                        token=read_prompt()
                        d=gui.GetForegroundWindow()
                        if not token or not token.get('message','').startswith(prefix) or scope not in token['message']:return None
                        if not owned() or d not in windows(pid) or gui.GetWindow(d,4)!=h or gui.GetClassName(d)!='#32770':return None
                        buttons=[]
                        gui.EnumChildWindows(d,lambda w,_:buttons.append(w) if gui.IsWindowVisible(w) and gui.GetClassName(w)=='Button' and
                            gui.GetWindowText(w).replace('&','').strip() in (('确定','OK') if accept else ('取消','Cancel')) else None,None)
                        return (d,buttons[0]) if len(buttons)==1 else None
                    d,button=wait(identify,8)
                    require((d,button)==identify() and gui.IsWindowEnabled(button),'handoff confirmation changed')
                    steps[purpose+'-dialog']=dict(message=read_prompt()['message'],accepted=accept)
                    gui.PostMessage(button,c.BM_CLICK,0,0)
                    wait(lambda:not gui.IsWindow(d),6)
                if suite=='content-fold-project':
                    project=vault/'saved'
                    draft=project/doc.name
                    other=project/'other.md'
                    origin=project/'old'
                    library=project/'new'
                    untouched=origin/'keep.png'
                    journal_dir=config/'inkchapter'/'project-migrations'
                    documents={draft:source_before.replace(b'Content-Fold.assets/',b'old/').replace(b'END-CODE',b'END-PROJECT'),other:b'# Other\n\n![copy](old/small.png)\n'}
                    def inspect_project(moved,cleaned=False):
                        for file,initial in documents.items():
                            require(file.resolve()==file and file.read_bytes()==(initial.replace(b'](old/',b'](new/') if moved else initial),'unexpected project edits: '+file.name)
                        for file in ('small.png','large.png'):
                            old,new=origin/file,library/file
                            require(old.resolve()==old and new.resolve()==new and old.exists()!=cleaned and new.exists()==moved,'unexpected image set')
                            for image in (old,new):
                                if image.exists():require(image.read_bytes()==(vault/file).read_bytes(),'project image mismatch')
                        require(untouched.read_bytes()==(vault/'large.png').read_bytes() and doc.read_bytes()==source_before,'unrelated source changed')
                    def project_result(tag,count,expected):
                        wait(lambda:(st:=current()) and len(st['foldState']['proof'].get('events',[]))>count,12)
                        record=handoff_result(tag+'-result')['proof']
                        require(expected in record['events'][-1][1],'unexpected project result: '+str(record['events']))
                    def switch_project(tag,file):
                        observe(tag,'handoff-'+tag)
                        wait(lambda:(st:=current()) and st['path']==str(file) and st['normalizedBufferMatchesDisk'],9)
                        observe(tag+'-ready')
                    def migrate_project(tag):
                        count=len(current()['foldState']['proof'].get('events',[]))
                        run_action(tag,'整项目图库迁移')
                        choose_folder(project,'选择包含 Markdown')
                        choose_folder(origin,'选择当前图片')
                        choose_folder(library,'选择项目内')
                        if tag in ('opened','background'):
                            project_result(tag,count,'仍在 Typora 中打开')
                            inspect_project(False)
                            return
                        consent('将复制 2 个文件',str(library))
                        project_result(tag,count,'项目迁移完成：2 篇文档、3 处引用')
                        inspect_project(True)
                    def journal_command(tag,prefix,detail,expected):
                        nonlocal purpose
                        purpose=tag
                        count=len(current()['foldState']['proof'].get('events',[]))
                        command.write_text(json.dumps(dict(id=tag,action='handoff-'+tag)),encoding='utf8')
                        consent(prefix,detail)
                        project_result(tag,count,expected)
                    def applied_journal():
                        require(journal_dir.resolve()==journal_dir and journal_dir.is_dir(),'unexpected backup root')
                        entries=[(f,json.loads(f.read_bytes())) for f in journal_dir.glob('project-migration-*.json') if f.resolve()==f]
                        (file,record),=[e for e in entries if e[1]['status']=='applied']
                        require(Path(record['projectRoot'])==project and len(record['files'])==2 and len(record['documents'])==2,'invalid journal')
                        return file
                    if not reopen:
                        inspect_project(False)
                        if (vault/'open-check.txt').is_file():
                            switch_project('enter',draft)
                            migrate_project('opened')
                            switch_project('leave',doc)
                            migrate_project('background')
                            return data
                        migrate_project('apply')
                        data['applied']=str(applied_journal())
                        (vault/'project-steps.json').write_bytes((vault/'steps.json').read_bytes())
                    else:
                        inspect_project(True)
                        old_journal=applied_journal()
                        journal_command('rollback','回滚上次项目图库迁移','保留并报告冲突','已回滚 2 篇文档')
                        require(json.loads(old_journal.read_bytes())['status']=='rolled-back','rollback not recorded')
                        inspect_project(False)
                        migrate_project('again')
                        review=project/'review.markdown'
                        with review.open('xb') as f:f.write(b'[retain](old/small.png)')
                        journal_command('protect','删除上次迁移','有引用','IMAGE_STILL_REFERENCED')
                        inspect_project(True)
                        require(review.resolve()==review and review.read_bytes()==b'[retain](old/small.png)','foreign review')
                        review.write_bytes(b'[retain](new/small.png)')
                        journal_command('cleanup','删除上次迁移','有引用','已清理 2 个')
                        inspect_project(True,True)
                        require(json.loads(applied_journal().read_bytes())['sourcesCleaned'],'cleanup not recorded')
                if suite=='content-fold-offline':
                    pinroot=vault/'offline'
                    run_action('pin','固定离线图片')
                    consent('将 1 处远程图片固定到 ',str(pinroot))
                    def settled(count):
                        wait(lambda:(st:=current()) and len(st['foldState']['proof'].get('events',[]))>=count,20)
                        observed=handoff_result('completed-'+str(count))['proof']
                        require(observed['events'][-1][0]=='success','handoff failed: '+str(observed['events']))
                        return observed
                    pinned=settled(1)
                    manifest,=list((pinroot/'manifests').glob('*.json'))
                    initial=manifest.read_bytes()
                    entries=json.loads(initial)['entries']
                    require(len(entries)==3 and [e['status'] for e in entries]==['available','available','downloaded'],'pin status')
                    remote=entries[-1]
                    pin=pinroot/remote['objectRelativePath']
                    require(pin.resolve()==pin and pin.is_relative_to(pinroot) and hashlib.sha256(pin.read_bytes()).hexdigest()==remote['sha256'],'pin digest')
                    run_action('offline','离线工作副本')
                    choose_folder(outdir,'选择离线副本')
                    folder=outdir/'Content-Fold-Offline'
                    consent('保存离线工作副本到 ',str(folder))
                    result=settled(2)
                    require(result['blocked'] and pinned['network']==result['network']==['online'],'offline tried network')
                    copy=folder/'Content-Fold.offline.md'
                    import re
                    content=copy.read_text(encoding='utf8')
                    pattern=r'(!\[[^\]]*\]\()([^)]+)(\))'
                    def simplified(s):return re.sub(pattern,r'\1image\3',s)
                    require(simplified(content)==simplified(source_before.decode('utf8')) and 'https://' not in content,'offline text')
                    actual=[]
                    for _,relative,_ in re.findall(pattern,content):
                        local=folder/relative
                        require(local.resolve()==local and local.is_relative_to(folder/'assets'),'unexpected copy path')
                        actual.append(hashlib.sha256(local.read_bytes()).hexdigest())
                    require(actual==[e['sha256'] for e in entries],'copy digests')
                    observe('reconnect','handoff-online')
                    wait(lambda:(x:=current()) and x['foldState']['proof'].get('recovered'),12)
                    restored=observe('restored')['proof']
                    require(not restored.get('error') and restored.get('recovered')==remote['sha256'] and manifest.read_bytes()==initial,'network recovery')
                    data['offline']=dict(manifest=json.loads(initial),copy=str(copy),images=actual,restored=restored['recovered'])
                if suite=='content-fold-handoff':
                    source_images={name:hashlib.sha256((vault/'Content-Fold.assets'/name).read_bytes()).hexdigest() for name in ('large.png','small.png')}
                    run_action('package','资源包')
                    choose_folder(outdir,'选择分享副本')
                    wait(lambda:(package/'inkchapter-images.json').is_file() or (x:=current()) and x['foldState']['proof'].get('events'),10)
                    sent=handoff_result('sent')
                    require((package/'inkchapter-images.json').is_file(),'send failed: '+str(sent['proof']['events']))
                    manifest=json.loads((package/'inkchapter-images.json').read_bytes())
                    require({item['originalFilename']:item['sha256'] for item in manifest['assets']}==source_images,'package manifest')
                    def unchanged_package():
                        for basepath in (package,vault):
                            require((basepath/doc.name).read_bytes()==source_before,'source or package modified')
                            for name,digest in source_images.items():
                                require(hashlib.sha256((basepath/'Content-Fold.assets'/name).read_bytes()).hexdigest()==digest,'sender asset changed')
                    unchanged_package()
                    for attempt in ('cancel','receive'):
                        run_action(attempt,'接收资源包')
                        choose_folder(package,'选择已解压')
                        choose_folder(outdir,'选择接收副本')
                        consent('接收 Content-Fold.md（2 处图片引用）',str(received),attempt=='receive')
                        if attempt=='receive':wait(lambda:(received/doc.name).is_file(),10)
                        handoff_result(attempt+'-result')
                        if attempt=='cancel':require(not received.exists(),'cancelled output')
                        unchanged_package()
                    require((received/doc.name).read_bytes()==source_before.replace(b'](Content-Fold.assets/',b'](assets/'),'receipt reference rewrite')
                    for name,digest in source_images.items():
                        require(hashlib.sha256((received/'assets'/name).read_bytes()).hexdigest()==digest,'received asset changed')
                    data['handoff']=dict(images=source_images,manifest=manifest,received=str(received),cancelled=True)
            if suite=='content-fold-gallery':
                sibling=vault/'saved'/'Content-Fold.md'
                gallery=vault/'library'
                original=(vault/'small.png').read_bytes()
                digest=hashlib.sha256(original).hexdigest()
                dest=gallery/(digest+'.png')
                require(all(f.resolve()==f for f in (sibling,gallery,dest,sibling.parent/'large.png')),'unexpected gallery path')
                initial=(vault/'original.txt').read_text(encoding='utf8')
                def expected_text(file,moved):
                    text=initial if file==doc else initial.replace('END-CODE','END-ALT')
                    return text.replace('](small.png)',']('+('../' if file==sibling else '')+'library/'+dest.name+')',2) if moved else text
                def verify_text(file,moved):
                    require(file.read_text(encoding='utf8')==expected_text(file,moved) and (file.parent/'small.png').read_bytes()==original,'file changed: '+str(file))
                def gallery_fact(tag,action='read'):
                    row=observe(tag,'gallery-'+action,True)
                    fact=row['proof']
                    require(fact and not fact.get('error') and fact.get('current'),'inactive gallery: '+tag)
                    views=fact['views']
                    require([v['id'] for v in views]==['document','local-library','cloud-library','tasks-diagnostics'],'gallery views')
                    require(len(views[0]['rows'])==3 and not views[2]['rows'] and views[3]['summary'].startswith('0 个进行中 · 0 个失败'),'gallery totals')
                    for i,name in enumerate(['纵向样图','小图','同图乙']):
                        ref=views[0]['rows'][i]
                        require(ref['primary'].startswith(name+' → ') and ref['secondary'].startswith('第 '+str(59+2*i)+' 行'),'source location: '+tag)
                    return row
                def gallery_open(tag,file):
                    observe(tag+'-switch','gallery-'+('neighbor' if file==sibling else 'back'),True)
                    wait(lambda:(x:=current()) and x['path']==str(file) and x['normalizedBufferMatchesDisk'],9)
                    return gallery_fact(tag+'-ready')
                def gallery_result(tag,file):
                    row=gallery_fact(tag)
                    fact=row['proof']
                    verify_text(file,True)
                    require(fact['active']==str(file) and fact['placement']=='global' and fact['global']['root']==str(gallery),'lost active gallery')
                    require(dest.is_file() and dest.read_bytes()==original and list(gallery.glob('*.png'))==[dest],'wrong deduplication')
                    require(len(fact['assets'])==1 and fact['assets'][0]['sha']==digest and len(fact['views'][1]['rows'])==1 and
                            fact['views'][1]['rows'][0]['status']=='available','bad gallery index')
                    require([r['status'] for r in fact['views'][0]['rows']]==['unknown','available','available'],'wrong document index')
                    images=row['gallery']['images']
                    require(len(images)==3 and [x['width'] for x in images[1:]]==[100,100],'migrated images not rendered')
                    # Typora can retain a negative cache for the deliberately missing non-migrated file until restart.
                    if reopen or file==doc: require(images[0]['width']==560,'unrelated image did not recover')
                def gallery_migrate(tag,file,cancel=False):
                    page=observe(tag+'-panel','manager',True)
                    rows=page['gallery']['rows']
                    require([r['name'] for r in rows]==['纵向样图','小图','同图乙'] and all(r['hit'] for r in rows),'wrong panel: '+tag)
                    if cancel:
                        click_fixture(rows[2]['box'])
                        focus=current()['foldState']['gallery']['images']
                        steps[tag+'-highlight']=focus
                        require([i for i,r in enumerate(focus) if r['highlight']]==[2],'wrong location')
                    click_fixture(page['manager']['checks'][2])
                    require([r['checked'] for r in current()['foldState']['gallery']['rows']]==[False,False,True],'selection leak')
                    click_fixture(page['manager']['checks'][1])
                    for phase in (['cancel','approve'] if cancel else ['approve']):
                        stage=tag+'-'+phase
                        ready=gallery_fact(stage+'-armed',stage)
                        require([r['checked'] for r in ready['gallery']['rows']]==[False,True,True],'wrong batch')
                        click_fixture(ready['manager']['actions']['迁移选中至当前图库'])
                        approve_gallery(file,phase=='approve',stage)
                        if phase=='cancel':
                            cancelled=gallery_fact(stage+'-result')
                            require('取消' in cancelled['manager']['message'] and not dest.exists() and current()['normalizedBufferMatchesDisk'],'cancel changed gallery')
                            verify_text(file,False)
                    committed=gallery_fact(tag+'-committed')
                    require(committed['proof']['sourceHash']==hashlib.sha256(expected_text(file,True).encode()).hexdigest(),'wrong migrated buffer: '+tag)
                    verify_text(file,False)
                    keys(17,83)
                    wait(lambda:(x:=current()) and x['normalizedBufferMatchesDisk'] and file.read_text(encoding='utf8')==expected_text(file,True),8)
                    gallery_result(tag+'-saved',file)
                def approve_gallery(file,accept,stage):
                    def prompt():
                        d=gui.GetForegroundWindow()
                        if d not in windows(pid) or gui.GetWindow(d,4)!=h or gui.GetClassName(d)!='#32770': return None
                        if not (vault/'prompt.json').is_file(): return None
                        token=json.loads((vault/'prompt.json').read_bytes())
                        if not token['bound'] or token['stage']!=stage or token['owner']!=str(file) or abs(token['stamp']/1000-time.time())>5:return None
                        buttons=[]
                        gui.EnumChildWindows(d,lambda w,_:buttons.append(w) if gui.IsWindowVisible(w) and gui.GetClassName(w)=='Button' and
                                             gui.GetWindowText(w).replace('&','').strip() in (('确定','OK') if accept else ('取消','Cancel')) else None,None)
                        return (d,buttons[0]) if len(buttons)==1 else None
                    d,button=wait(prompt,6)
                    require((d,button)==prompt() and owned() and gui.IsWindowEnabled(button),'gallery dialog identity')
                    gui.PostMessage(button,c.BM_CLICK,0,0)
                    wait(lambda: not gui.IsWindow(d),6)
                if reopen:
                    gallery_result('reopened-a',doc)
                    gallery_open('reopen-b',sibling)
                    gallery_result('reopened-b',sibling)
                else:
                    before=gallery_fact('project')['proof']
                    require(before['placement']=='project' and not before['assets'],'unexpected initial gallery')
                    after=gallery_fact('global','global')['proof']
                    require(after['placement']=='global' and not after['assets'] and not dest.exists(),'implicit migration')
                    verify_text(doc,False)
                    verify_text(sibling,False)
                    gallery_migrate('a',doc,True)
                    missing=sibling.parent/'large.png'
                    stash=sibling.parent/'large.backup'
                    require(missing.is_file() and missing.read_bytes()==(vault/'large.png').read_bytes() and not stash.exists(),'missing fixture')
                    missing.rename(stash)
                    try:
                        gallery_open('b',sibling)
                        observe('missing-panel','manager',True)
                        filtered=gallery_fact('missing-only','missing')['gallery']['rows']
                        require(len(filtered)==1 and filtered[0]['name']=='纵向样图' and '不可用' in filtered[0]['info'],'missing filter')
                    finally:
                        require(not missing.exists() and stash.resolve()==stash,'invalid restored image')
                        stash.rename(missing)
                    gallery_open('return-a',doc)
                    gallery_open('restored-b',sibling)
                    gallery_migrate('b',sibling)
                    verify_text(doc,True)
                    (vault/'gallery-steps.json').write_bytes((vault/'steps.json').read_bytes())
            if suite=='content-fold-scopes':
                sibling=vault/'saved'/'Content-Fold.md'
                require(sibling.resolve()==sibling and sibling.read_bytes()==source_before.replace(b'END-CODE',b'END-ALT'),'neighbor boundary')
                def same_documents():
                    require(doc.read_bytes()==source_before and sibling.read_bytes()==source_before.replace(b'END-CODE',b'END-ALT'),'settings rewrote source')
                    for image in ['large.png','small.png']:
                        require((vault/image).read_bytes()==(sibling.parent/image).read_bytes(),'implicit resource change')
                def scope_fact(tag,action='read'):
                    row=observe(tag,'scope-'+action,True)
                    require(not row['proof'].get('error'),'settings action: '+tag)
                    same_documents()
                    return row
                def go_to(tag,dest,action):
                    scope_fact(tag,action)
                    wait(lambda:(x:=current()) and x['path']==str(dest) and x['normalizedBufferMatchesDisk'],9)
                    return scope_fact(tag+'-ready')['proof']
                def scope_page(tag,active,value,write=False):
                    keys(17,0xBE)
                    ui=scope_fact(tag+'-settings')['scope']
                    if not ui.get('field'):
                        require(ui['tabHit'],'image settings entry')
                        click_fixture(ui['tab'])
                    ui=scope_fact(tag+'-scope','locate')['scope']
                    require(ui['count']==1 and ui['hit'] and str(active).replace(chr(92),'/') in ui['meta'].replace(chr(92),'/'),'scope panel: '+tag)
                    require(ui['value']==value and ui['source']==('覆盖：当前文档' if value else '继承：全局默认'),'scope source: '+tag)
                    if write:
                        click_fixture(ui['field'])
                        for key in '751':
                            check()
                            api.keybd_event(ord(key),0,0,0)
                            api.keybd_event(ord(key),0,2,0)
                        keys(c.VK_TAB)
                        ui=scope_fact(tag+'-saved')['scope']
                        require(ui['value']=='751' and ui['source']=='覆盖：当前文档','setting save')
                    keys(c.VK_ESCAPE)
                first_scope=scope_fact('first-scope')['proof']
                if reopen:
                    require(first_scope['preset']=='roman-mixed' and first_scope['source']=='document','lost first preset')
                    scope_page('reopen-a',doc,'751')
                else:
                    require(first_scope['source']=='global','unexpected document override')
                    scope_page('a',doc,'',True)
                    require(scope_fact('delayed','hold')['scope']['held'],'write not pending')
                other_scope=go_to('open-b',sibling,'neighbor')
                require(other_scope['key']!=first_scope['key'] and other_scope['source']==('document' if reopen else 'global'),'same name leak')
                if not reopen:other_scope=scope_fact('preset-b','letter')['proof']
                require(other_scope['preset']=='letter-mixed','lost second preset')
                scope_page('b',sibling,'')
                back_scope=go_to('return-a',doc,'back')
                require(back_scope['key']==first_scope['key'] and back_scope['preset']=='roman-mixed','bad return')
                if not reopen:
                    require(not observe('stop-settings','unload')['loaded'],'unload failed')
                    expected_loaded=False
                    released=scope_fact('release-settings','release')['scope']
                    require(released['closed'] and len(released['writes'])>=2 and all(w['done'] for w in released['writes']),'flush incomplete')
                    (vault/'scope-steps.json').write_bytes((vault/'steps.json').read_bytes())
            if suite=='content-fold-presets':
                def style_check(action):
                    row=observe('style-'+action,'preset-'+action)
                    require(not row['proof'].get('error'),'style: '+action)
                    verify_projections(row['nav'])
                    if action!='locate':
                        require(row['nav']['links'][1][0]=='摘要' and row['nav']['links'][3][0]=='跳级','skip rule: '+action)
                    return row
                observe('show-outline','outline')
                if reopen:
                    latest=style_check('reopened')
                    initial=json.loads((vault/'presets.json').read_bytes())['style-english']
                    require(initial['proof']==latest['proof'] and initial['navigation']['links']==latest['navigation']['links'],'preset reopen')
                else:
                    located=style_check('locate')
                    click_fixture(located['nav']['heads'][1][1])
                    for action in ['skip','roman-mixed','letter-mixed','limit','restore','appendix-hierarchical','english']:
                        style_check(action)
                    keys(17,ord('S'))
                    observe('persisted')
                    (vault/'presets.json').write_bytes((vault/'steps.json').read_bytes())
                observe('files','files')
            if suite=='content-fold-duplicate':
                def view_chapters(tag,expected,copies):
                    row=observe(tag,'policy',True)
                    nav=row['nav']
                    verify_projections(nav)
                    objs=nav['objects']
                    require(row['proof']['text']==expected and doc.read_bytes()==source_before,'render changed: '+tag)
                    require(len(objs['images'])==2*copies and len(objs['math'])==copies+2 and len(objs['tables'])==1 and len(objs['code'])==2,'object count: '+tag)
                    return row
                def source_chapter(tag,expected,action='read'):
                    row=observe(tag,'section-'+action,True)
                    require(row['imageUI']['sourceMode'] and row['proof'].get('hash')==hashlib.sha256(expected.encode()).hexdigest() and
                            doc.read_bytes()==source_before,'copy drift: '+tag)
                    return row['proof']
                def managed_chapter(tag):
                    row=observe(tag,'policy',True)
                    fact=row['proof']
                    require(fact['active'] and not fact['pending'] and current()['normalizedBufferMatchesDisk'] and
                            fact['text'].count('## 2.5 手工编号')==1 and fact['settings'][0]['summary']['managedCount']>0,'chapter ownership: '+tag)
                    return fact
                observe('open-outline','outline')
                if reopen:
                    saved=json.loads((vault/'chapter-owners.json').read_bytes())
                    again=managed_chapter('reopened-owners')
                    require(saved['text']==again['text'] and saved['settings'][0]['owners']==again['settings'][0]['owners'],'reopened owners')
                else:
                    full=source_before.decode('utf8')
                    a,b,d=[full.index('## '+key+'章') for key in '甲乙丙']
                    part=full[b:d]
                    duplicate=full[:a]+part+full[a:]
                    moved=full[:a]+part+full[a:b]+full[d:]
                    view_chapters('initial-objects',full,1)
                    keys(17,191)
                    require(source_chapter('source-chapter',full,'prepare')['sel']==part,'copy selection')
                    keys(17,ord('C'))
                    require(['copy',True] in source_chapter('destination',full,'destination')['events'],'copy event')
                    for key,tag,text in [('V','insert',duplicate),('Z','undo',full),('Y','redo',duplicate)]:
                        keys(17,ord(key))
                        source_chapter(tag,text)
                    keys(17,191)
                    view_chapters('added',duplicate,2)
                    keys(17,191)
                    require(source_chapter('old-chapter',duplicate,'original')['sel']==part,'wrong selection')
                    keys(c.VK_DELETE)
                    source_chapter('removed',moved)
                    for key,tag,text in [('Z','undo-remove',duplicate),('Y','redo-remove',moved)]:
                        keys(17,ord(key))
                        source_chapter(tag,text)
                    keys(17,191)
                    view_chapters('moved',moved,1)
                    keys(17,ord('S'))
                    time.sleep(2.8)
                    saved=managed_chapter('saved-owners')
                    (vault/'chapter-owners.json').write_text(json.dumps(saved,ensure_ascii=False,indent=2),encoding='utf8')
                    (vault/'copy-steps.json').write_bytes((vault/'steps.json').read_bytes())
                observe('files','files',True)
            if suite=='content-fold-formula':
                def eq(tag,action='read',changed=False):
                    row=observe(tag,'eq-'+action,changed)
                    require(not row['proof'].get('error') and len(row['proof']['eq'])==3,'math facts: '+tag)
                    if action in ('read','locate') and tag!='typed':
                        require(row['proof']['eq'][0]['raw'].count('(T-7)')==1 and not row['proof']['eq'][0]['labels'],'manual tag: '+tag)
                    return row['proof']
                def labels(tag):return steps[tag]['nav']['objects']['math']
                if reopen:
                    again=eq('reopened-equations')
                    prior=json.loads((vault/'equations.json').read_bytes())
                    require(again['enabled'] and prior['buffer']==expanded['buffer'] and prior['nav']['objects']['math']==labels('reopened-equations'),'reopened labels')
                else:
                    before=eq('equations')
                    require(before['enabled'] and labels('equations')==[[],['(5-1)'],['(5-2)']],'manual or auto labels')
                    eq('disable','off')
                    off=eq('disabled')
                    require(not off['enabled'] and not any(labels('disabled')),'numbers after disabling')
                    eq('enable','on')
                    restored=eq('restored','locate')
                    require(restored['enabled'] and labels('restored')==labels('equations'),'numbers after enabling')
                    click_fixture(steps['restored']['mathBoxes'][1],True)
                    editing=eq('editing','caret')
                    require(editing['focused'] and 'x_{1}' in editing['text'],'wrong equation')
                    keys(ord('2'))
                    typed=eq('typed',changed=True)
                    require('x_{1} &= 21' in typed['text'],'missing native input')
                    keys(c.VK_ESCAPE)
                    done=eq('settled',changed=True)
                    expected=source_before.replace(b'x_{1} &= 1 + y',b'x_{1} &= 21 + y')
                    require(expected!=source_before and steps['settled']['buffer']==hashlib.sha256(expected).hexdigest() and
                            labels('settled')==labels('equations') and doc.read_bytes()==source_before,'source or formula drift')
                    keys(c.VK_CONTROL,ord('S'))
                    wait(lambda:doc.read_bytes()==expected,6)
                    eq('saved-equations',changed=True)
                    require(current()['normalizedBufferMatchesDisk'],'math save')
                    (vault/'equations.json').write_text(json.dumps(steps['saved-equations'],ensure_ascii=False),encoding='utf8')
                    (vault/'formula-steps.json').write_bytes((vault/'steps.json').read_bytes())
            if suite=='content-fold-reorder':
                opened=observe('outline-again' if reopen else 'outline','outline')
                verify_projections(opened['nav'])
                require(len(opened['nav']['objects']['images'])==2 and all(x['planPresent'] for x in opened['nav']['objects']['plans']) and
                        len(opened['nav']['objects']['plans'])==3 and all(x[1] for x in opened['nav']['objects']['tables']),'missing caption plan')
                if reopen:
                    prior=json.loads((vault/'saved-nav.json').read_bytes())
                    require(opened['buffer']==prior['buffer'] and opened['navigation']['links']==prior['navigation']['links'] and
                            opened['nav']['objects']==prior['nav']['objects'],'changed on reopening')
                else:
                    keys(c.VK_CONTROL,191)
                    def chapter(tag,expected,action='read'):
                        row=observe(tag,'section-'+action,True)
                        require(row['imageUI']['sourceMode'] and row['proof'].get('hash')==hashlib.sha256(expected.encode()).hexdigest() and
                                doc.read_bytes()==source_before,'source mismatch: '+tag)
                        return row['proof']
                    full=source_before.decode('utf8')
                    a,b,d=[full.index('## '+key+'章') for key in '甲乙丙']
                    cut=full[:b]+full[d:]
                    reordered=full[:a]+full[b:d]+full[a:b]+full[d:]
                    selected_chapter=chapter('selection',full,'prepare')
                    require(selected_chapter['focus'] and selected_chapter['sel']==full[b:d],'section selection')
                    keys(c.VK_CONTROL,ord('X'))
                    after_cut=chapter('cut',cut,'destination')
                    require(after_cut['focus'] and ['cut',True] in after_cut['events'],'no cut')
                    keys(c.VK_CONTROL,ord('V'))
                    pasted=chapter('pasted',reordered)
                    require(['paste',True] in pasted['events'],'no paste')
                    for key,tag,expected in [('Z','undo-insert',cut),('Z','undo-cut',full),('Y','redo-cut',cut),('Y','redo-insert',reordered)]:
                        keys(c.VK_CONTROL,ord(key))
                        chapter(tag,expected)
                    keys(c.VK_CONTROL,191)
                    rendered=observe('rendered',changed=True)
                    verify_projections(rendered['nav'])
                    require(rendered['buffer']==pasted['hash'] and not rendered['imageUI']['sourceMode'],'return from source')
                    keys(c.VK_CONTROL,ord('S'))
                    wait(lambda:doc.read_bytes()==reordered.encode(),6)
                    saved_nav=observe('saved-nav',changed=True)
                    verify_projections(saved_nav['nav'])
                    require(saved_nav['buffer']==pasted['hash'] and current()['normalizedBufferMatchesDisk'],'save')
                    (vault/'saved-nav.json').write_text(json.dumps(saved_nav,ensure_ascii=False),encoding='utf8')
                    (vault/'chapter-steps.json').write_bytes((vault/'steps.json').read_bytes())
                observe('files','files',True)
            if suite=='content-fold-section':
                opened=observe('outline','outline')
                verify_projections(opened['nav'])
                keys(c.VK_CONTROL,191)
                def section(tag,action='read'):
                    row=observe(tag,'section-'+action,True)
                    require(row['imageUI']['sourceMode'] and not row['proof'].get('missing') and not row['proof'].get('error'),'no source editor')
                    return row['proof']
                first_pick=section('selected','prepare')
                require(first_pick['focus'] and first_pick['sel'].startswith('## 乙章'),'wrong source selection')
                def screen_xy(pos):
                    width,height,scale=current()['foldState']['viewport']
                    _,_,right,bottom=gui.GetClientRect(h)
                    return gui.ClientToScreen(h,(round((right-width*scale)/2+pos[0]*scale),round(bottom-height*scale+pos[1]*scale)))
                begin_pt,end_pt=map(screen_xy,[first_pick['from'],first_pick['to']])
                check()
                require(all(gui.GetAncestor(gui.WindowFromPoint(pt),2)==h for pt in (begin_pt,end_pt)),'obscured range')
                api.SetCursorPos(begin_pt)
                api.mouse_event(c.MOUSEEVENTF_LEFTDOWN,0,0)
                try:
                    time.sleep(.3)
                    for n in range(1,21):
                        check()
                        pt=tuple(round(a+(b-a)*n/20) for a,b in zip(begin_pt,end_pt))
                        require(gui.GetAncestor(gui.WindowFromPoint(pt),2)==h,'drag left fixture')
                        api.SetCursorPos(pt)
                        time.sleep(.05)
                    time.sleep(.4)
                finally:
                    api.mouse_event(c.MOUSEEVENTF_LEFTUP,0,0)
                time.sleep(.8)
                moved=section('moved')
                require(any(name=='drop' and trusted for name,trusted in moved['events']) and moved['hash']!=first_pick['hash'],'no trusted move')
                keys(c.VK_CONTROL,ord('Z'))
                undo=section('undo')
                require(undo['hash']==first_pick['hash'],'chapter undo')
                keys(c.VK_CONTROL,ord('Y'))
                redo=section('redo')
                require(redo['hash']==moved['hash'],'chapter redo')
                keys(c.VK_CONTROL,191)
                visible=observe('rendered',changed=True)
                verify_projections(visible['nav'])
                observe('files','files',True)
            if suite in ('content-fold-move','content-fold-move-control'):
                initial=observe('outline','outline')
                nav=initial['nav']
                if enabled: verify_projections(nav)
                else: require(not initial['loaded'] and not receipt.exists() and not (config/'plugins/dist').exists(),'unexpected plugin')
                def drag_chapter(start_idx,end_idx,tag):
                    def point(idx,offset):
                        width,height,scale=current()['foldState']['viewport']
                        _,_,right,bottom=gui.GetClientRect(h)
                        x,y,w,t=current()['foldState']['nav']['outline'][idx][1]
                        return gui.ClientToScreen(h,(round((right-width*scale)/2+(x+60)*scale),round(bottom-height*scale+(y+t*offset)*scale)))
                    begin_pt=point(start_idx,.5)
                    end_pt=point(end_idx,.12)
                    check()
                    require(all(gui.GetAncestor(gui.WindowFromPoint(pt),2)==h for pt in (begin_pt,end_pt)),'outline obscured')
                    api.SetCursorPos(begin_pt)
                    time.sleep(.35)
                    api.mouse_event(c.MOUSEEVENTF_LEFTDOWN,0,0)
                    try:
                        time.sleep(.5)
                        for n in range(1,21):
                            check()
                            pt=tuple(round(a+(b-a)*n/20) for a,b in zip(begin_pt,end_pt))
                            require(gui.GetAncestor(gui.WindowFromPoint(pt),2)==h,'outline lost')
                            api.SetCursorPos(pt)
                            time.sleep(.05)
                        time.sleep(.5)
                        check()
                        ImageGrab.grab(gui.GetWindowRect(h),all_screens=True).save(vault/(tag+'-drag.png'))
                    finally:
                        api.mouse_event(c.MOUSEEVENTF_LEFTUP,0,0)
                    time.sleep(1.5)
                    return observe(tag,changed=True)
                try:
                    moved=initial if (vault/'collapsible-only.txt').is_file() else drag_chapter(4,1,'moved')
                    if moved['buffer']==initial['buffer']:
                        try:
                            ready=observe('collapsible','outline-on')
                            require(not ready['nativeOutlineDisabled'],'outline mode')
                            if not ready['nav']['outline'][4][1]:
                                require(ready['nativeControls']['expanderHit'],'no native expansion target')
                                click_fixture(ready['expander'])
                                ready=observe('opened-outline')
                            require(ready['nav']['outline'][4][1] and ready['nav']['outline'][1][1],'no visible chapter')
                            moved=drag_chapter(4,1,'collapsible-move')
                        finally:
                            if owned() and current() and gui.GetForegroundWindow()==h:observe('reset-outline','outline-reset',True)
                    if not enabled and moved['buffer']==initial['buffer']:
                        require(doc.read_bytes()==source_before and current()['normalizedBufferMatchesDisk'],'control changed')
                        data['nativeDrag']='no movement'
                        return data
                    require(moved['buffer']!=initial['buffer'],'no native chapter movement')
                    verify_projections(moved['nav'])
                    keys(c.VK_CONTROL,ord('Z'))
                    undone=observe('move-undo')
                    verify_projections(undone['nav'])
                    keys(c.VK_CONTROL,ord('Y'))
                    redone=observe('move-redo',changed=True)
                    require(redone['buffer']==moved['buffer'] and doc.read_bytes()==source_before,'redo mismatch')
                    verify_projections(redone['nav'])
                finally:
                    if owned() and current() and gui.GetForegroundWindow()==h:observe('files','files',True)
            if suite=='content-fold-chapters':
                base=observe('outline','outline')
                try:
                    links=base['nav']['links']
                    require(len(links)==6 and len(base['nav']['heads'])==6,'incomplete host TOC')
                    require([links[i][0] for i in (1,3)]==['1. 同名','2. 同名'],'ambiguous native TOC')
                    for tag,key in [('enter',c.VK_RETURN),('space',c.VK_SPACE)]:
                        prior=observe(tag+'-focus','toc-prior')
                        require(prior['nav']['active'][2]==2,'could not focus link')
                        keys(c.VK_TAB)
                        tabbed=observe(tag+'-tab')
                        require(tabbed['nav']['active'][2]==3,'Tab did not reach the second link')
                        keys(key)
                        jump=observe(tag+'-jump')['nav']
                        require(jump['heads'][1][1][1]<0 and 0<jump['heads'][3][1][1]<base['viewport'][1],'wrong duplicate')
                    returned=observe('returned','switch')
                    refreshed=observe('refreshed','refresh-nav')
                    require(returned['switched']['source'] and refreshed['navigation']['links']==base['navigation']['links'],'cross-document TOC')
                    for row in (base,returned,refreshed):
                        verify_projections(row['nav'])
                finally:
                    if owned() and current() and gui.GetForegroundWindow()==h:observe('files','files',True)
            if suite=='content-fold-nav':
                initial=observe('outline','outline')
                try:
                    original=observe('capability','outline-on')
                    require(not original['nativeOutlineDisabled'] and original['navigation']['outline'] and
                            original['navigation']['links'] and original['expander'],'no native control')
                    click_fixture(original['expander'])
                    reference=observe('toggled')
                    require(reference['navigation']['outline']!=original['navigation']['outline'],'native expander not toggled')
                    refresh=observe('refresh','refresh-nav')
                    require(refresh['navigation']==reference['navigation'],'refresh reset native state')
                    folded=observe('folded','fold')
                    require(folded['fences'][0]['folded'] and folded['navigation']==reference['navigation'],'fold changed navigation')
                    click_fixture(folded['expander'])
                    require(observe('restored')['navigation']==original['navigation'],'expander did not restore')
                finally:
                    if owned() and current() and gui.GetForegroundWindow()==h:
                        reset=observe('outline-reset','outline-reset')
                        require(reset['nativeOutlineDisabled']==initial['nativeOutlineDisabled'],'outline setting not restored')
                        observe('files','files')
            if suite=='content-fold-stability':
                samples=[]
                def measure(name, action='snapshot', edit=False):
                    if action=='edit-code': activate_fixture()
                    else: wait(lambda: owned() and target()==h and (d:=current()) and d['path']==str(doc),6)
                    command.write_text(json.dumps(dict(id=name,action=action)),encoding='utf8')
                    wait(lambda: (f:=(current() or {}).get('foldState') or {}).get('ack')==name and
                         (action!='switch' or f.get('switched')),20)
                    if action in ('switch','unload'):
                        wait(lambda: target()==h and (d:=current()) and d['normalizedBufferMatchesDisk'] and
                             d['loaded']==(action=='switch') and d['bufferSha256']==expanded['buffer'],15)
                        time.sleep(1.2)
                        command.write_text(json.dumps(dict(id=name+'-ready',action='snapshot')),encoding='utf8')
                        wait(lambda: ((current() or {}).get('foldState') or {}).get('ack')==name+'-ready',6)
                    time.sleep(.45)
                    check_active=wait(lambda: d if (d:=current()) and
                                      (d.get('foldState') or {}).get('ack') in (name,name+'-ready') else None,6)
                    require(owned() and check_active['loaded']==(action!='unload' and expected_loaded),'sample ownership')
                    require(owned() and target()==h,'fixture is no longer bound')
                    # A passive observation does not send input. All keystrokes still require foreground ownership.
                    f=check_active['foldState']
                    sample=dict(f['proof'],name=name,loaded=check_active['loaded'],errors=check_active['errors'],
                                sha=check_active['bufferSha256'],rss=sum(p.memory_info().rss for p in [owner,*owner.children(recursive=True)] if p.is_running()))
                    samples.append(sample)
                    (vault/'samples.json').write_text(json.dumps(samples,indent=2))
                    require(doc.read_bytes()==source_before and (check_active['normalizedBufferMatchesDisk']!=edit),'source mismatch: '+name)
                    require(not sample['errors'],'host error')
                    return sample
                def type_undo(tag):
                    measure('caret-'+tag,'edit-code')
                    activate_fixture()
                    keys(c.VK_SPACE)
                    typed=measure('typed-'+tag,edit=True)
                    activate_fixture()
                    keys(c.VK_CONTROL,ord('Z'))
                    back=measure('undo-'+tag)
                    require(back['sha']==expanded['buffer'] and typed['sha']!=back['sha'],'native history')
                    if tag=='0':
                        require(not back['current'] and back['rev']>initial['rev'],'lease revived after edit and undo')
                    return back
                initial=measure('start')
                for n in range(24):
                    if n % 2: time.sleep(7)
                    if n in (0,1,6,12,18,22,23): type_undo(str(n))
                    after=measure('return-'+str(n),'switch')
                    require(after['gen']>initial['gen'] and not after['current'] and after['bars']==initial['bars'] and
                            after['images']==initial['images'] and after['math']==initial['math'],'stale resource or document')
                    initial=after
                    time.sleep(2.5)
                for idle in range(3):
                    time.sleep(15)
                    measure('idle-'+str(idle))
                clean=measure('unloaded','unload')
                require(not clean['loaded'] and clean['disposed'] and not any(clean['services']+clean['queues']) and
                        not clean['bars'] and not clean['compositions'],'stale service')
                expected_loaded=False
                type_undo('without-plugin')
                retired=measure('retired','retired')
                require(retired['rev']==clean['rev'] and retired['gen']==clean['gen'] and
                        retired['refusal']=='SOURCE_UNBOUND' and not retired['current'],'late observer or transaction')
            if suite=='content-fold-profile':
                profile_rows=[]
                def prof(tag,action='snapshot',edit=False):
                    require(owned() and current() and gui.GetForegroundWindow()==h,'invalid active host')
                    command.write_text(json.dumps(dict(id=tag,action=action)),encoding='utf8')
                    state=wait(lambda: d if (d:=current()) and (d.get('foldState') or {}).get('ack')==tag else None,10)
                    require(state['normalizedBufferMatchesDisk']!=edit and doc.read_bytes()==source_before,'profile source: '+tag)
                    row=state['foldState']['proof']
                    row.update(tag=tag,loaded=state['loaded'],rss=sum(p.memory_info().rss for p in [owner,*owner.children(recursive=True)] if p.is_running()))
                    profile_rows.append(row)
                    (vault/'profile.json').write_text(json.dumps(profile_rows,indent=2))
                    return row
                for phase in ['active','control']:
                    prof(phase+'-start','profile-start')
                    time.sleep(1)
                    for n in range(3):
                        label=phase+str(n)
                        prof(label+'-focus','edit-code')
                        time.sleep(.65)
                        keys(c.VK_SPACE)
                        prof(label+'-input',edit=True)
                        # Let the native code history transaction settle before Ctrl+Z.
                        time.sleep(1.1)
                        keys(c.VK_CONTROL,ord('Z'))
                        wait(lambda: current() and current()['normalizedBufferMatchesDisk'],4)
                        prof(label+'-undo')
                    last=prof(phase+'-end','profile-stop')
                    require(not last['activeHooks'] and last['images']['rendered']==18 and 'warmDecodeMs' in last['images'],'profile residue or decode failure')
                    if phase=='active':
                        prof('unload','unload')
                        wait(lambda: current() and not current()['loaded'],6)
                        expected_loaded=False
                require(len(last['sessions'])==6 and all('secondFrame' in r for r in last['sessions']),'missing samples')
            if suite=='content-fold-download':
                evidence={}
                media=vault/'Content-Fold.assets'
                def inventory():
                    files={}
                    for f in media.rglob('*') if media.exists() else ():
                        require(f.resolve().is_relative_to(vault) and not f.is_symlink(),'unexpected output')
                        if f.is_file(): files[str(f.relative_to(media))]=hashlib.sha256(f.read_bytes()).hexdigest()
                    return files
                def mark(name,action='status',delay=.6):
                    require(owned() and current() and gui.GetForegroundWindow()==h,'fixture only')
                    command.write_text(json.dumps(dict(id=name,action='transfer-'+action)),encoding='utf8')
                    wait(lambda: ((current() or {}).get('foldState') or {}).get('ack')==name,6)
                    time.sleep(delay)
                    state=wait(current,4)
                    require(owned() and state['normalizedBufferMatchesDisk'] and doc.read_bytes()==source_before,'download changed Markdown')
                    facts=state['foldState']
                    evidence[name]=dict(proof=facts['proof'],tasks=facts['tasks'],disk=inventory(),loaded=state['loaded'],errors=state['errors'])
                    (vault/('download-reopen.json' if reopen else 'download.json')).write_text(json.dumps(evidence,ensure_ascii=False,indent=2),encoding='utf8')
                    return evidence[name]
                def states(record): return [t[0] for t in record['tasks']]
                if not reopen:
                    mark('start','held')
                    hold=mark('running')
                    require(hold['proof']['running'] and len(hold['proof']['started'])==2 and states(hold)==['running'],'batch not running')
                    command.write_text(json.dumps(dict(id='also-copy',action='numbered')),encoding='utf8')
                    wait(lambda: len(current()['foldState']['tasks'])==2,5)
                    require(sorted(states(mark('parallel')))==['running','success'],'concurrent rows')
                    mark('cancel','cancel')
                    stopped=mark('cancelled')
                    require(len(stopped['proof']['aborts'])==2 and 'cancelled' in states(stopped) and not stopped['disk'],'cancel left data')
                    wait(lambda: not current()['foldState']['tasks'],6)
                    mark('failed','failed',1.2)
                    failed=mark('offline')
                    require(states(failed)==['error'] and sorted(failed['proof']['attempts'].values())==[2,2] and not failed['disk'],'retry limit')
                    click_fixture(failed['proof']['close'])
                    require(not states(mark('dismissed')),'dismiss failed')
                    mark('retarget','held')
                    prior=mark('before-switch')
                    require(prior['proof']['running'],'no request to switch')
                    command.write_text(json.dumps(dict(id='switch-transfer',action='switch')),encoding='utf8')
                    wait(lambda: target()==h and (d:=current()) and (d.get('foldState') or {}).get('switched') and d['normalizedBufferMatchesDisk'],18)
                    mark('release','release')
                    wait(lambda: current() and any(r[0]!='running' for r in current()['foldState']['tasks']),15)
                    late=mark('late')
                    require(prior['proof']['generation']!=late['proof']['generation'] and not late['disk'] and
                            not late['proof']['running'] and 'success' not in states(late),'late write')
                    require((vault/'Second.md').read_bytes()==source_before.replace(b'END-CODE',b'END-SECOND'),'second changed')
                    mark('pending','held')
                    require(len(mark('pre-unload')['proof']['started'])==2,'pending transfer')
                    mark('unload','stop')
                    clean=mark('clean')
                    require(not clean['loaded'] and not clean['tasks'] and not clean['disk'] and
                            len(clean['proof']['aborts'])==2 and not clean['proof']['running'],'unload transfer residue')
                else:
                    mark('retry','retry')
                    wait(lambda: current() and any(row[0]!='running' for row in current()['foldState']['tasks']),15)
                    result=mark('done')
                    require(states(result)==['success'] and len(result['disk'])==2 and
                            sorted(result['proof']['attempts'].values())==[2,2] and len(result['proof']['complete'])==2,'actual retry')
                    wait(lambda: not current()['foldState']['tasks'],6)
                    require(inventory()==result['disk'],'unstable result')
            if suite=='content-fold-autoswitch':
                if not reopen:
                    auto=observe('pre-switch','policy')['proof']
                    require(all(x['effective']['storageMode']=='source' and x['effective']['syncTiming']=='save'
                                for x in auto['settings']),'persistence mode')
                    observe('edit','edit-code')
                    keys(c.VK_SPACE)
                    require(observe('input',changed=True)['buffer']!=expanded['buffer'],'no edit')
                    command.write_text(json.dumps(dict(id='away',action='switch')),encoding='utf8')
                    wait(lambda: target()==h and (d:=current()) and (d.get('foldState') or {}).get('switched')
                         and d['normalizedBufferMatchesDisk'],16)
                    time.sleep(3)
                    result=observe('return-policy','policy',True)['proof']
                    (vault/'auto.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf8')
                    (vault/'auto-steps.json').write_bytes((vault/'steps.json').read_bytes())
                    require(doc.read_bytes()!=source_before and current()['normalizedBufferMatchesDisk'],'no native save')
                    require((vault/'Second.md').read_bytes()==source_before.replace(b'END-CODE',b'END-SECOND'),'other file changed')
                else:
                    auto=json.loads((vault/'auto.json').read_bytes())
                    again=observe('auto-reopen','policy')['proof']
                    require(auto['text']==again['text'] and auto['settings']==again['settings'],'ownership changed across reopen')
            if suite=='content-fold-auto':
                sentinel=vault/'Content-Fold.numbered.md'
                copy=vault/'Content-Fold (1).numbered.md'
                require(sentinel.read_bytes()==b'preserve this copy','sentinel mismatch')
                if not reopen:
                    initial=observe('auto-policy','policy')['proof']
                    require(all(x['effective']['storageMode']=='source' and x['effective']['syncTiming']=='save'
                                for x in initial['settings']),'auto source policy')
                    observe('copy','numbered')
                    require(sentinel.read_bytes()==b'preserve this copy' and copy.is_file() and
                            doc.read_bytes()==source_before and current()['normalizedBufferMatchesDisk'],'exclusive copy')
                    old=copy.read_bytes()
                    activated=observe('service-on','auto-on')['proof']
                    require(activated['available'] and activated['enabled'],'native auto service unavailable')
                    observe('auto-caret','edit-code')
                    keys(c.VK_SPACE)
                    typed=observe('auto-input',changed=True)
                    require(typed['buffer']!=expanded['buffer'],'input missing')
                    start_idle=time.monotonic()
                    while time.monotonic()-start_idle<38 and doc.read_bytes()==source_before:
                        require(owned() and target()==h,'unexpected switch while waiting for autosave')
                        time.sleep(.5)
                    time.sleep(2.8)
                    reset=observe('service-off','auto-off',True)['proof']
                    require(reset['restored']==activated['original'],'auto setting restoration')
                    auto=observe('auto-result','policy',True)['proof']
                    (vault/'auto.json').write_text(json.dumps(auto,ensure_ascii=False,indent=2),encoding='utf8')
                    require(doc.read_bytes()!=source_before and current()['normalizedBufferMatchesDisk'] and copy.read_bytes()==old and
                            sentinel.read_bytes()==b'preserve this copy','native auto-save or numbered copy mismatch')
                    require(all(x['summary']['managedCount']>0 for x in auto['settings']),'unowned automatic save')
                    (vault/'auto-steps.json').write_bytes((vault/'steps.json').read_bytes())
                else:
                    auto=json.loads((vault/'auto.json').read_bytes())
                    again=observe('auto-reopen','policy')['proof']
                    require(auto['text']==again['text'] and auto['settings']==again['settings'] and copy.is_file(),'auto reopen')
            if suite=='content-fold-marker-refusal':
                file=config/'inkchapter'/'paragraph-layout'/'by-key'/(hashlib.sha256(doc.name.encode()).hexdigest()+'.json')
                require(file.read_bytes()==b'not-a-valid-sidecar' and doc.read_bytes()==source_before,'overwrote untrusted sidecar')
                before=observe('denied','policy')['proof']
                require(before['text']==source_before.decode('utf8'),'migration not refused')
                conflict=observe('migration-conflict','marker-conflict')['proof']
                require(conflict['preserved'] and not conflict['allowed'] and file.read_bytes()==b'not-a-valid-sidecar','conflict not preserved')
                clean=observe('unloaded','unload')
                require(not clean['loaded'] and file.read_bytes()==b'not-a-valid-sidecar' and
                        doc.read_bytes()==source_before,'unload dropped sentinel')
            if suite=='content-fold-markers':
                before=(vault/'before.md').read_text(encoding='utf8')
                expected=before.replace('<!-- inkchapter:paragraph-indent=2 -->正文缩进','正文缩进')
                require(before!=expected,'missing authorized marker')
                marker=observe('migration-reopened' if reopen else 'migration','policy',True)['proof']
                require(marker.get('text')==expected,'unexpected migration diff')
                sidecars=list((config/'inkchapter'/'paragraph-layout').rglob('*.json'))
                require(len(sidecars)==1 and sidecars[0].resolve().is_relative_to(config.resolve()),'sidecar identity')
                file=sidecars[0]
                payload=json.loads(file.read_bytes())
                require(payload['documentKey']==marker['key'] and len(payload['paragraphOverrides'])==1,'override identity')
                if not reopen:
                    keys(c.VK_CONTROL,ord('S'))
                    time.sleep(2.8)
                    require(doc.read_bytes()==expected.encode('utf8'),'marker disk diff')
                    (vault/'sidecar-before.json').write_bytes(file.read_bytes())
                    observe('retire-marker','unload',True)
                    time.sleep(1)
                    require(not current()['loaded'] and file.read_bytes()==(vault/'sidecar-before.json').read_bytes() and
                            doc.read_bytes()==expected.encode('utf8'),'unload touched persisted layout')
                    (vault/'marker-steps.json').write_bytes((vault/'steps.json').read_bytes())
                else:
                    require(doc.read_bytes()==expected.encode('utf8') and payload['paragraphOverrides']==
                            json.loads((vault/'sidecar-before.json').read_bytes())['paragraphOverrides'],'reopened override')
            if suite=='content-fold-eol':
                previous=(vault/'before.md').read_bytes()
                separator=b'\r\n' if b'\r\n' in previous else b'\r'
                require(b'\n' not in previous.replace(separator,b'') and separator in previous,'fixture EOL')
                def eol_snapshot(tag):
                    facts=observe(tag,'policy',True)['proof']
                    (vault/(tag+'.json')).write_text(json.dumps(facts,ensure_ascii=False,indent=2),encoding='utf8')
                    require(all(x['effective']['storageMode']=='source' and x['effective']['syncTiming']=='save'
                                for x in facts['settings']),'expected save strategy')
                    return facts
                if not reopen:
                    eol_snapshot('initial-eol')
                    keys(c.VK_CONTROL,ord('S'))
                    time.sleep(2.8)
                    eol_snapshot('saved-eol')
                    (vault/'first.md').write_bytes(doc.read_bytes())
                else:
                    reopened=eol_snapshot('reopened-eol')
                    saved=json.loads((vault/'saved-eol.json').read_bytes())
                    require(reopened['text']==saved['text'] and saved['settings']==reopened['settings'] and
                            doc.read_bytes()==(vault/'first.md').read_bytes(),'EOL reopened')
            if suite=='content-fold-external':
                def fact(label):
                    state=observe(label,'policy',True)
                    require('settings' in state['proof'],'policy snapshot')
                    return state['proof']
                if reopen:
                    again=fact('reopened-policy')
                    before=json.loads((vault/'confirmed.json').read_bytes())
                    require(again['text']==before['text'] and again['settings']==before['settings'] and
                            current()['normalizedBufferMatchesDisk'],'reopened bytes or ownership')
                else:
                    before=fact('before-conflict')
                    require(all(x['effective']['storageMode']=='source' and x['effective']['syncTiming']=='save'
                                for x in before['settings']),'persistence mode')
                    check()
                    require(doc.read_bytes()==source_before and current()['normalizedBufferMatchesDisk'],'initial content')
                    external=source_before.replace(b'END-MIX',b'END-EXTERNAL')
                    require(external!=source_before,'sentinel')
                    doc.write_bytes(external)
                    keys(c.VK_CONTROL,ord('S'))
                    time.sleep(2.8)
                    (vault/'after-conflict.md').write_bytes(doc.read_bytes())
                    observed=fact('post-conflict')
                    require(b'END-EXTERNAL' in doc.read_bytes(),'native Ctrl+S overwrote external edit')
                    require('END-EXTERNAL' in observed['text'] and current()['normalizedBufferMatchesDisk'],'not reconciled')
                    edit=observe('post-reconcile','commit',True)['proof']
                    require(edit['outcome']=='written' and edit['exact'],'write after reconcile')
                    keys(c.VK_CONTROL,ord('Z'))
                    require(fact('undo')['text']==observed['text'],'reconcile undo')
                    require(observe('final-edit','commit',True)['proof']['exact'],'confirmed edit')
                    keys(c.VK_CONTROL,ord('S'))
                    time.sleep(2.8)
                    confirmed=fact('confirmed')
                    require(current()['normalizedBufferMatchesDisk'] and b'END-EXTERNAL' in doc.read_bytes() and
                            b'END-COMMITTED' in doc.read_bytes(),'lost confirmed changes')
                    (vault/'confirmed.json').write_text(json.dumps(confirmed,ensure_ascii=False,indent=2),encoding='utf8')
                    (vault/'conflict-steps.json').write_bytes((vault/'steps.json').read_bytes())
            if suite=='content-fold-clear':
                def inspect_clear(label):
                    row=observe(label,'policy',True)
                    proof=row['proof']
                    require(proof.get('active') and not proof['pending'] and proof['key'],'inactive document or unsettled save')
                    require('## 2.5 手工编号' in proof['text'],'manual heading changed')
                    return proof
                if reopen:
                    saved=json.loads((vault/'managed.json').read_bytes())
                    again=inspect_clear('reopened-policy')
                    require(again['text']==saved['text'] and again['settings'][0]['owners']==saved['settings'][0]['owners'] and
                            current()['normalizedBufferMatchesDisk'],'ownership lost on reopen')
                else:
                    inspect_clear('initial-policy')
                    edit=observe('commit','commit',True)['proof']
                    require(edit['outcome']=='written' and edit['exact'],'commit failed')
                    keys(c.VK_CONTROL,ord('S'))
                    time.sleep(2.8)
                    saved=inspect_clear('managed')
                    disk=doc.read_bytes()
                    require(saved['settings'][0]['summary']['managedCount']>0 and current()['normalizedBufferMatchesDisk'],'save missed owner')
                    (vault/'managed.json').write_text(json.dumps(saved,ensure_ascii=False,indent=2),encoding='utf8')
                    keys(c.VK_CONTROL,0xBE)
                    def setting_click(kind):
                        ui=observe('setting-'+kind,'setting-'+kind,True)['settings']
                        target=ui['targets'][kind]
                        require(target and target[2],'setting unreachable: '+kind)
                        click_fixture(target[1])
                    ui=observe('settings',changed=True)['settings']
                    if not ui['targets']['rules']: setting_click('heading')
                    setting_click('rules')
                    setting_click('clear')
                    cleaned=inspect_clear('cleaned')
                    before=source_before.decode('utf8').replace('END-CODE','END-COMMITTED')
                    require(cleaned['text']==before and cleaned['settings'][0]['summary']['managedCount']==0,'clean changed non-owned text')
                    require(doc.read_bytes()==disk,'unexpected disk write')
                    keys(c.VK_ESCAPE)
                    observe('closed-settings',changed=True)
                    keys(c.VK_CONTROL,ord('Z'))
                    time.sleep(1.4)
                    undo=inspect_clear('restored')
                    require(undo['text']==saved['text'] and undo['settings'][0]['owners']==saved['settings'][0]['owners'] and
                            doc.read_bytes()==disk,'undo lost text or ownership')
                    (vault/'clear-steps.json').write_bytes((vault/'steps.json').read_bytes())
            if suite=='content-fold-save':
                def policy(label,changed=False):
                    proof=observe(label,'policy',changed)['proof']
                    require(all(x['effective']['storageMode']=='source' and x['effective']['syncTiming']=='save'
                                for x in proof['settings']),'policy not source/save')
                    require(not proof['pending'],'unsettled save')
                    return proof
                if reopen:
                    saved=json.loads((vault/'saved.json').read_bytes())
                    again=policy('policy-reopened')
                    require(saved['text']==again['text'] and saved['settings']==again['settings'],'reopen mismatch')
                else:
                    policy('initial')
                    conflict=observe('conflict','disk-conflict')['proof']
                    require(conflict['outcome']=='SOURCE_DISK_CONFLICT' and conflict['preserved'],'external file')
                    time.sleep(1)
                    edit=observe('commit','commit',True)['proof']
                    require(edit['outcome']=='written' and edit['exact'],'recovered write')
                    keys(c.VK_CONTROL,ord('Z'))
                    require(observe('undo')['buffer']==expanded['buffer'],'recovery undo')
                    edit=observe('changed','commit',True)['proof']
                    require(edit['outcome']=='written' and edit['exact'],'edit before save')
                    keys(c.VK_CONTROL,ord('S'))
                    time.sleep(2.8)
                    first=policy('first',True)
                    one=doc.read_bytes()
                    (vault/'first.md').write_bytes(one)
                    (vault/'saved.json').write_text(json.dumps(first,ensure_ascii=False,indent=2),encoding='utf8')
                    keys(c.VK_CONTROL,ord('S'))
                    time.sleep(2.8)
                    second=policy('second',True)
                    (vault/'second-save.md').write_bytes(doc.read_bytes())
                    require(one==doc.read_bytes() and first['text']==second['text'] and
                            first['settings']==second['settings'],'second save changed text or ownership')
                    require(current()['normalizedBufferMatchesDisk'] and b'END-COMMITTED' in one,'disk readback')
                    (vault/'save-steps.json').write_bytes((vault/'steps.json').read_bytes())
            if suite=='content-fold-owner':
                a=observe('owner','guard')['proof']
                require(a['active'] and a['missing']['activePath'] and not a['missing']['editorPath'] and
                        a['unbound']=='SOURCE_UNBOUND' and a['replaced']=='STALE_SOURCE' and a['unchanged'], 'identity refusal')
                observe('roundtrip','switch')
                late=observe('expired','expired')['proof']
                require(late['generation']!=late['oldGeneration'] and not late['oldCurrent'] and late['outcome']=='STALE_SOURCE','stale reopen')
                edit=observe('committed','commit',True)['proof']
                require(edit['outcome']=='written' and edit['exact'] and doc.read_bytes()==source_before,'one buffer transaction')
                keys(c.VK_CONTROL,ord('Z'))
                require(observe('undone')['buffer']==expanded['buffer'],'undo did not restore original')
            if suite=='content-fold-notice':
                tasks=observe('numbered','numbered')['tasks']
                require(len(tasks)==1 and tasks[0][0]=='success','numbered export status')
                wait(lambda: not current()['foldState']['tasks'],6)
                observe('expired')
        if suite in ('export', 'long-png', 'content-fold-export','content-fold-image-export'):
            before = doc.read_bytes()
            print('loaded', data['resources']['main.js'], data['images'], data.get('toc'), flush=True)
            failures=[]
            jobs = [('docx',652,'result',None),('html',547,'result',None),
                    ('pdf',517,'result',None),('png',608,'result',None)]
            if suite == 'content-fold-export':
                (vault/'out').mkdir()
                jobs = [(ext,y,stem,None) for stem in ('expanded','folded') for ext,y,_,_ in jobs]
            if suite == 'long-png':
                jobs = [('png',608,'result-1600',800),('png',608,'result-2400',1200)]
            for ext,y,stem,width in jobs:
                if suite == 'content-fold-export' and stem == 'folded' and ext == jobs[0][0]:
                    folded = observe('folded','fold')
                    require(folded['fences'][0]['preview']=='10', 'batch code command')
                if width is not None:
                    layout = {'width':width,'scale':2,'horizontal':48,'vertical':40,'paper':'A4',
                              'landscape':False,'margin':25,'background':'light','caption':87.5,
                              'gap':6,'group':16,'bodyWidth':0,'bodyFont':0}
                    token = 'layout-'+str(width)
                    command.write_text(json.dumps({'id':token,'layout':layout}),encoding='utf8')
                    wait(lambda: (d if (d:=current()) and d.get('layoutAck')==token else None),5)
                if suite=='content-fold-image-export':
                    ui=current()['foldState']['imageUI']
                    if not ui['panel']:
                        if not ui['count']:
                            ui=select('selected-'+ext)
                        pick(ui,'显示宽度')
                        snap('width-'+ext)
                    preview=snap('preview-'+ext,'preview-width')
                    require(preview['labels']=='37px' and abs(preview['pics'][0]['rect'][2]-37)<1,'uncommitted draft before '+ext)
                activate_fixture()
                try:
                    export(h,pid,check,ext,y,stem)
                except TimeoutError as error:
                    check()
                    failures.append((ext,str(error),current().get('errors')))
                    print(failures[-1],flush=True)
                require(before==doc.read_bytes(), 'source changed during '+ext)
                if suite == 'content-fold-export':
                    state = current()
                    require(state and state['normalizedBufferMatchesDisk'], 'editor changed during '+ext)
                    projected = state['foldState']['fences'][0]['folded']
                    require(projected == (stem=='folded'), 'fold changed during '+ext)
                    data.setdefault('exports',[]).append([stem,ext,state['bufferSha256'],projected])
                if suite=='content-fold-image-export':
                    state=current()
                    require(state and state['normalizedBufferMatchesDisk'] and state['bufferSha256']==expanded['buffer'],'buffer after '+ext)
                    data.setdefault('exports',[]).append([stem,ext,state['bufferSha256']])
                out=vault/'out'/(stem+'.'+ext)
                if suite=='content-fold-image-export' and ext=='png' and out.exists():
                    from PIL import Image, ImageChops
                    with Image.open(out) as png:
                        # The isolated fixture is a green 240px left, 100px centre,
                        # 120px right, 100px embedded centre on a 1200px / 2x canvas.
                        rgb=png.convert('RGB')
                        mask=ImageChops.multiply(ImageChops.subtract(rgb.getchannel('G'),rgb.getchannel('R')).point(lambda x:255 if x>15 else 0),
                                                 ImageChops.subtract(rgb.getchannel('G'),rgb.getchannel('B')).point(lambda x:255 if x>1 else 0))
                        bands=[]
                        for y in range(png.height):
                            row=mask.crop((0,y,png.width,y+1)).getbbox()
                            if row and row[2]-row[0]>90:
                                if not bands or y>bands[-1][1]+2:
                                    bands.append([y,y,row[0],row[2]])
                                else:
                                    bands[-1][1]=y
                                    bands[-1][2]=min(bands[-1][2],row[0])
                                    bands[-1][3]=max(bands[-1][3],row[2])
                        data['imageBands']=[b for b in bands if b[1]-b[0]>30]
                        require([b[2:] for b in data['imageBands']]==[[96,576],[1100,1300],[2064,2304],[1100,1300]],'clipped or displaced PNG images: '+str(data['imageBands']))
                if out.exists():
                    print(ext, out.stat().st_size,flush=True)
            require(not failures,str(failures))
        data.update(pid=pid,hwnd=h,reopened=reopen,exportCalls=(current() or {}).get('exportCalls', []))
        return data
    finally:
        if shared:
            state=wait(lambda: current(False),5)
            require(owned() and h!=shared['hwnd'] and shared['hwnd'] in windows(pid) and
                    state['path'] in {str(f) for f in owned_docs} and state['normalizedBufferMatchesDisk'] and
                    gui.GetWindowText(h) in [Path(state['path']).name+suffix for suffix in (' - Typora','\u2022 - Typora')],'shared cleanup identity')
            gui.PostMessage(h,c.WM_CLOSE,0,0)
            wait(lambda: not gui.IsWindow(h),10)
            (vault/'shared-cleanup.json').write_text(json.dumps(dict(pid=pid,created=born,hwnd=h,closed=True,peer=shared['hwnd'],path=state['path'])))
        else:
            cleanup_session(process, owner, born, lambda: current(False), source_before)


if __name__ == '__main__':
    if hasattr(signal,'SIGBREAK'):
        signal.signal(signal.SIGBREAK, signal.default_int_handler)
    prepare()
    readback_only=suite=='content-fold-repair' and (vault/'expected.md').is_file()
    result = verify_reloads() if suite=='content-fold-reload' else session()
    if ux and result['mode']=='restart':
        command.write_text(json.dumps(dict(id='reopening',action='snapshot')),encoding='utf8')
        result['secondSession']=session(True)
    if not enabled and not ux and suite not in ('content-fold-insertion-control','content-fold-native','content-fold-resize-control','content-fold-move-control'):
        result = session(True)
    if suite=='content-fold-protect' and 'blockedByHostInteraction' not in result:
        command.write_text(json.dumps(dict(id='reopening',action='snapshot')),encoding='utf8')
        result['secondSession']=session(True)
    if not readback_only and not (suite=='content-fold-project' and (vault/'open-check.txt').is_file()) and suite in ('content-fold-profiles','content-fold-project','content-fold-gallery','content-fold-interface','content-fold-scopes','content-fold-presets','content-fold-duplicate','content-fold-formula','content-fold-reorder','content-fold-image-save','content-fold-repair','content-fold-clear','content-fold-save','content-fold-external','content-fold-eol','content-fold-markers','content-fold-auto','content-fold-autoswitch','content-fold-download'):
        if suite in ('content-fold-markers','content-fold-download','content-fold-scopes'):
            # Unload disables the plugin in this disposable vault. Do not replay the command at startup.
            command.write_text(json.dumps(dict(id='reopening',action='snapshot')),encoding='utf8')
            flags=json.loads((config/'plugins.json').read_bytes())
            require(set(flags)<={'ic.observer','ranzhi.inkchapter'} and flags.get('ic.observer'),'unexpected plugins')
            flags['ranzhi.inkchapter']=True
            (config/'plugins.json').write_text(json.dumps(flags))
        if suite=='content-fold-interface':launch_args.insert(0,'--force-device-scale-factor=1')
        result['secondSession']=session(True)
    (vault/'host.json').write_text(json.dumps(result,ensure_ascii=False,indent=2), encoding='utf8')
