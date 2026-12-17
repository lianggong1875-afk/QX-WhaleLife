using System.Diagnostics;
using System.IO;
using System.Text.Json;

namespace QX.WhaleLife.Desktop;

internal enum LifecycleEvent
{
    DesktopStarted, DesktopExit, DesktopStartupFailed, DesktopUnhandled,
    SessionEnding, CloseRequested,
    TrayHidden, TrayRestored, WebViewSuspend, WebViewFailure, WebViewInitializationFailed, WebViewVisibilityFailed, WebViewNavigationFailed,
    NativeStarting, NativeStartFailed, NativeReady, NativeReadinessFailed,
    NativeExitBeforeReady, NativeUnexpectedExit, NativeExitAfterStopRequest, NativeExitAfterEof,
    NativeIpcFailed, NativeStopTimeout, NativePipeReleased
}

internal sealed class LifecycleLog(string data)
{
    internal const string FileName = "qx-desktop-lifecycle.jsonl";
    internal const int MaxBytes = 32 * 1024;
    private static ReadOnlySpan<byte> Header => "{\"schema\":1,\"type\":\"qx-desktop-lifecycle\"}\n"u8;
    private readonly string run = Guid.NewGuid().ToString("N");
    private readonly object gate = new();

    internal void Write(LifecycleEvent kind, int? code = null, int? reason = null, int? detail = null)
    {
        lock (gate)
        {
            try
            {
                // A new profile must remain empty until Node writes its format marker.
                var marker = Path.Combine(data, "native-runtime.format");
                if (!File.Exists(marker)) return;
                for (DirectoryInfo? part = new(data); part is not null; part = part.Parent)
                    if ((part.Attributes & FileAttributes.ReparsePoint) != 0) return;
                if ((File.GetAttributes(marker) & FileAttributes.ReparsePoint) != 0) return;
                using (var format = File.OpenRead(marker))
                {
                    if (format.Length > 64) return;
                    using var reader = new StreamReader(format);
                    if (reader.ReadToEnd().Trim() != "QX_WHALELIFE_NATIVE_HOST_V1") return;
                }
                var path = Path.Combine(data, FileName);
                if (File.Exists(path) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0) return;
                using var stream = new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.Read);
                if (stream.Length != 0)
                {
                    if (stream.Length < Header.Length || stream.Length > MaxBytes) return;
                    Span<byte> found = stackalloc byte[Header.Length];
                    stream.ReadExactly(found);
                    if (!found.SequenceEqual(Header)) return; // Never replace a foreign file.
                }
                var row = JsonSerializer.SerializeToUtf8Bytes(new { utc = DateTimeOffset.UtcNow, run, @event = kind.ToString(), code, reason, detail });
                if (stream.Length + row.Length + 2 > MaxBytes) stream.SetLength(0);
                stream.Seek(0, SeekOrigin.End);
                if (stream.Length == 0) stream.Write(Header);
                else
                {
                    stream.Seek(-1, SeekOrigin.End);
                    if (stream.ReadByte() != '\n') stream.WriteByte((byte)'\n'); // A crash may leave a partial record.
                }
                stream.Write(row);
                stream.WriteByte((byte)'\n');
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                // Diagnosis is best-effort; an unwritable log must not prevent a clean shutdown.
                Trace.WriteLine("QX desktop diagnostics unavailable.");
            }
        }
    }
}
