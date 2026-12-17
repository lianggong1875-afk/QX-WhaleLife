using System.IO;
using System.Windows;

namespace QX.WhaleLife.Desktop;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        var mode = "";
        Uri? origin = null;
        string? settings = null;
        var trayEnabled = false;
        var background = false;
        for (var i = 0; i < args.Length; i++)
        {
            if (args[i] == "--tray" && !trayEnabled && !background) trayEnabled = true;
            else if (args[i] == "--background" && !trayEnabled && !background) background = true;
            else if ((args[i] is "--check" or "--smoke" or "--request-stop") && mode.Length == 0) mode = args[i];
            else if (args[i] == "--url" && origin is null && i + 1 < args.Length)
            {
                origin = Gateway.ParseOrigin(args[++i]);
                if (origin is null) return Usage(mode);
            }
            else if (args[i] == "--config" && settings is null && i + 1 < args.Length)
                settings = args[++i];
            else return Usage(mode);
        }
        if ((trayEnabled || background) && (origin is not null || mode.Length > 0)) return Usage(mode);
        if (origin is not null && (settings is not null || mode == "--request-stop" || mode.Length == 0))
            return Usage(mode); // Legacy URL is a diagnostic entry only.

        LifecycleLog? diagnostics = null;
        try
        {
            if (origin is not null)
            {
                var gateway = new Gateway(origin);
                if (mode == "--check") return gateway.IsReadyAsync(CancellationToken.None).GetAwaiter().GetResult() ? 0 : 3;
                var diagnosticApp = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
                return diagnosticApp.Run(new MainWindow(gateway, null, null, true));
            }
            FileStream? guard = null;
            if (settings is null && mode != "--request-stop")
            {
                var managed = Directory.GetParent(Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory))!.FullName;
                guard = File.Open(Path.Combine(managed, "install.guard"), FileMode.Open, FileAccess.Read, FileShare.Read);
                if (File.Exists(Path.Combine(managed, "update-pending.json")))
                {
                    guard.Dispose();
                    if (mode.Length == 0)
                        MessageBox.Show("上次更新没有完成。请在安装工具 QianXing.cmd 中选择“恢复上次更新”。",
                            "千星", MessageBoxButton.OK, MessageBoxImage.Information);
                    return 10;
                }
            }
            using var startupGuard = guard;
            var config = InstallConfig.Read(settings ?? Path.Combine(AppContext.BaseDirectory, "install.json"));
            using var instance = new DesktopInstance(config.Data);
            var owner = instance.Enter();
            guard?.Dispose();
            if (mode == "--request-stop")
            {
                if (!owner && !instance.Request("stop")) return 8;
                if (!owner && !instance.WaitForStop(35000)) return 9;
                // An abandoned UI mutex only proves the desktop is gone, not that Node cleaned up.
                return RuntimeReleased(config.Data) ? 0 : 9;
            }
            if (!owner)
                return mode.Length > 0 ? 7 : background || instance.Request("activate") ? 0 : 7;
            var log = diagnostics = new LifecycleLog(config.Data);
            return RunOwned(config, instance, mode, trayEnabled, background, new DesktopPreferences(settings), log);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException
            or InvalidOperationException or System.Text.Json.JsonException or System.ComponentModel.Win32Exception)
        {
            diagnostics?.Write(LifecycleEvent.DesktopStartupFailed, error.HResult);
            if (mode.Length == 0)
                MessageBox.Show("千星无法启动或继续运行。可先运行部署检查。", "千星", MessageBoxButton.OK, MessageBoxImage.Warning);
            return 6;
        }
    }

    private static int RunOwned(InstallConfig config, DesktopInstance instance, string mode, bool trayEnabled, bool background, DesktopPreferences options, LifecycleLog log)
    {
        log.Write(LifecycleEvent.DesktopStarted);
        AppDomain.CurrentDomain.UnhandledException += (_, failure) =>
            log.Write(LifecycleEvent.DesktopUnhandled, (failure.ExceptionObject as Exception)?.HResult, failure.IsTerminating ? 1 : 0);
        var exitCode = 6;
        try
        {
            using var host = new NativeHost(config, log);
            if (mode == "--check")
            {
                var connected = host.ConnectAsync(CancellationToken.None).GetAwaiter().GetResult() is not null;
                var stopped = host.StopAsync().GetAwaiter().GetResult();
                return exitCode = !stopped || !RuntimeReleased(config.Data) ? 9 : connected ? 0 : 3;
            }
            var app = new Application
            {
                ShutdownMode = mode == "--smoke" ? ShutdownMode.OnExplicitShutdown : ShutdownMode.OnMainWindowClose
            };
            var window = new MainWindow(null, host, config.WebView, mode == "--smoke", trayEnabled, log, options, background);
            app.DispatcherUnhandledException += (_, e) => log.Write(LifecycleEvent.DesktopUnhandled, e.Exception.HResult);
            app.SessionEnding += (_, e) =>
            {
                log.Write(LifecycleEvent.SessionEnding, (int)e.ReasonSessionEnding);
                window.SystemSessionEnding();
            };
            instance.Listen(() => app.Dispatcher.BeginInvoke(window.ActivateExisting),
                () => app.Dispatcher.BeginInvoke(() => window.RequestExit(source: 2)));
            app.MainWindow = window;
            app.Startup += (_, _) =>
            {
                if (background) window.StartHidden();
                else window.Show();
            };
            exitCode = app.Run();
            if (mode == "--smoke" && exitCode == 0 && !RuntimeReleased(config.Data)) exitCode = 9;
            return exitCode;
        }
        finally { log.Write(LifecycleEvent.DesktopExit, exitCode); }
    }

    private static bool RuntimeReleased(string data)
    {
        foreach (var name in new[] { "native-runtime.lock", "native-runtime.json" })
        {
            try { _ = File.GetAttributes(Path.Combine(data, name)); return false; }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
        }
        return true;
    }

    private static int Usage(string mode)
    {
        if (mode.Length == 0)
            MessageBox.Show("请从千星快捷方式启动。", "千星", MessageBoxButton.OK, MessageBoxImage.Information);
        return 2;
    }
}
