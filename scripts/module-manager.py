"""Windows offline module selector. The trusted Node backend resolves and installs the selection."""
import ctypes
import json
from pathlib import Path
import subprocess
import sys
import tkinter as tk
from concurrent.futures import ThreadPoolExecutor
from tkinter import filedialog, messagebox, simpledialog, ttk

BACKEND = Path(__file__).resolve().with_suffix('.mjs')


def request(payload, desktop=False):
    service = BACKEND.with_name('installer-desktop.mjs') if desktop else BACKEND
    run = subprocess.run(['node', str(service)], input=json.dumps(payload), encoding='utf-8',
                         capture_output=True, cwd=BACKEND.parent.parent,
                         creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        data = json.loads(run.stdout)
    except ValueError as exc:
        raise RuntimeError('无法启动安装服务。请在工程目录检查 Node.js 24 和项目依赖。') from exc
    if run.returncode or 'error' in data:
        raise RuntimeError(data.get('error') or '安装服务异常退出。')
    return data['result']


def brand(window):
    label = ttk.Label(window, text=' 墨章 InkChapter', compound='left', font='TkHeadingFont')
    label.pack(anchor='w', padx=16, pady=(10, 0))

    def refresh(_=None):
        color = ttk.Style(window).lookup('TLabel', 'background') or window.cget('background')
        r, g, b = window.winfo_rgb(color)
        theme = 'dark' if 299*r + 587*g + 114*b < 32768000 else 'light'
        if getattr(label, 'theme', None) == theme:
            return
        source = BACKEND.parent.parent / 'assets' / 'branding' / f'logo-{theme}.png'
        logo = tk.PhotoImage(master=window, file=str(source))
        window.iconphoto(False, logo)
        label.image = logo.subsample(max(1, round(512 / (window.winfo_fpixels('1i') / 3))))
        label.configure(image=label.image)
        label.theme = theme

    label.bind('<<ThemeChanged>>', refresh)
    refresh()


class Manager:
    def __init__(self, root):
        self.root = root
        self.pool = ThreadPoolExecutor(max_workers=1)
        self.busy = False
        self.state = self.review = None
        self.selected = set()
        self.names = {}
        self.details = {}
        root.title('墨章 InkChapter · 模块安装管理')
        brand(root)
        root.protocol('WM_DELETE_WINDOW', self.close)
        root.bind('<Escape>', lambda _: self.close())
        scale = root.winfo_fpixels('1i') / 96
        px = lambda n: round(n * scale)
        self.px = px
        root.minsize(px(575), px(430))
        root.geometry(f'{min(px(810), root.winfo_screenwidth()-40)}x{min(px(650),root.winfo_screenheight()-90)}')
        style = ttk.Style()
        style.configure('Treeview', rowheight=px(25))
        pane = ttk.Frame(root, padding=px(16))
        pane.pack(fill='both', expand=True)
        pane.columnconfigure(0, weight=1)
        pane.rowconfigure(3, weight=1)
        self.location_text = tk.StringVar(root, value='选择文档库中的 .typora 文件夹')
        self.location = ttk.Entry(pane, textvariable=self.location_text, state='readonly', width=1)
        self.location.grid(row=0, column=0, sticky='ew', padx=(0, px(8)))
        self.location.bind('<Configure>', lambda _: self.location.xview_moveto(1))
        self.browse = ttk.Button(pane, text='选择文档库…', command=self.choose)
        self.browse.grid(row=0, column=1, sticky='e')
        self.version = ttk.Label(pane, text='仅更换墨章程序资源。文稿、图库、设置和恢复快照保留。')
        self.version.grid(row=1, column=0, columnspan=2, sticky='w', pady=(px(6), px(10)))
        bar = ttk.Frame(pane)
        bar.grid(row=2, column=0, columnspan=2, sticky='ew', pady=(0, px(8)))
        self.presets = []
        for label, keys in [('当前安装', None), ('仅核心', []), ('写作', ['headings', 'navigation', 'code-fold']),
                            ('论文', ['headings', 'navigation', 'formula', 'figure-caption', 'table-caption', 'word']),
                            ('全部可选模块', 'all')]:
            button = ttk.Button(bar, text=label, command=lambda ids=keys: self.preset(ids))
            button.pack(side='left', padx=(0, px(4)))
            self.presets.append(button)
        grid = ttk.Frame(pane)
        grid.grid(row=3, column=0, columnspan=2, sticky='nsew')
        self.table = table = ttk.Treeview(grid, columns=('name','status','version','required'), show='headings', selectmode='browse')
        for key, label, width in [('name','选择模块',193),('status','安装状态',103),('version','版本',87),('required','必要依赖',190)]:
            table.heading(key, text=label, anchor='w')
            table.column(key, width=px(width), minwidth=px(60), stretch=key in ('name','required'))
        scroll = ttk.Scrollbar(grid, command=table.yview)
        table.configure(yscrollcommand=scroll.set)
        scroll.pack(side='right', fill='y')
        table.pack(side='left', fill='both', expand=True)
        table.bind('<<TreeviewSelect>>', self.explain)
        table.bind('<ButtonRelease-1>', self.click)
        table.bind('<space>', self.toggle)
        self.info = ttk.Label(pane, text='点击第一列或按空格选择，必要依赖将自动补齐。', anchor='w')
        self.info.grid(row=4, column=0, columnspan=2, sticky='ew', pady=px(8))
        self.message = ttk.Label(pane, text='应用前请保存文档并退出 Typora。', anchor='w', justify='left')
        self.message.grid(row=5, column=0, columnspan=2, sticky='ew', pady=(0,px(10)))
        pane.bind('<Configure>', lambda event: [w.configure(wraplength=max(200,event.width-px(40))) for w in (self.message,self.info,self.version)])
        self.rollback = ttk.Button(pane, text='检查上一版本', command=self.review_rollback)
        self.rollback.grid(row=6, column=0, sticky='w')
        self.cancel = ttk.Button(pane, text='关闭', command=self.close)
        self.cancel.grid(row=6, column=0, sticky='e', padx=px(8))
        self.apply = ttk.Button(pane, command=self.proceed)
        self.apply.grid(row=6, column=1, sticky='ew')
        self.delegate_button = ttk.Button(pane, text='授权离线切换…', command=self.delegate)
        self.delegate_button.grid(row=7,column=0,sticky='w',pady=px(6))
        self.migration = ttk.Button(pane, text='检查迁移前设置…', command=self.review_migration)
        self.migration.grid(row=7,column=0,sticky='e',pady=px(6))
        self.revoke_button = ttk.Button(pane, text='撤销授权…', command=self.revoke)
        self.revoke_button.grid(row=7,column=1,sticky='e',pady=px(6))
        self.controls()

    def controls(self):
        for widget in [self.apply, *self.presets]:
            widget.configure(state='disabled' if self.busy or not self.state else 'normal')
        self.delegate_button.configure(state='normal' if self.state and not self.busy and 'recovery' not in self.state else 'disabled')
        for widget in [self.browse,self.cancel,self.revoke_button]:
            widget.configure(state='disabled' if self.busy else 'normal')
        available = not self.busy and self.state and self.state.get('rollbackAvailable')
        self.rollback.configure(state='normal' if available else 'disabled')
        restore = not self.busy and self.state and self.state.get('migrationBackup')
        self.migration.configure(state='normal' if restore else 'disabled')
        recovery = self.state and self.state.get('recovery')
        if recovery:
            for widget in self.presets:
                widget.configure(state='disabled')
        self.apply.configure(text='恢复安装前状态' if recovery else '确认并应用' if self.review else '检查安装方案')

    def close(self):
        if not self.busy:
            self.pool.shutdown(wait=False)
            self.root.destroy()

    def call(self, payload, completed, desktop=False):
        self.busy = True
        self.controls()
        self.message.configure(text='正在构建和校验，请保持 Typora 关闭…' if payload['action']=='apply' else '正在核对…')
        future = self.pool.submit(request, payload, desktop)
        def poll():
            if not future.done():
                self.root.after(60, poll)
                return
            self.busy = False
            try:
                completed(future.result())
            except (OSError, RuntimeError, KeyError, ValueError) as error:
                self.review = None
                if self.state and 'recovery' not in self.state:
                    self.draw()
                self.message.configure(text='未完成：' + str(error))
            self.controls()
        poll()

    def delegate(self):
        if self.busy or not self.state or 'recovery' in self.state:
            return
        instance = simpledialog.askstring('本机离线授权', '输入客户端的实例标识（32 位小写十六进制），只授权本人信任的本机客户端。', parent=self.root)
        if not instance:
            return
        jobs = simpledialog.askstring('允许的组合', '输入本工作区已检查的构建编号，多个用逗号分隔，最多 8 个。仅回滚可留空。', parent=self.root)
        if jobs is None:
            return
        rollback = messagebox.askyesno('回退范围', '允许在已核实的上一版、当前版及本次批准的组合之间回退吗？', default='no', parent=self.root)
        if not jobs.strip() and not rollback:
            return
        future = False
        if Path(self.state['config']).parent.name.startswith('qa-'):
            future = messagebox.askyesno('隔离开发', '允许此工作区同一分支的后续已核验构建用于这个隔离库，直至撤销吗？', default='no', parent=self.root)
        data = dict(config=self.state['config'], instance=instance.strip(), future=future, jobs=jobs.strip().replace('，', ',').split(',') if jobs.strip() else [], allowRollback=rollback)
        data['jobs'] = [job.strip() for job in data['jobs']]
        self.call(dict(data, action='authorize'), self.delegated, desktop=True)

    def delegated(self, result):
        self.grant_id = result['grant']
        duration = '至主动撤销' if result['expires'] == 8640000000000000 else '15 分钟'
        self.message.configure(text='已授权' + duration + '。请记录以下标识，撤销时也需要它。')
        simpledialog.askstring('授权标识', '复制此授权标识供获准的本机终端使用。关闭此框不撤销授权。', initialvalue=self.grant_id, parent=self.root)

    def revoke(self):
        if self.busy:
            return
        grant = simpledialog.askstring('撤销离线授权', '输入要撤销的授权标识：', initialvalue=getattr(self,'grant_id',''), parent=self.root)
        if grant:
            self.call(dict(action='revoke',grant=grant.strip()), lambda _: self.message.configure(text='该项离线授权已撤销。'), desktop=True)

    def choose(self):
        target = filedialog.askdirectory(parent=self.root, title='选择文档库或其中的 .typora 文件夹', mustexist=True)
        if target:
            self.load(Path(target))

    def load(self, folder):
        config = folder if folder.name == '.typora' else folder / '.typora'
        self.review = self.state = None
        self.table.delete(*self.table.get_children())
        self.location_text.set(str(config))
        self.location.xview_moveto(1)
        self.version.configure(text='仅更换墨章程序资源。文稿、图库、设置和恢复快照保留。')
        self.info.configure(text='点击第一列或按空格选择，必要依赖将自动补齐。')
        self.call({'action':'open','config':str(config)}, self.opened)

    def opened(self, state):
        self.state = state
        self.location.xview_moveto(1)
        if 'recovery' in state:
            pending = state['recovery']
            previous = pending['previous'] or '未安装'
            self.version.configure(text='上次安装中断，程序版本尚未确认。')
            self.info.configure(text='恢复目标：' + previous)
            self.message.configure(text='请先保存并退出所有 Typora 窗口。恢复只还原安装前的程序，保留当前设置、文稿和图库。')
            return
        self.details = {item['id']: item for item in state['catalog']}
        self.names = {k:v['name'] for k,v in self.details.items()}
        manifest = state['manifest']
        health = '宿主已启动' if state.get('startup') == 'STARTED' else '尚无启动回执' if state.get('verified') else '未核验安装'
        if state.get('protectedRollback'):
            health = '请先启动验证，或回滚到上次已启动的版本'
        self.version.configure(text=f"墨章 {manifest['version']}   ·   核心 1   ·   Typora ≥ {manifest['minAppVersion']}   ·   社区框架 ≥ {manifest['minCoreVersion']}   ·   {health}")
        self.preset(None)
        first = self.table.get_children()[0]
        self.table.selection_set(first)
        self.table.focus(first)
        self.table.focus_set()

    def names_for(self, ids):
        return '、'.join(self.names.get(k, k) for k in ids) or '无'

    def preset(self, keys):
        if self.busy or not self.state:
            return
        self.selected = set(self.details if keys == 'all' else self.state['requested'] if keys is None else keys)
        self.changed()

    def explain(self, _):
        row = self.table.focus()
        if not self.state or row not in self.details:
            return
        item = self.details[row]
        self.info.configure(text=f"{item['name']}  ·  必要：{self.names_for(item['required'])}  ·  可选：{self.names_for(item['optional'])}")

    def draw(self):
        installed = {m['id']:m['version'] for m in self.state['installed']}
        for key, item in self.details.items():
            automatic = self.review and key in self.review['automatic']
            label = ('☑  ' if key in self.selected else '＋  ' if automatic else '☐  ') + item['name']
            status = '已安装' if key in installed else '未安装'
            if self.review:
                if key in self.review['removed']:
                    status = '将卸载'
                elif automatic:
                    status = '必要依赖'
                elif key in self.review['added']:
                    status = '将安装'
                elif key in installed:
                    status = '保留并更新'
            version = item['version']
            if key in installed and installed[key] != version:
                version = installed[key] + ' → ' + version
            values = (label, status, version, self.names_for(item['required']))
            if self.table.exists(key):
                self.table.item(key, values=values)
            else:
                self.table.insert('', 'end', iid=key, values=values)

    def click(self, event):
        if self.table.identify_column(event.x) == '#1' and self.table.identify_row(event.y):
            self.toggle(event)

    def toggle(self, _):
        row = self.table.focus()
        if self.state and not self.busy and row in self.details:
            self.selected.symmetric_difference_update([row])
            self.changed()
        return 'break'

    def changed(self):
        self.review = None
        self.draw()
        self.message.configure(text=f'已选 {len(self.selected)} 项。检查后显示必要依赖及要卸载的模块。未选择业务模块时仅安装核心。')
        self.controls()

    def review_migration(self):
        if self.busy or not self.state or not self.state.get('migrationBackup'):
            return
        config = self.state['config']
        def reviewed(plan):
            text = (f"将恢复本次安装前的设置（版本 {plan['from']} → {plan['to']}）。\n"
                    "请先退出 Typora。只恢复设置，不恢复文稿。若准备回退程序，请在重新启动前完成回退。\n" + config)
            if messagebox.askyesno('恢复迁移前设置', text, default='no', parent=self.root):
                self.call(dict(config=config, action='restoreMigration', token=plan['token']),
                          lambda _: self.load(Path(config)))
        self.call(dict(config=config, action='previewMigration'), reviewed)

    def review_rollback(self):
        if not self.busy and self.state and self.state.get('rollbackAvailable'):
            self.call(dict(config=self.state['config'], revision=self.state['revision'], action='reviewRollback'), self.reviewed)

    def proceed(self):
        if self.busy or not self.state:
            return
        if 'recovery' in self.state:
            config = self.state['config']
            self.call(dict(config=config, action='recover', token=self.state['recovery']['token']),
                      lambda _: self.load(Path(config)))
            return
        data = dict(config=self.state['config'], revision=self.state['revision'], selected=sorted(self.selected))
        if self.review:
            action = 'rollback' if self.review.get('rollback') else 'apply'
            self.call(dict(data, action=action, token=self.review['token']), self.installed)
        else:
            self.call(dict(data, action='review'), self.reviewed)

    def reviewed(self, plan):
        self.review = plan
        self.selected = set(plan['requested'])
        self.draw()
        if plan.get('rollback'):
            self.message.configure(text='回滚到 ' + plan['version'] + '：' + plan['digest'] + '\n恢复组合：核心、' +
                                   self.names_for(plan['all']) + '。移除：' + self.names_for(plan['removed']) +
                                   '。保留当前设置和文稿，请退出 Typora 后确认。')
            return
        self.message.configure(text='目标：' + self.state['config'] + '\n新增：' + self.names_for(plan['added']) +
                               '。自动依赖：' + self.names_for(plan['automatic']) + '。\n卸载：' + self.names_for(plan['removed']) +
                               '。将重装所选组合，保留用户数据。请先退出 Typora，重新启动后生效。')

    def installed(self, result):
        self.state = self.review = None
        self.table.delete(*self.table.get_children())
        if result['backup']:
            self.location_text.set(result['backup'])
            self.location.xview_moveto(1)
        self.info.configure(text='已安装：核心' + ('、' + self.names_for(result['ids']) if result['ids'] else ''))
        hint = '请重新启动 Typora。' if result['enabled'] else '请启动 Typora，在社区插件中启用墨章。'
        backup = '\n原程序备份：' + result['backup'] if result['backup'] else ''
        self.message.configure(text='程序资源校验通过。' + hint + backup)


def confirm_installation(window, result):
    def names(modules):
        return '、'.join(m['id'] + '@' + m['version'] for m in modules) or '仅核心'
    lines = [result['config'], '实例：' + result['instance'], '本机公钥指纹：' + result['key'],
             '源提交：' + result['head'], '当前：' + names(result['installed']),
             '当前摘要：' + (result['previous'] or '未安装')]
    for item in result['builds']:
        lines.extend(['允许切换到：' + names(item['modules']), '摘要：' + item['digest']])
    if result['allowRollback']:
        lines.append('允许回退；既有恢复点：' + (result['rollback'] or '无'))
    if result.get('source'):
        lines.extend(['隔离库：' + result['source']['profile'], '受信工作区：' + str(Path(__file__).resolve().parent.parent),
                      '分支：' + result['source']['branch'], '来源指纹：' + result['source']['origin'],
                      '直至主动撤销：允许该分支以当前提交为祖先、工具版本与依赖锁一致的后续已检查候选。'])
    else:
        lines.append('授权 15 分钟。')
    lines.extend(['允许反复整包安装、替换和移除未选模块。',
                  '同一 Windows 账户可共用实例。仅信任已核对的代码与来源。确认允许？'])
    window.title('墨章 InkChapter · 核对本库的离线授权')
    brand(window)
    window.geometry('820x540')
    window.minsize(520, 320)
    pane = ttk.Frame(window, padding=16)
    pane.pack(fill='both', expand=True)
    ttk.Label(pane, text='核对操作范围后再决定是否授权；拒绝不会改变安装。').pack(anchor='w')
    frame = ttk.Frame(pane)
    frame.pack(fill='both', expand=True, pady=12)
    text = tk.Text(frame, wrap='char', width=1, height=1, padx=12, pady=8)
    bar = ttk.Scrollbar(frame, command=text.yview)
    text.configure(yscrollcommand=bar.set)
    bar.pack(side='right', fill='y')
    text.pack(fill='both', expand=True)
    text.insert('1.0', '\n\n'.join(lines))
    text.configure(state='disabled')
    def approve():
        print(result['reviewId'], flush=True)
        window.destroy()
    cancel = ttk.Button(pane, text='拒绝', command=window.destroy)
    cancel.pack(side='left')
    cancel.focus_set()
    window.bind('<Escape>', lambda _: window.destroy())
    ttk.Button(pane, text='允许隔离库持续切换' if result.get('source') else '允许本库离线切换 15 分钟', command=approve).pack(side='right')


if __name__ == '__main__':
    ctypes.windll.user32.SetProcessDPIAware()
    window = tk.Tk()
    if sys.argv[1:] == ['--confirm-installation']:
        confirm_installation(window, json.load(sys.stdin))
    else:
        Manager(window)
    window.mainloop()
