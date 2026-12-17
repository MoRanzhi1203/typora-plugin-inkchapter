"""Read only isolated desktop evidence; use a fresh hidden Word instance for paste and field checks."""
import hashlib
import json
from pathlib import Path
import re
import sys
import time

import psutil
import win32clipboard as clipboard
import win32com.client
import win32con as c


def require(ok, detail):
    if not ok:
        raise RuntimeError(detail)


def instances():
    return [p for p in psutil.process_iter(['name']) if (p.info['name'] or '').lower()=='winword.exe']


def set_clipboard(value, html):
    if html:
        header='Version:0.9\r\nStartHTML:%010d\r\nEndHTML:%010d\r\nStartFragment:%010d\r\nEndFragment:%010d\r\n'
        prefix=b'<html><body><!--StartFragment-->'
        suffix=b'<!--EndFragment--></body></html>'
        start=len(header%(0,0,0,0))
        first=start+len(prefix)
        last=first+len(value)
        value=(header%(start,last+len(suffix),first,last)).encode()+prefix+value+suffix+b'\0'
    clipboard.OpenClipboard()
    try:
        clipboard.EmptyClipboard()
        if html:clipboard.SetClipboardData(clipboard.RegisterClipboardFormat('HTML Format'),value)
        else:clipboard.SetClipboardText(value.decode('utf8'),c.CF_UNICODETEXT)
    finally:clipboard.CloseClipboard()


def paste(word, directory):
    metadata=json.loads((directory/'host.json').read_bytes())
    records={}
    for label,name in [('plain','plain.txt'),('html','fragment.html'),('numbered','numbered.md'),('source','Content-Fold.md')]:
        item=directory/name
        require(item.resolve()==item,'redirected sample')
        raw=item.read_bytes()
        digest=hashlib.sha256(raw).hexdigest()
        require(metadata['clipboard'][label]==digest,'changed clipboard evidence')
        if label=='html':
            links=re.findall(r' (?:src|href)="([^"]+)"',raw.decode())
            require(links==[(directory/'Content-Fold.assets'/n).as_uri() for n in ('large.png','small.png')], 'unexpected link')
            require(b'<script' not in raw.lower() and b'<object' not in raw.lower(),'unexpected HTML')
        scratch=word.Documents.Add(Visible=False)
        try:
            set_clipboard(raw,label=='html')
            scratch.Range(0,0).PasteSpecial(DataType=10 if label=='html' else 2)
            text=scratch.Content.Text
            condensed=re.sub(r'\s+','',text)
            records[label]=dict(sha=digest,characters=len(text),heading='1.环境准备' in condensed,
                labels=[condensed.count(v) for v in ['(3-1)','(3-2)']],tableCount=scratch.Tables.Count,
                tail='END-CODE' in text,code='echoline-30' in condensed,math='a+b=c' in condensed)
            record=records[label]
            require(record['tail'] and record['code'] and record['heading']==(label!='source'),'word heading or body '+str(record))
            if label in ('plain','html'):require(record['labels']==[1,1],'word formula labels '+str(record))
            else:require(record['math'] and record['labels']==[0,0], 'source formula '+str(record))
            if label=='html':require(record['tableCount']==1,'lost table')
        finally:scratch.Close(False)
    return records


