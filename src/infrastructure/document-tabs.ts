import * as path from 'path'

export function isRealDocumentTab(tabEl: HTMLElement): boolean {
  const id = tabEl.getAttribute('data-id') ?? ''
  return !id.startsWith('typ://') // '' (Untitled) is a real unsaved doc; typ://… are placeholders
}

export function collectRealTabEls(root: ParentNode = document): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('.typ-tab')).filter(isRealDocumentTab)
}

/** Both entry points wait for actual removal. Never continue through cancellation or a replaced tab. */
export async function closeDocumentTabs(root:ParentNode, next:()=>HTMLElement|undefined,
  dispatch:(tab:HTMLElement)=>Promise<void>, removed?:()=>void) {
  let closed = 0
  for (;closed<500;closed++) {
    const tab = next()
    if (!tab) break
    const id = tab.getAttribute('data-id')
    await dispatch(tab)
    if (tab.isConnected || collectRealTabEls(root).some(el=>el.getAttribute('data-id')===id)) return {closed,cancelled:true}
    removed?.()
  }
  return {closed,cancelled:collectRealTabEls(root).length!==0}
}

type Leaf = {type:string;viewType:string;parent:Group;state:{path:string};view:{isEditor?():boolean}}
type Group = {type:'tabs';activeLeaf:Leaf;children:Leaf[];tabHeader:{containerEl:HTMLElement};removeTab(file:string,tab:HTMLElement):void}
type Split = {type:'split';children:(Split|Group)[]}
type Workspace = {rootSplit:Split;activeLeaf:Leaf;activeFile:string}
type Entry = {group:Group;leaf:Leaf;file:string;tab:HTMLElement;active:boolean;editor:boolean}
const unsafe = ():never=>{ throw Error('UNVERIFIED_TABS') }

/** The community host has one Typora editor. Other core Markdown leaves must be passive views. */
function inspect(ws:Workspace,root:Document) {
  const real = collectRealTabEls(root), remaining = new Set(real), files = new Set<string>(), seen = new Set<Split|Group>()
  const records:Entry[] = []
  const visit = (node:Split|Group) => {
    if (!node || seen.has(node) || seen.size>128 || !Array.isArray(node.children) || !node.children.length) unsafe()
    seen.add(node)
    if (node.type==='split') { node.children.forEach(visit); return }
    if (node.type!=='tabs' || typeof node.removeTab!=='function' || !node.tabHeader.containerEl.isConnected) unsafe()
    const tabs = Array.from(node.tabHeader.containerEl.querySelectorAll<HTMLElement>('.typ-tab'))
    if (tabs.length!==node.children.length || tabs.filter(t=>t.classList.contains('active')).length!==1) unsafe()
    for (const leaf of node.children) {
      const file = leaf.state.path, tab = tabs.find(t=>t.dataset.id===file) ?? unsafe()
      const active = tab.classList.contains('active')
      if (leaf.type!=='leaf' || leaf.parent!==node || !tab.isConnected || active!==(node.activeLeaf===leaf)) unsafe()
      if (leaf.viewType==='core.empty' && !isRealDocumentTab(tab)) continue
      if (leaf.viewType!=='core.markdown' || !remaining.delete(tab) || !path.isAbsolute(file) || !/\.(md|markdown|mdown)$/i.test(file)) unsafe()
      const key = path.resolve(file).toLowerCase(), editor = leaf===ws.activeLeaf
      if (files.has(key) || leaf.view.isEditor?.()!==editor || editor && (!active || path.relative(file,ws.activeFile))) unsafe()
      files.add(key)
      records.push({group:node,leaf,file,tab,active,editor})
    }
  }
  visit(ws.rootSplit)
  if (remaining.size || records.length>64 || records.length && !records.some(row=>row.editor)) unsafe()
  return records.sort((a,b)=>Number(a.editor)-Number(b.editor) || Number(a.active)-Number(b.active))
}

/** Bind native controller objects as well as paths. A reopened document is a different target. */
export function prepareTabs(workspace:unknown,original:string,root:Document=document) {
  const ws = workspace as Workspace, entries = inspect(ws,root)
  if (!entries.length || path.relative(original,ws.activeFile)) unsafe()
  let closed = 0, started = false
  const verify = () => {
    const live = inspect(ws,root)
    if (live.length!==entries.length-closed || live.some((row,i)=>{
      const expected = entries[closed+i]
      return row.tab!==expected.tab || row.group!==expected.group || row.leaf!==expected.leaf || row.file!==expected.file ||
        row.active!==expected.active || row.editor!==expected.editor
    })) unsafe()
  }
  return {
    files:entries.map(e=>e.file),verify,
    async close(guard:(file:string)=>Promise<()=>void>) {
      if (started) unsafe()
      started = true
      let uncertain = false
      try {
        const result = await closeDocumentTabs(root,()=>entries[closed]?.tab,async tab=>{
          const row = entries[closed], authorize = await guard(row.file)
          verify()
          authorize()
          uncertain = true
          row.group.removeTab(row.file,tab)
        },()=>{ closed++; verify(); uncertain = false })
        verify()
        if (!result.cancelled && closed===entries.length) return {status:'TABS_CLOSED_VERIFIED',closed}
      } catch (error) { if (!closed && !uncertain) throw error }
      return {status:uncertain ? 'OUTCOME_UNKNOWN' : 'PARTIAL',closed}
    },
  }
}
