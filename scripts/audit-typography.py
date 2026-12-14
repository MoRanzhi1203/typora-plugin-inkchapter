"""Inspect real academic-mixed exports. Run on Windows with Word and Edge."""
import io
import json
import subprocess
import sys
from pathlib import Path
from zipfile import ZipFile
from lxml import etree as ET
from PIL import Image, ImageOps
from playwright.sync_api import sync_playwright
from win32com.client import DispatchEx

base = Path(sys.argv[1]).resolve()
out = base.parent / (base.name + '-audit')
out.mkdir(exist_ok=True)
report = {}


def word():
    path = base.with_suffix('.docx')
    with ZipFile(path) as z:
        styles = ET.fromstring(z.read('word/styles.xml'))
        doc = ET.fromstring(z.read('word/document.xml'))
    for style in styles.findall('{*}style'):
        key = style.get('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}styleId')
        if key in ('Heading4', 'Heading6', 'ImageCaption', 'TableCaption'):
            report[key] = [(ET.QName(e).localname, e.get('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}val', 'on')) for e in style.findall('{*}rPr/*')]
    captions = [p for p in doc.findall('{*}body/{*}p') if p.find('{*}pPr/{*}pStyle') is not None
                and p.find('{*}pPr/{*}pStyle').get('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}val') in ('ImageCaption', 'TableCaption', 'CodeCaption')]
    report['captionBoldRuns'] = [p.findtext('.//{*}t') for p in captions if p.findall('.//{*}rPr/{*}b')]
    app = DispatchEx('Word.Application')
    app.Visible = False
    app.DisplayAlerts = 0
    d = None
    try:
        d = app.Documents.Open(str(path), ReadOnly=True, AddToRecentFiles=False)
        d.Repaginate()
        report['build'] = app.Build
        report['paragraphs'] = []
        for i in range(1, min(64, d.Paragraphs.Count + 1)):
            r = d.Paragraphs(i).Range
            if r.Information(12) or not r.Text.strip():
                continue
            fmt = r.ParagraphFormat
            report['paragraphs'].append([str(r.Style), r.Text[:22], r.Font.NameAscii, r.Font.NameFarEast,
                                         r.Font.Size, r.Font.Bold, r.Font.Italic, r.Font.Color,
                                         fmt.Alignment, fmt.CharacterUnitFirstLineIndent,
                                         fmt.SpaceBefore, fmt.SpaceAfter, fmt.LineSpacing])
        t = d.Tables(1)
        report['table'] = [[c.Range.Text.strip('\r\x07'), c.Range.Font.Size, c.Range.Font.Bold,
                            c.Range.ParagraphFormat.Alignment, c.VerticalAlignment, c.TopPadding,
                            c.LeftPadding, c.Width] for c in [t.Cell(i,j) for i in (1,2) for j in (1,2,3)]]
        report['footnotes'] = d.Footnotes.Count
        report['fields'] = [(f.Code.Text, f.Result.Text) for f in d.Fields]
    finally:
        if d is not None:
            d.Close(False)
        app.Quit(False)


def browser():
    with sync_playwright() as p:
        b = p.chromium.launch(channel='msedge', headless=True)
        try:
            page = b.new_page()
            page.route('**/*', lambda route: route.abort() if route.request.url.startswith('http') else route.continue_())
            page.goto(base.with_suffix('.html').as_uri())
            page.context.set_offline(True)
            page.reload()
            page.evaluate('document.fonts.ready')
            report['html'] = page.evaluate("""() => {
              const result={}
              for (const sel of ['h1','h4','h6','[role=caption]','table','th','td','td:nth-child(2)','td:nth-child(3)',
                '.md-toc-inner','.footnote-line span:nth-child(2)','.footnotes li','.md-math-block [data-equation-number]',
                '.md-math-block > span:last-child','[data-document-role=references]']) {
                const e=document.querySelector('#write '+sel)
                if(!e) continue
                const s=getComputedStyle(e)
                let opacity=1
                for(let p=e;p;p=p.parentElement) opacity*=Number(getComputedStyle(p).opacity)
                result[sel]=[e.textContent.slice(0,20),s.fontFamily,s.fontSize,s.fontWeight,s.fontStyle,s.color,opacity,
                  s.textAlign,s.textIndent,s.lineHeight,s.padding,s.width,s.textDecorationLine]
              }
              result.images=Array.from(document.querySelectorAll('#write img'), i=>[i.naturalWidth,i.width])
              result.math=document.querySelectorAll('mjx-container svg path,mjx-container svg use').length
              result.links=[...document.querySelectorAll('.md-toc a')].map(a=>[a.hash,!!document.getElementById(decodeURIComponent(a.hash.slice(1)))])
              return result
            }""")
        finally:
            b.close()


def pages():
    pdf = str(base.with_suffix('.pdf'))
    report['fonts'] = subprocess.check_output(['pdffonts',pdf]).decode(errors='replace').splitlines()[2:]
    text = subprocess.check_output(['pdftotext','-layout',pdf,'-']).decode('utf8').split('\f')
    report['pages'] = []
    bands = []
    for i, content in enumerate(text,1):
        if not content.strip() and i == len(text):
            break
        data = subprocess.check_output(['pdftoppm','-png','-r','144','-singlefile','-f',str(i),'-l',str(i),pdf])
        image = Image.open(io.BytesIO(data)).convert('RGB')
        w,h=image.size
        # At 144 dpi a 25 mm margin is 142 pixels. Inspect both sides of the printable edge.
        strip = image.crop((0,h-222,w,h-112))
        bands.append(strip)
        report['pages'].append(dict(size=[w,h], ink=ImageOps.invert(image.convert('L')).getbbox(),
                                    tail=content.strip()[-70:],head=content.strip()[:70]))
        image.thumbnail((400,565))
        image.save(out/f'page-{i}.png')
    contact=Image.new('RGB',(bands[0].width,120*len(bands)),'#aaa')
    for i,band in enumerate(bands):
        contact.paste(band,(0,i*120))
    contact.save(out/'edges.png')
    with Image.open(base.with_suffix('.png')) as img:
        img.load()
        report['png'] = [img.size,ImageOps.invert(img.convert('L')).getbbox(),img.convert('RGB').getcolors(1000000) is not None]


for step in (word,browser,pages):
    step()
    (out/'measurements.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
    if step==word:
        print('word',report['captionBoldRuns'],[x[:7] for x in report['paragraphs'] if x[0] in ('标题 4','标题 6')],report['table'],flush=True)
    if step==browser:
        print({k:v for k,v in report['html'].items() if k in ('td','table','.md-toc-inner','.footnote-line span:nth-child(2)','.md-math-block [data-equation-number]')},flush=True)
    if step==pages:
        print('pdf',[(x['ink'],x['tail'][-16:]) for x in report['pages']],report['png'])
