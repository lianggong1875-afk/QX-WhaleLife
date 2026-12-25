using System.Diagnostics;
using System.IO;
using System.IO.Pipes;

namespace QX.WhaleLife.Desktop;

internal static class NovelOperator
{
    // Resolve the owner-installed executable, not the current dotnet host or a name supplied by the page.
    private static string PowerShell()
    {
        var directories = (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator)
            .Append(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".dotnet", "tools"));
        foreach (var raw in directories)
        {
            var dir = raw.Trim().Trim('"');
            if (!Path.IsPathFullyQualified(dir)) continue;
            var program = Path.Combine(dir, "pwsh.exe");
            if (File.Exists(program)) return program;
        }
        throw new IOException("Missing PowerShell 7 executable");
    }

    internal static ProcessStartInfo BuildStartInfo(
        string executable, string script, string nonce, string node, string? reference = null)
    {
        var start = new ProcessStartInfo(executable)
        {
            UseShellExecute = false,
            CreateNoWindow = false,
            WorkingDirectory = Path.GetDirectoryName(script)!,
        };
        foreach (var arg in new[] { "-NoProfile", "-File", script, "-DraftPipe", nonce, "-NodePath", node })
            start.ArgumentList.Add(arg);
        if (reference is not null)
        {
            start.ArgumentList.Add("-ReferenceFile");
            start.ArgumentList.Add(reference);
        }
        return start;
    }

    public static async Task OpenAsync(string runner, string node, byte[] job, CancellationToken cancellation, string? reference = null)
    {
        var runtime = Path.GetDirectoryName(runner)!;
        if (Path.GetFileName(runner) != "start.mjs" || Path.GetFileName(runtime) != "native-runtime")
            throw new IOException("Invalid installed runner");
        var script = Path.Combine(Path.GetDirectoryName(runtime)!, "services", "novel", "Invoke-NovelArt.ps1");
        if (!File.Exists(script)) throw new IOException("Missing installed NovelAI operator");
        var nonce = Guid.NewGuid().ToString("N");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(12));
        using var pipe = new NamedPipeServerStream("QX.NovelDraft." + nonce, PipeDirection.Out, 1,
            PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        var start = BuildStartInfo(PowerShell(), script, nonce, node, reference);
        deadline.Token.ThrowIfCancellationRequested();
        using var process = Process.Start(start) ?? throw new IOException("NovelAI operator did not start");
        await pipe.WaitForConnectionAsync(deadline.Token);
        await pipe.WriteAsync(job.AsMemory(), deadline.Token);
        pipe.Dispose();
        await process.WaitForExitAsync(cancellation);
        if (reference is not null && process.ExitCode == 41)
            throw new InvalidDataException("未发送。请选不超过 8 MiB 的本机 PNG，尺寸为 1024×1536、1536×1024 或 1472×1472。");
        if (process.ExitCode != 0) throw new IOException("NovelAI operator exited unsuccessfully.");
    }
}

