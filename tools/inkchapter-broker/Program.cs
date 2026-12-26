using System.Collections.Concurrent;
using System.IO.Pipes;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Channels;

internal static class Program
{
    static readonly ConcurrentDictionary<string, Channel<string>> Clients = new();
    static readonly UTF8Encoding Utf8 = new(false, true);
    // A connection owns both canonical path and physical file identity across window brokers.
    // Only the parent stdio channel may reserve. Windows closes all handles on a crash.
    static readonly Dictionary<string, (string[] Keys, List<EventWaitHandle> Handles)> Writers = new();
    static bool Reserve(string id, string[] keys)
    {
        lock (Writers)
        {
            if (!Clients.ContainsKey(id)) return false;
            if (Writers.TryGetValue(id, out var prior)) return prior.Keys.SequenceEqual(keys);
            var held = new List<EventWaitHandle>();
            try
            {
                foreach (var key in keys)
                {
                    var handle = new EventWaitHandle(false, EventResetMode.ManualReset,
                        @"Local\InkChapter.Edit." + key, out bool created);
                    held.Add(handle);
                    if (!created) return false;
                }
                Writers.Add(id, (keys, held));
                return true;
            }
            catch { return false; }
            finally { if (!Writers.ContainsKey(id)) foreach (var handle in held) handle.Dispose(); }
        }
    }
    static void Release(string id)
    {
        lock (Writers)
            if (Writers.Remove(id, out var held)) foreach (var handle in held.Handles) handle.Dispose();
    }
    static readonly SemaphoreSlim Output = new(1);
    static readonly Stream Host = Console.OpenStandardOutput();
    static long last = Environment.TickCount64;

    static async Task Publish(string data)
    {
        await Output.WaitAsync();
        try { await Host.WriteAsync(Utf8.GetBytes(data + "\n")); }
        finally { Output.Release(); }
    }

    // Bound before decoding; partial reads and multiple frames can share a buffer.
    static async IAsyncEnumerable<string> Frames(Stream input, int limit)
    {
        var buffer = new byte[limit + 1];
        int count = 0;
        while (true)
        {
            int n = await input.ReadAsync(buffer.AsMemory(count));
            if (n == 0) yield break;
            int start = 0;
            for (int i = count; i < count + n; i++)
            {
                if (buffer[i] != 10) continue;
                if (i == start) throw new IOException();
                yield return Utf8.GetString(buffer, start, i - start);
                start = i + 1;
            }
            count += n - start;
            if (count > limit) throw new IOException();
            Buffer.BlockCopy(buffer, start, buffer, 0, count);
        }
    }

    static async Task Receive(Stream pipe, string id)
    {
        long tick = 0;
        int count = 0;
        await using var frames = Frames(pipe, 4096).GetAsyncEnumerator();
        // A silent client or a partial first frame must not occupy a slot forever.
        while (await frames.MoveNextAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(count == 0 ? 6 : 910)))
        {
            var frame = frames.Current;
            if (Environment.TickCount64 - tick >= 1000) { tick = Environment.TickCount64; count = 0; }
            if (++count > 16 || frame.Contains('\r') || frame.StartsWith('-')) return;
            await Publish(id + " " + frame);
        }
    }

    static async Task Send(Stream pipe, ChannelReader<string> reader)
    {
        await foreach (var frame in reader.ReadAllAsync())
        {
            if (frame == "-") return;
            await pipe.WriteAsync(Utf8.GetBytes(frame + "\n")).AsTask().WaitAsync(TimeSpan.FromSeconds(5));
        }
    }

    static async Task Serve(NamedPipeServerStream pipe)
    {
        using (pipe)
        {
            if (Clients.Count >= 8) return;
            var id = Guid.NewGuid().ToString("N");
            var queue = Clients[id] = Channel.CreateBounded<string>(4);
            try { await await Task.WhenAny(Receive(pipe, id), Send(pipe, queue.Reader)); }
            catch (Exception) { /* disconnect only this client */ }
            finally
            {
                Interlocked.Exchange(ref last, Environment.TickCount64);
                Clients.TryRemove(id, out _);
                Release(id);
                queue.Writer.TryComplete();
                await Publish(id + " -");
            }
        }
    }

    static async Task Accept(string route)
    {
        var listener = LocalPipe.Listen(route, true);
        await Publish("READY 1.4 " + route);
        while (true)
        {
            await listener.WaitForConnectionAsync();
            var connected = listener;
            listener = LocalPipe.Listen(route, false);
            _ = Serve(connected);
        }
    }

    static async Task Route()
    {
        await foreach (var line in Frames(Console.OpenStandardInput(), 65536 + 33))
        {
            if (line == "PING") { await Publish("PONG"); continue; }
            if (line.StartsWith("INPUT ", StringComparison.Ordinal))
            {
                var fields = line.Split(' ');
                if (fields.Length != 3 || !int.TryParse(fields[1], out var pid) || !Regex.IsMatch(fields[2], @"\A[a-f0-9]{32}\z")) return;
                await Publish("INPUT " + fields[2] + " " + InputState.Check(pid));
                continue;
            }
            if (line.StartsWith("RELEASE ", StringComparison.Ordinal))
            {
                if (!Regex.IsMatch(line, @"\ARELEASE [a-f0-9]{32}\z")) return;
                Release(line[8..]);
                continue;
            }
            if (line.StartsWith("RESERVE ", StringComparison.Ordinal))
            {
                var fields = line.Split(' ');
                if (fields.Length != 5 || fields.Skip(1).Any(s => !Regex.IsMatch(s, @"\A[a-f0-9]{32,64}\z"))) return;
                bool ok = Reserve(fields[1], fields[3..]);
                await Publish("RESERVED " + fields[2] + (ok ? " OK" : " DENIED"));
                continue;
            }
            if (line.Length < 34 || line[32] != ' ') return;
            if (Clients.TryGetValue(line[..32], out var channel) && !channel.Writer.TryWrite(line[33..]))
                channel.Writer.TryComplete();
        }
    }

    static async Task Idle()
    {
        while (true)
        {
            await Task.Delay(1000);
            if (Clients.IsEmpty && Environment.TickCount64 - Interlocked.Read(ref last) > 300000) return;
        }
    }

    static async Task<int> Main(string[] args)
    {
        try
        {
            if (args is ["connect", var route] && Regex.IsMatch(route, @"\A[a-f0-9]{32}\z"))
                await LocalPipe.Connect(route);
            else if (args is ["prove", var instance, var digest])
                InstanceProof.Write(instance, digest);
            else if (args is ["review-local-trust"])
                return DesktopReview.Show();
            else if (args is ["serve"])
                await await Task.WhenAny(Accept(Guid.NewGuid().ToString("N")), Route(), Idle());
            else return 2;
            return 0;
        }
        catch (Exception) { return 1; }
    }
}
