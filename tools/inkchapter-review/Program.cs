using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

// Only this local window can return a selection. No command-line or stdin approval.
internal static class Program
{
    const int Rejected = 20, Cancelled = 21, Failed = 22;

    record Request(string Client, string Key, string Review, string Details, string Deployment, bool Increment = false, bool Migration = false, bool Direct = false);
    static bool Digest(string s) => Regex.IsMatch(s, @"\A[a-f0-9]{64}\z");
    static bool Plain(string s) => s.Length is > 0 and < 16000 &&
        !Regex.IsMatch(s, @"[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]");

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            if (args.Length != 0 || !Environment.UserInteractive) return Failed;
            using var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false, true), false);
            var buffer = new char[65537];
            int length = input.ReadBlock(buffer, 0, buffer.Length);
            if (length == buffer.Length) return Failed;
            var rows = JsonSerializer.Deserialize<Request[]>(buffer.AsSpan(0, length));
            if (rows == null || rows.Length is < 1 or > 3 || rows.Select(r => r.Client).Distinct().Count() != rows.Length ||
                rows.Select(r => r.Key).Distinct().Count() != rows.Length || rows.Select(r => r.Review).Distinct().Count() != rows.Length ||
                rows.Any(r => r.Client is not ("Codex" or "TRAE" or "DSH") || !Digest(r.Key) || !Digest(r.Review) ||
                    !Plain(r.Details) || r.Migration != rows[0].Migration ||
                    r.Direct != rows[0].Direct || r.Direct && (rows.Length != 3 || r.Increment || r.Migration) ||
                    r.Migration && (rows.Length != 3 || r.Increment) || r.Increment != rows[0].Increment ||
                    (r.Increment || r.Migration || r.Direct ? r.Deployment != "" : !Plain(r.Deployment)))) return Failed;
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            ApplicationConfiguration.Initialize();
            return Review(rows);
        }
        catch { return Failed; }
    }

    sealed class ReviewForm : Form
    {
        public bool ActivateOnShow { get; init; }
        protected override bool ShowWithoutActivation => !ActivateOnShow;
    }

    static int Review(Request[] rows)
    {
        bool direct = rows[0].Direct, migration = rows[0].Migration, increment = rows[0].Increment || migration;
        var area = Screen.PrimaryScreen!.WorkingArea;
        using var form = new ReviewForm { ActivateOnShow = direct, Text = direct ? "墨章 · 正式客户端可信设置" : migration ? "墨章 · 受保护源码迁移" : increment ? "墨章 · 增加隔离资源权限" : "墨章 · 隔离验收可信设置", StartPosition = FormStartPosition.CenterScreen,
            Size = new Size(Math.Min(area.Width, 920), Math.Min(area.Height, 760)), MinimumSize = new Size(540, 400),
            AutoScaleMode = AutoScaleMode.Dpi, Padding = new Padding(16), Font = new Font("Microsoft YaHei UI", 10) };
        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 5 };
        foreach (var style in new[] { SizeType.AutoSize, SizeType.AutoSize, SizeType.Percent, SizeType.AutoSize, SizeType.AutoSize })
            layout.RowStyles.Add(new RowStyle(style, 100));
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        form.Controls.Add(layout);
        layout.Controls.Add(new Label { AutoSize = true, Dock = DockStyle.Fill, Padding = new Padding(0, 0, 0, 6),
            Text = (direct ? "请在各标签核对客户端入口、文档范围、权限及自动策略，勾选三端后集中核准。" : migration ? "Codex、TRAE、DSH 共用此源码迁移。请核对提交、文件摘要与原隔离目标。\r\n只核准来源变更；不新增权限，不重新配对。取消则不写入。" : increment ? "选择要增加权限的已有客户端。请在各标签核对新增权限、目录、私仓和分支。" : "选择要信任的客户端。切换下方标签核对各自的指纹、权限和隔离范围。") +
                "\r\n授权持续至撤销；各端独立。获准内容可能发送至外部模型。" });
        var choices = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true };
        var tabs = new TabControl { Dock = DockStyle.Fill };
        var deploy = new CheckBox { Visible = !increment && !direct, AutoSize = true, Dock = DockStyle.Fill, Padding = new Padding(0, 6, 0, 6),
            Text = "另授权所选客户端持续安装及回退已验证的隔离候选（范围见各标签）" };
        var buttons = new FlowLayoutPanel { FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Dock = DockStyle.Fill };
        layout.Controls.Add(choices); layout.Controls.Add(tabs); layout.Controls.Add(deploy); layout.Controls.Add(buttons);
        var cancel = new Button { Text = "取消", AutoSize = true, DialogResult = DialogResult.Cancel };
        var allow = new Button { Text = direct ? "核准三端客户端" : migration ? "核准三端源码迁移" : "允许所选客户端", Enabled = migration, AutoSize = true, DialogResult = DialogResult.OK };
        var reject = new Button { Text = "拒绝", AutoSize = true, DialogResult = DialogResult.No };
        buttons.Controls.Add(cancel); buttons.Controls.Add(reject); buttons.Controls.Add(allow);
        form.CancelButton = cancel; form.AcceptButton = cancel;
        var checks = rows.Select(r => new CheckBox { Text = r.Client, AutoSize = true, Padding = new Padding(4) }).ToArray();
        for (int i = 0; i < rows.Length; i++)
        {
            var row = rows[i]; int index = i;
            if (!migration) choices.Controls.Add(checks[i]);
            var tab = new TabPage(row.Client) { Padding = new Padding(8) };
            tabs.TabPages.Add(tab);
            var body = new TextBox { Multiline = true, ReadOnly = true, WordWrap = true, Dock = DockStyle.Fill,
                ScrollBars = ScrollBars.Vertical, BackColor = SystemColors.Window, ShortcutsEnabled = true,
                Text = (row.Client + (direct ? "  ·  正式客户端" : "  ·  开发者 / 无人值守隔离验收") + "\n签名指纹：" + row.Key + "\n\n" + row.Details +
                    (increment || direct ? "" : "\n\n可选 · 持续安装与回退（仅勾选下方选项时生效）\n" + row.Deployment)).Replace("\n", "\r\n") };
            tab.Controls.Add(body);
            checks[i].CheckedChanged += (_, _) => {
                tabs.SelectedIndex = index;
                int count = checks.Count(c => c.Checked);
                allow.Enabled = direct ? count == rows.Length : count > 0;
                if (!direct) allow.Text = $"允许所选客户端 ({count})";
            };
        }
        var all = new Button { Text = "全选客户端", AutoSize = true };
        all.Click += (_, _) => { foreach (var check in checks) check.Checked = true; tabs.SelectedIndex = 0; };
        if (!migration) choices.Controls.Add(all);
        form.Shown += (_, _) => cancel.Select();
        switch (form.ShowDialog())
        {
            case DialogResult.No: return Rejected;
            case DialogResult.Cancel: return Cancelled;
            case DialogResult.OK: break;
            default: return Failed;
        }
        var selected = rows.Where((_, i) => migration || checks[i].Checked).Select(r => new { key = r.Key, review = r.Review, install = !direct && !increment && deploy.Checked }).ToArray();
        if (selected.Length == 0 || direct && selected.Length != rows.Length) return Failed;
        using var output = Console.OpenStandardOutput();
        JsonSerializer.Serialize(output, selected);
        return 0;
    }
}
