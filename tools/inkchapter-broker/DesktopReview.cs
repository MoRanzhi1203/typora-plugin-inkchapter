using System.Runtime.InteropServices;
using System.Text;

// No consent flag, redirected yes/no input or renderer callback. Local desktop only.
internal static class DesktopReview
{
    const uint YesNoCancel = 3, QuestionIcon = 0x20, DefaultSecondButton = 0x100;
    const int Rejected = 20, Cancelled = 21, Failed = 22;

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int MessageBoxW(IntPtr owner, string text, string caption, uint flags);
    internal static int Show()
    {
        if (!Environment.UserInteractive) return Failed;
        Console.InputEncoding = new UTF8Encoding(false, true);
        var input = new char[1801];
        int count = Console.In.ReadBlock(input, 0, input.Length);
        if (count < 10 || count == input.Length || input.Take(count).Contains('\0')) return Failed;
        // Yes/No/Cancel, with No as the default. Escape and window close cancel.
        return MessageBoxW(IntPtr.Zero, new string(input, 0, count), "墨章 · 本机信任管理", YesNoCancel | QuestionIcon | DefaultSecondButton) switch
        {
            6 => 0,
            7 => Rejected,
            2 => Cancelled,
            _ => Failed
        };
    }
}