def mixed(word, directory):
    import zipfile
    source=directory/'out'/'professional-professional.docx'
    target=directory/'word-edited.docx'
    review=directory/'word-review.pdf'
    require(source.resolve()==source and not target.exists() and not review.exists(),'Word output boundary')
    digest=hashlib.sha256(source.read_bytes()).hexdigest()
    with zipfile.ZipFile(source) as archive:
        require(archive.testzip() is None and not any('vbaproject' in n.lower() or
                (n.endswith('.rels') and b'TargetMode="External"' in archive.read(n)) for n in archive.namelist()),'external relationships')
    def open_doc(file):
        return word.Documents.Open(str(file),ReadOnly=True,AddToRecentFiles=False,Visible=False,ConfirmConversions=False)
    def heading(d, label):
        # The generated TOC contains the same labels as the body. Search only
        # the paragraphs outside the long table, bounded by its real range.
        t=d.Tables(1).Range
        for part in (d.Range(0,t.Start), d.Range(t.End,d.Content.End)):
            for i in range(1,part.Paragraphs.Count+1):
                paragraph=part.Paragraphs(i)
                if paragraph.OutlineLevel==2 and label in paragraph.Range.Text:
                    return paragraph.Range.Start
        raise RuntimeError('body heading '+label)
    def state(d):
        d.Fields.Update()
        d.Repaginate()
        table=d.Tables(1)
        fields=[(f.Code.Text.strip(),f.Result.Text.strip()) for f in d.Fields]
        txt=d.Content.Text
        return dict(fields=fields,pages=d.ComputeStatistics(2),headings=[heading(d,n) for n in ('表格验收','图式折叠核对','复核材料')],
            footer=d.Sections(1).Footers(1).Range.Text.strip(),header=d.Sections(1).Headers(1).Range.Text.strip(),
            equations=d.OMaths.Count,images=d.InlineShapes.Count,rows=table.Rows.Count,merged=table.Rows(3).Cells.Count,
            footnotes=d.Footnotes.Count,last='END-CODE' in txt,tail='PAGE-ROW-136' in table.Range.Text,
            firstPage=table.Cell(1,1).Range.Information(3),lastPage=table.Cell(137,1).Range.Information(3))
    d=open_doc(source)
    try:
        before=state(d)
        _,start,_=before['headings']
        end=heading(d,'表格验收')
        require(start<end,'initial order')
        d.Range(start,end).Cut()
        dest=heading(d,'复核材料')
        d.Range(dest,dest).PasteAndFormat(16)
        table=d.Tables(1)
        table.Cell(3,1).Merge(table.Cell(3,2))
        d.Sections(1).Headers(1).Range.Text='IC HEADER 32'
        footer=d.Sections(1).Footers(1).Range
        footer.Text='IC PAGE '
        page=d.Sections(1).Footers(1).Range
        page.End=page.End-1
        page.Collapse(0)
        d.Fields.Add(page,33)
        changed=state(d)
        d.SaveAs2(str(target),FileFormat=16,AddToRecentFiles=False)
    finally:d.Close(False)
    d=open_doc(target)
    try:
        after=state(d)
        d.ExportAsFixedFormat(str(review),17,OpenAfterExport=False)
    finally:d.Close(False)
    result=dict(sha=digest,before=before,edited=changed,reopened=after)
    print(json.dumps(result,ensure_ascii=False),flush=True)
    require(digest==hashlib.sha256(source.read_bytes()).hexdigest(),'source modified')
    for entry in [changed,after]:
        require(entry['headings']==sorted(entry['headings']) and entry['rows']==137 and entry['merged']==1 and
                entry['pages']>1 and entry['firstPage']<entry['lastPage'] and entry['images']==2 and entry['equations']>=2 and
                entry['last'] and entry['tail'] and entry['footnotes']==1 and entry['header']=='IC HEADER 32' and
                entry['footer'].startswith('IC PAGE') and [v for k,v in entry['fields'] if 'SEQ' in k]==['1','2'] and
                [v for k,v in entry['fields'] if 'STYLEREF' in k]==['3','3'],'mixed Word state')
    require(all(changed[k]==after[k] for k in ('pages','firstPage','lastPage','fields')),'repagination or field mismatch')
    return result


def final_read(word,directory):
    import zipfile
    item=directory/'out'/'joint.docx'
    review=directory/'joint-word.pdf'
    require(item.resolve()==item and not review.exists(),'unexpected Word file')
    digest=hashlib.sha256(item.read_bytes()).hexdigest()
    with zipfile.ZipFile(item) as package:
        require(package.testzip() is None and not any('vbaproject' in n.lower() or
                (n.endswith('.rels') and b'TargetMode="External"' in package.read(n)) for n in package.namelist()),'external relations')
    d=word.Documents.Open(str(item),ReadOnly=True,AddToRecentFiles=False,Visible=False,ConfirmConversions=False)
    try:
        d.Fields.Update()
        d.Repaginate()
        text=d.Content.Text
        result=dict(sha=digest,pages=d.ComputeStatistics(2),rows=d.Tables(1).Rows.Count,images=d.InlineShapes.Count,
                    equations=d.OMaths.Count,footnotes=d.Footnotes.Count,seq=[f.Result.Text.strip() for f in d.Fields if 'SEQ' in f.Code.Text],
                    markers=[s for s in ['line-35','PAGE-ROW-136','END-CODE'] if s in text])
        require(result['rows']==137 and result['seq']==['1','2'] and result['images']==result['equations']==2 and
                len(result['markers'])==3 and result['footnotes']==1 and result['pages']>1,str(result))
        d.ExportAsFixedFormat(str(review),17,OpenAfterExport=False)
    finally:d.Close(False)
    require(hashlib.sha256(item.read_bytes()).hexdigest()==digest,'input changed')
    return result


mode,folder=sys.argv[1:]
vault=Path(folder)
require(vault.resolve()==vault and vault.parent==Path(__file__).resolve().parents[1]/'artifacts' and
        ((vault.name.startswith('hp-content-fold-copy-') and mode=='paste') or
         (vault.name.startswith('hp-content-fold-publication-') and mode=='mixed') or
         (vault.name.startswith('hp-content-fold-png-guard-') and mode=='final')),'unexpected fixture')
result=vault/('word-'+mode+'.json')
require(not result.exists() and not instances(),'Word already running or output exists')
began=time.time()
word=win32com.client.DispatchEx('Word.Application')
created=instances()
require(len(created)==1 and created[0].create_time()>=began-1 and word.Documents.Count==0,'Word instance identity')
try:
    word.Visible=False
    word.DisplayAlerts=0
    word.AutomationSecurity=3
    output=dict(pid=created[0].pid,version=word.Version,records={'paste':paste,'mixed':mixed,'final':final_read}[mode](word,vault))
finally:
    if word.Documents.Count==0:word.Quit(False)
    del word
    created[0].wait(timeout=12)
with result.open('x',encoding='utf8') as stream:json.dump(output,stream,ensure_ascii=False,indent=2)
