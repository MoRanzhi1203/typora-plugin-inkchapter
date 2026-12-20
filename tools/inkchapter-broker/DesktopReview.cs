using System.Runtime.InteropServices;
using System.Text;

// No consent flag, redirected yes/no input or renderer callback. Local desktop only.
internal static class DesktopReview
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int MessageBoxW(IntPtr owner, string text, string caption, uint flags);
    internal static int Show()
    {
        if (!Environment.UserInteractive) return 1;
        Console.InputEncoding = new UTF8Encoding(false, true);
        var input = new char[1801];
        int count = Console.In.ReadBlock(input, 0, input.Length);
        if (count < 10 || count == input.Length || input.Take(count).Contains('\0')) return 1;
        // Yes/No with No as the default. No foreground activation or repeated prompts.
        return MessageBoxW(IntPtr.Zero, new string(input, 0, count), "墨章 · 本机信任管理", 0x124) == 6 ? 0 : 1;
    }
}
