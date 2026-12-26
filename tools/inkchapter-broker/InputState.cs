using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

// Only the renderer's private stdio channel can request a check. No window titles,
// keystrokes, candidate text or process identifiers cross the client pipe.
internal static class InputState
{
    delegate bool Visit(IntPtr window, IntPtr context);
    [DllImport("user32.dll")] static extern bool EnumThreadWindows(uint thread, Visit visit, IntPtr context);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);

    public static string Check(int pid)
    {
        try
        {
            using var host = Process.GetProcessById(pid);
            if (!host.ProcessName.Equals("Typora", StringComparison.OrdinalIgnoreCase)) return "UNKNOWN";
            bool editor = false, active = false, unknown = false;
            var name = new StringBuilder(256);
            bool Inspect(IntPtr window, IntPtr _)
            {
                if (!IsWindowVisible(window)) return true;
                if (GetWindowThreadProcessId(window, out var owner) == 0 || owner != pid ||
                    GetClassName(window, name, name.Capacity) == 0) { unknown = true; return false; }
                var kind = name.ToString();
                if (kind == "Chrome_WidgetWin_1") editor = true;
                if (kind == "SoPY_Comp" || kind.Contains("Candidate", StringComparison.OrdinalIgnoreCase)) active = true;
                else if (kind.StartsWith("SoPY_", StringComparison.OrdinalIgnoreCase) && kind != "SoPY_Status") unknown = true;
                return !active;
            }
            foreach (ProcessThread thread in host.Threads)
            {
                using (thread) EnumThreadWindows((uint)thread.Id, Inspect, IntPtr.Zero);
                if (active) return "ACTIVE";
            }
            return editor && !unknown && !host.HasExited ? "CLEAR" : "UNKNOWN";
        }
        catch { return "UNKNOWN"; }
    }
}
