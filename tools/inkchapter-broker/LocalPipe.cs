using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

// The renderer never creates a default-ACL Node pipe. No discovery directory,
// TCP fallback or inherited pipe handles. The route name is public, not a grant.
internal static class LocalPipe
{
    [StructLayout(LayoutKind.Sequential)]
    struct Attributes { public int Size; public IntPtr Descriptor; public int Inherit; }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
    static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string sddl,
        uint revision, out IntPtr descriptor, IntPtr length);
    [DllImport("kernel32.dll")]
    static extern IntPtr LocalFree(IntPtr memory);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    static extern SafePipeHandle CreateNamedPipe(string name, uint mode, uint flags,
        uint instances, uint output, uint input, uint timeout, ref Attributes security);
    [DllImport("kernel32.dll")]
    static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe, out int pid);

    public static NamedPipeServerStream Listen(string route, bool first)
    {
        var user = WindowsIdentity.GetCurrent().User ?? throw new UnauthorizedAccessException();
        var acl = $"O:{user.Value}D:P(A;;GA;;;{user.Value})";
        if (!ConvertStringSecurityDescriptorToSecurityDescriptor(acl, 1, out var descriptor, IntPtr.Zero))
            throw new UnauthorizedAccessException();
        try
        {
            var attrs = new Attributes { Size = Marshal.SizeOf<Attributes>(), Descriptor = descriptor };
            const uint duplexAsync = 3 | 0x40000000, exclusive = 0x80000, localOnly = 8;
            var handle = CreateNamedPipe(@"\\.\pipe\InkChapter-" + route,
                duplexAsync | (first ? exclusive : 0), localOnly, 10, 65536, 8192, 0, ref attrs);
            if (handle.IsInvalid) throw new IOException();
            return new NamedPipeServerStream(PipeDirection.InOut, true, false, handle);
        }
        finally { LocalFree(descriptor); }
    }

    public static async Task Connect(string route)
    {
        using var pipe = new NamedPipeClientStream(".", "InkChapter-" + route,
            PipeDirection.InOut, PipeOptions.Asynchronous, TokenImpersonationLevel.Identification);
        await pipe.ConnectAsync(2000);
        if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out var pid)) throw new IOException();
        using var server = Process.GetProcessById(pid);
        if (server.MainModule?.FileName is not string image ||
            !string.Equals(image, Environment.ProcessPath, StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException();
        await Task.WhenAny(Console.OpenStandardInput().CopyToAsync(pipe),
            pipe.CopyToAsync(Console.OpenStandardOutput()));
    }
}
