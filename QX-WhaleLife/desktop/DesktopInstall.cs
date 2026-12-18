using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace QX.WhaleLife.Desktop;

internal sealed record InstallConfig(string Node, string Runner, string Upstream, string Data, string WebView)
{
    public static InstallConfig Read(string file)
    {
        using var input = File.OpenRead(file);
        if (input.Length > 64 * 1024) throw new IOException("Invalid install settings");
        var c = JsonSerializer.Deserialize<InstallConfig>(input, new JsonSerializerOptions { PropertyNameCaseInsensitive = true })
            ?? throw new IOException("Invalid install settings");
        if (new[] { c.Node, c.Runner, c.Upstream, c.Data, c.WebView }
            .Any(p => string.IsNullOrEmpty(p) || !Path.IsPathFullyQualified(p)))
            throw new IOException("Invalid install path");
        if (!File.Exists(c.Node) || !File.Exists(c.Runner) || !Directory.Exists(c.Upstream))
            throw new IOException("Missing install dependency");
        return c;
    }
}

[System.Runtime.Versioning.SupportedOSPlatform("windows")]
internal sealed class DesktopInstance(string data) : IDisposable
{
    private readonly string prefix = @"Local\QXWhaleLife." + Convert.ToHexString(
        SHA256.HashData(Encoding.UTF8.GetBytes(Path.TrimEndingDirectorySeparator(Path.GetFullPath(data)).ToUpperInvariant())));
    private Mutex? gate;
    private EventWaitHandle? activate;
    private EventWaitHandle? stop;
    private RegisteredWaitHandle? activateWait;
    private RegisteredWaitHandle? stopWait;
    private bool held;

    internal bool Enter()
    {
        gate = new Mutex(false, prefix + ".ui");
        try { held = gate.WaitOne(0); }
        catch (AbandonedMutexException) { held = true; }
        return held;
    }

    internal bool Request(string action)
    {
        if (held) throw new InvalidOperationException();
        for (var i = 0; i < 20; i++)
        {
            if (EventWaitHandle.TryOpenExisting(prefix + "." + action, out var signal))
            {
                using (signal) return signal.Set();
            }
            Thread.Sleep(50);
        }
        return false;
    }

    internal void Listen(Action activation, Action shutdown)
    {
        if (!held) throw new InvalidOperationException();
        activate = new EventWaitHandle(false, EventResetMode.AutoReset, prefix + ".activate");
        stop = new EventWaitHandle(false, EventResetMode.AutoReset, prefix + ".stop");
        activateWait = ThreadPool.RegisterWaitForSingleObject(activate, (_, _) => activation(), null, -1, false);
        // MainWindow may decline an unconfirmed stop. Preserve the listener for a later request.
        stopWait = ThreadPool.RegisterWaitForSingleObject(stop, (_, _) => shutdown(), null, -1, false);
    }

    // Wait on the same mutex after Stop. True is proof that this particular desktop
    // no longer holds the instance gate, not proof that unrelated processes are stopped.
    internal bool WaitForStop(int milliseconds)
    {
        if (gate is null || held) throw new InvalidOperationException();
        try { held = gate.WaitOne(milliseconds); }
        catch (AbandonedMutexException) { held = true; }
        return held;
    }

    public void Dispose()
    {
        activateWait?.Unregister(null);
        stopWait?.Unregister(null);
        activate?.Dispose();
        stop?.Dispose();
        if (held) gate?.ReleaseMutex();
        gate?.Dispose();
    }
}

internal sealed class NativeHost(InstallConfig config, LifecycleLog? diagnostics = null) : IDisposable
{
    private sealed class Child(Process process)
    {
        public Process Process { get; } = process;
        public TaskCompletionSource<Gateway?> Ready { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public Gateway? Gateway;
        public bool StopRequested;
        public Task<bool>? PendingWrite;
    }

    private readonly SemaphoreSlim sync = new(1, 1);
    private readonly CancellationTokenSource disposing = new();
    private Child? child;
    private bool stopping;
    private long visibilityGeneration = -1;

    internal event Action<Gateway>? Disconnected;
    internal Task OpenNovelOperatorAsync(byte[] job, CancellationToken cancellation, string? reference = null) =>
        NovelOperator.OpenAsync(config.Runner, config.Node, job, cancellation, reference);

    public async Task<Gateway?> ConnectAsync(CancellationToken cancellation)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation, disposing.Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(22));
        await sync.WaitAsync(deadline.Token).ConfigureAwait(false);
        try
        {
            if (stopping || disposing.IsCancellationRequested) return null;
            if (child is { } current)
            {
                if (!current.Process.HasExited)
                    return !current.StopRequested && current.Gateway is { } gateway &&
                        await gateway.IsReadyAsync(deadline.Token).ConfigureAwait(false) && !current.Process.HasExited ? gateway : null;
                CollectExit(current);
            }

            var start = new ProcessStartInfo(config.Node)
            {
                UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                WorkingDirectory = Path.GetDirectoryName(config.Runner)!
            };
            foreach (var arg in new[] { config.Runner, "--upstream", config.Upstream, "--data", config.Data })
                start.ArgumentList.Add(arg);
            var process = new Process { StartInfo = start };
            diagnostics?.Write(LifecycleEvent.NativeStarting);
            try
            {
                if (!process.Start()) throw new InvalidOperationException("Native host did not start.");
            }
            catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception)
            {
                diagnostics?.Write(LifecycleEvent.NativeStartFailed, ex.HResult);
                process.Dispose();
                throw;
            }

            var owned = new Child(process);
            child = owned;
            process.Exited += (_, _) =>
            {
                owned.Ready.TrySetResult(null);
                _ = CollectExitAsync(owned);
            };
            process.EnableRaisingEvents = true;
            _ = DrainErrorAsync(process.StandardError.BaseStream);
            _ = ReadReadyAsync(owned.Ready, process.StandardOutput, process.Id);
            try
            {
                var candidate = await owned.Ready.Task.WaitAsync(deadline.Token).ConfigureAwait(false);
                if (candidate is not null && await candidate.IsReadyAsync(deadline.Token).ConfigureAwait(false) && !process.HasExited)
                {
                    owned.Gateway = candidate;
                    diagnostics?.Write(LifecycleEvent.NativeReady);
                    return candidate;
                }
            }
            catch (OperationCanceledException) { }
            // User/window shutdown already owns the stop request. Do not add another 15 s wait.
            if (cancellation.IsCancellationRequested || disposing.IsCancellationRequested) return null;
            if (!process.HasExited) diagnostics?.Write(LifecycleEvent.NativeReadinessFailed);
            await StopChildAsync().ConfigureAwait(false);
            return null;
        }
        finally { sync.Release(); }
    }

    private static async Task ReadReadyAsync(TaskCompletionSource<Gateway?> ready, StreamReader output, int pid)
    {
        var chunk = new char[2048];
        var line = new char[4096];
        int length = 0;
        try
        {
            int count;
            while ((count = await output.ReadAsync(chunk.AsMemory()).ConfigureAwait(false)) != 0)
            {
                if (ready.Task.IsCompleted) continue;
                for (var i = 0; i < count; i++)
                {
                    if (chunk[i] == '\n')
                    {
                        if (length > 0 && ParseReady(line.AsSpan(0, length).TrimEnd('\r'), pid) is { } value)
                        {
                            ready.TrySetResult(value);
                            break;
                        }
                        length = 0;
                    }
                    else if (length >= 0)
                    {
                        if (length == line.Length) length = -1;
                        else line[length++] = chunk[i];
                    }
                }
            }
        }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException)
        {
            // A closed pipe before readiness is a failed startup, not a connected host.
        }
        finally { ready.TrySetResult(null); }
    }

    private static Gateway? ParseReady(ReadOnlySpan<char> line, int pid)
    {
        const string tag = "QX-NATIVE-READY ";
        if (!line.StartsWith(tag, StringComparison.Ordinal)) return null;
        try
        {
            using var doc = JsonDocument.Parse(line[tag.Length..].ToString());
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object ||
                !root.TryGetProperty("url", out var url) || url.ValueKind != JsonValueKind.String ||
                !root.TryGetProperty("instance", out var instance) || instance.ValueKind != JsonValueKind.String ||
                !root.TryGetProperty("pid", out var process) || process.ValueKind != JsonValueKind.Number ||
                !process.TryGetInt32(out var observed) || observed != pid) return null;
            var origin = Gateway.ParseOrigin(url.GetString() ?? "");
            var id = instance.GetString() ?? "";
            return origin is not null && Regex.IsMatch(id, @"\A[a-f0-9]{32}\z") ? new Gateway(origin, pid, id) : null;
        }
        catch (JsonException) { return null; }
    }

    private static async Task DrainErrorAsync(Stream error)
    {
        try { await error.CopyToAsync(Stream.Null).ConfigureAwait(false); }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException) { }
    }

    public async Task SetVisibilityAsync(bool background, long generation)
    {
        await sync.WaitAsync().ConfigureAwait(false);
        try
        {
            if (generation <= visibilityGeneration) return;
            visibilityGeneration = generation;
            if (stopping || disposing.IsCancellationRequested || child is not { Gateway: not null, StopRequested: false } owned || owned.Process.HasExited) return;
            await SendAsync(owned, background ? "background" : "foreground").ConfigureAwait(false);
        }
        finally { sync.Release(); }
    }

    private async Task<bool> SendAsync(Child owned, string command)
    {
        // .NET pipes on Windows can be synchronous OS handles. Bound the wait and
        // keep at most one in-flight write even when cancellation cannot unsend it.
        if (owned.PendingWrite is { IsCompleted: false }) return false;
        owned.PendingWrite = WriteAsync(owned.Process.StandardInput, command);
        try
        {
            if (await owned.PendingWrite.WaitAsync(TimeSpan.FromSeconds(2), disposing.Token).ConfigureAwait(false)) return true;
        }
        catch (OperationCanceledException) { return false; }
        catch (TimeoutException) { }
        diagnostics?.Write(LifecycleEvent.NativeIpcFailed);
        return false;
    }

    private static async Task<bool> WriteAsync(StreamWriter writer, string command)
    {
        try
        {
            await writer.WriteLineAsync(command).ConfigureAwait(false); // Process stdin has AutoFlush.
            return true;
        }
        catch (Exception ex) when (ex is IOException or InvalidOperationException) { return false; }
    }

    private async Task<bool> StopChildAsync()
    {
        if (child is not { } owned) return true;
        if (!owned.Process.HasExited)
        {
            owned.StopRequested = true;
            if (!await SendAsync(owned, "stop").ConfigureAwait(false))
            {
                // If an earlier visibility write hung on the pipe, closing stdin
                // still delivers EOF to Node's readline close handler cleanly.
                try { owned.Process.StandardInput.Close(); }
                catch (Exception ex) when (ex is IOException or InvalidOperationException or ObjectDisposedException) { }
            }
            try
            {
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(disposing.Token);
                timeout.CancelAfter(TimeSpan.FromSeconds(15));
                await owned.Process.WaitForExitAsync(timeout.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                if (!disposing.IsCancellationRequested) diagnostics?.Write(LifecycleEvent.NativeStopTimeout);
                return false; // Leave the process and its files untouched; stop can be retried.
            }
        }
        CollectExit(owned);
        return true;
    }

    private async Task CollectExitAsync(Child owned)
    {
        await sync.WaitAsync().ConfigureAwait(false);
        try { if (ReferenceEquals(child, owned)) CollectExit(owned); }
        finally { sync.Release(); }
    }

    private void CollectExit(Child owned)
    {
        var code = owned.Process.ExitCode;
        diagnostics?.Write(owned.StopRequested ? LifecycleEvent.NativeExitAfterStopRequest :
            owned.Gateway is null ? LifecycleEvent.NativeExitBeforeReady : LifecycleEvent.NativeUnexpectedExit, code);
        Release(owned);
        if (!owned.StopRequested && owned.Gateway is { } ended) Disconnected?.Invoke(ended);
    }

    private void Release(Child owned)
    {
        child = null;
        CloseInput(owned.Process);
        owned.Process.StandardOutput.Dispose();
        owned.Process.StandardError.Dispose();
        owned.Process.Dispose();
    }

    private static void CloseInput(Process process)
    {
        // Do not flush an abandoned write through the StreamWriter during shell teardown.
        try { process.StandardInput.BaseStream.Dispose(); } catch (IOException) { }
    }

    public async Task<bool> StopAsync()
    {
        await sync.WaitAsync().ConfigureAwait(false);
        try
        {
            if (disposing.IsCancellationRequested) return false;
            stopping = await StopChildAsync().ConfigureAwait(false);
            return stopping;
        }
        finally { sync.Release(); }
    }

    public void Dispose()
    {
        if (disposing.IsCancellationRequested) return;
        disposing.Cancel();
        sync.Wait();
        try
        {
            if (child is not { } owned) return;
            if (owned.Process.HasExited) CollectExit(owned);
            else
            {
                diagnostics?.Write(LifecycleEvent.NativePipeReleased);
                CloseInput(owned.Process);
                // Let Node observe EOF while its output is still drained. Closing all
                // three pipes at once can turn a final log write into a broken-pipe exit.
                if (owned.Process.WaitForExit(1000))
                    diagnostics?.Write(LifecycleEvent.NativeExitAfterEof, owned.Process.ExitCode);
                Release(owned); // Never kill or claim cleanup without a reported exit.
            }
        }
        finally { sync.Release(); }
    }
}
