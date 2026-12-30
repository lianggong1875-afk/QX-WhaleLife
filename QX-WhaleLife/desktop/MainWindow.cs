using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Win32;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace QX.WhaleLife.Desktop;

internal sealed class MainWindow : Window
{
    private readonly NativeHost? host;
    private readonly Gateway? diagnosticGateway;
    private readonly string? webViewFolder;
    private Gateway? gateway;
    private readonly LifecycleLog? diagnostics;
    private readonly CancellationTokenSource lifetime = new();
    private CancellationTokenSource? connection;
    private WebView2 browser = new() { Visibility = Visibility.Hidden };
    private readonly Grid root = new();
    private readonly StackPanel notice = new() { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
    private readonly TextBlock status = new() { Margin = new Thickness(0, 6, 0, 12), TextWrapping = TextWrapping.Wrap, MaxWidth = 400 };
    private readonly Button reload = new() { Content = "閲嶆柊杩炴帴", Padding = new Thickness(10, 4, 10, 4), HorizontalAlignment = HorizontalAlignment.Center };
    private readonly DispatcherTimer timer = new() { Interval = TimeSpan.FromSeconds(15) };
    private readonly DispatcherTimer smokeTimeout = new() { Interval = TimeSpan.FromSeconds(30) };
    private readonly bool smoke;
    private DesktopTray? tray;
    private readonly DesktopPreferences? preferences;
    private BackgroundWindow? settings;
    private bool closeToTray;
    private int exitReason;
    private int visibilityGeneration;
    private bool busy, verified, closed, initialized, browserFailed, smokeExiting, closing, canClose, loaded, choosingWorkspace;
    private bool openingNovelOperator;
    private bool Finishing => closed || closing || smokeExiting;

    public MainWindow(Gateway? diagnosticGateway, NativeHost? host, string? webViewFolder, bool smoke, bool trayEnabled = false,
        LifecycleLog? diagnostics = null, DesktopPreferences? preferences = null, bool background = false)
    {
        this.diagnosticGateway = diagnosticGateway;
        this.host = host;
        this.webViewFolder = webViewFolder;
        this.smoke = smoke;
        this.diagnostics = diagnostics;
        if (host is not null) host.Disconnected += OnNativeExit;
        this.preferences = preferences;
        closeToTray = !smoke && (trayEnabled || preferences?.CloseToTray == true);
        if (closeToTray || background) EnsureTray();
        Title = "鍗冩槦";
        var icon = new DrawingGroup();
        icon.Children.Add(new GeometryDrawing(new SolidColorBrush(Color.FromRgb(38, 35, 68)), null,
            new RectangleGeometry(new Rect(0, 0, 32, 32), 7, 7)));
        icon.Children.Add(new GeometryDrawing(new SolidColorBrush(Color.FromRgb(255, 234, 172)), null,
            Geometry.Parse("M16,4 Q18,14 28,16 Q18,18 16,28 Q14,18 4,16 Q14,14 16,4 Z")));
        Icon = new DrawingImage(icon);
        Width = 1180; Height = 800; MinWidth = 640; MinHeight = 460;
        root.Children.Add(browser);
        notice.Children.Add(status);
        notice.Children.Add(reload);
        root.Children.Add(notice);
        Content = root;
        status.Text = "姝ｅ湪鎵撳紑鍗冩槦鈥?;
        smokeTimeout.Tick += (_, _) => FinishSmoke(5);
        Loaded += async (_, _) =>
        {
            if (smoke) smokeTimeout.Start();
            await ConnectAsync(true);
            if (!Finishing && !smoke && IsVisible) timer.Start();
        };
        reload.Click += async (_, _) => await ConnectAsync(true);
        timer.Tick += async (_, _) => await ConnectAsync(false);
        Closing += OnClosing;
        Closed += (_, _) =>
        {
            closed = true;
            if (host is not null) host.Disconnected -= OnNativeExit;
            timer.Stop();
            smokeTimeout.Stop();
            tray?.Dispose();
            lifetime.Cancel();
            DisposeView(browser);
            lifetime.Dispose();
        };
    }

    private void EnsureTray() => tray ??= new DesktopTray(Dispatcher, ActivateExisting, OpenOptions, () => RequestExit());

    private void SetTray(bool enabled)
    {
        closeToTray = enabled;
        if (enabled) EnsureTray();
        else { tray?.Dispose(); tray = null; }
    }

    private void OpenOptions()
    {
        if (Finishing || preferences is null) return;
        if (settings is not null) { settings.Activate(); return; }
        ActivateExisting();
        settings = new BackgroundWindow(preferences, closeToTray, SetTray, () => RequestExit()) { Owner = this, Icon = Icon };
        try { settings.ShowDialog(); }
        finally { settings = null; }
    }

    public void StartHidden() => _ = ConnectAsync(false);

    public void ActivateExisting()
    {
        if (Finishing || exitReason != 0) return;
        var generation = ++visibilityGeneration;
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        if (!IsVisible)
        {
            RestoreView(generation);
            if (!closeToTray) SetTray(false);
            timer.Start();
            _ = ConnectAsync(false);
        }
        if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
        if (!IsActive)
        {
            Topmost = true;
            Topmost = false;
        }
        Activate();
    }

    public void RequestExit(int source = 1)
    {
        if (Finishing) return;
        exitReason = source;
        Close();
    }

    internal void SystemSessionEnding()
    {
        // Windows owns session termination. Do not wait in its end-session callback.
        // The GUI will dispose the owner's stdin pipe when Application.Run returns.
        canClose = true;
        closing = true;
        timer.Stop();
        connection?.Cancel();
    }

    private void SchedulePark()
    {
        var generation = visibilityGeneration;
        _ = Dispatcher.BeginInvoke(async () =>
        {
            if (generation == visibilityGeneration)
                await ParkAsync();
        });
    }

    private async Task ParkAsync()
    {
        if (tray is null || Finishing || exitReason != 0 || !IsVisible) return;
        var generation = ++visibilityGeneration;
        timer.Stop();
        ShowInTaskbar = false;
        Hide();
        diagnostics?.Write(LifecycleEvent.TrayHidden);
        if (host is not null) _ = host.SetVisibilityAsync(true, generation);
        var view = browser;
        try
        {
            if (browserFailed || view.CoreWebView2 is not { } core) return;
            var suspended = await core.TrySuspendAsync();
            diagnostics?.Write(LifecycleEvent.WebViewSuspend, suspended ? 1 : 0);
            // A delayed suspend must not freeze a reopened or replaced view.
            if (!Finishing && !browserFailed && ReferenceEquals(browser, view) && generation != visibilityGeneration && IsVisible)
                core.Resume();
        }
        catch (Exception ex) when (ex is InvalidOperationException or COMException)
        {
            if (!Finishing && ReferenceEquals(browser, view)) diagnostics?.Write(LifecycleEvent.WebViewVisibilityFailed, ex.HResult);
        }
    }

    private void RestoreView(int generation)
    {
        ShowInTaskbar = true;
        Show();
        if (host is not null) _ = host.SetVisibilityAsync(false, generation);
        diagnostics?.Write(LifecycleEvent.TrayRestored);
        try { if (!browserFailed) browser.CoreWebView2?.Resume(); }
        catch (Exception ex) when (ex is InvalidOperationException or COMException)
        {
            diagnostics?.Write(LifecycleEvent.WebViewVisibilityFailed, ex.HResult);
            BrowserUnavailable("椤甸潰鏈兘鎭㈠銆傝閲嶆柊杩炴帴銆?);
        }
    }

    private async void OnClosing(object? sender, CancelEventArgs e)
    {
        if (canClose) return;
        if (smoke) { e.Cancel = true; FinishSmoke(4); return; }
        if (host is null) return;
        e.Cancel = true;
        if (closing) return;
        if (closeToTray && exitReason == 0)
        {
            SchedulePark();
            return;
        }
        diagnostics?.Write(LifecycleEvent.CloseRequested, exitReason);
        closing = true;
        timer.Stop();
        connection?.Cancel();
        try
        {
            if (await host.StopAsync())
            {
                if (closed) return;
                canClose = true;
                _ = Dispatcher.BeginInvoke(() => Close());
                return;
            }
            if (closed || canClose) return;
            exitReason = 0;
            if (!IsVisible) RestoreView(++visibilityGeneration);
            ShowNotice("灏氭湭纭鍚庡彴宸插叧闂€傝绋嶅悗閲嶈瘯閫€鍑恒€?);
            timer.Start();
        }
        catch (Exception ex) when (ex is InvalidOperationException or ObjectDisposedException or IOException)
        {
            if (closed || canClose) return;
            exitReason = 0;
            if (!IsVisible) RestoreView(++visibilityGeneration);
            ShowNotice("灏氭湭纭鍚庡彴宸插叧闂€傝绋嶅悗閲嶈瘯閫€鍑恒€?);
            timer.Start();
        }
        finally { if (!canClose) closing = false; }
    }

    private async void FinishSmoke(int code)
    {
        if (!smoke || Finishing) return;
        smokeExiting = true;
        smokeTimeout.Stop();
        lifetime.Cancel();
        var stopped = false;
        try { stopped = host is null || await host.StopAsync(); }
        catch (Exception ex) when (ex is InvalidOperationException or ObjectDisposedException or IOException) { }
        if (closed || canClose) return;
        canClose = true;
        _ = Dispatcher.BeginInvoke(() => Application.Current.Shutdown(stopped ? code : 9));
    }

    private void OnNativeExit(Gateway ended)
    {
        if (Dispatcher.HasShutdownStarted) return;
        _ = Dispatcher.BeginInvoke(() =>
        {
            if (Finishing || !ReferenceEquals(gateway, ended)) return;
            verified = false;
            ShowNotice("鍗冩槦鐨勫悗鍙板凡缁撴潫銆傚彲浠ラ噸鏂拌繛鎺ャ€?);
            FinishSmoke(3);
        });
    }

    private void BrowserUnavailable(string message)
    {
        browserFailed = true;
        verified = false;
        ShowNotice(message);
        FinishSmoke(4);
    }

    private void DisposeView(WebView2 view)
    {
        try { view.Dispose(); }
        catch (Exception ex) when (ex is COMException or InvalidOperationException)
        {
            diagnostics?.Write(LifecycleEvent.WebViewVisibilityFailed, ex.HResult);
        }
    }

    private void ShowNotice(string message)
    {
        loaded = false;
        status.Text = message;
        browser.Visibility = Visibility.Hidden;
        notice.Visibility = Visibility.Visible;
    }

    private async Task ConnectAsync(bool navigate)
    {
        if (busy || Finishing || (browserFailed && !navigate)) return;
        busy = true;
        reload.IsEnabled = false;
        using var attempt = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
        connection = attempt;
        try
        {
            if (!loaded) status.Text = "姝ｅ湪鎵撳紑鍗冩槦鈥?;
            var target = host is not null ? await host.ConnectAsync(attempt.Token) :
                diagnosticGateway is { } legacy && await legacy.IsReadyAsync(attempt.Token) ? legacy : null;
            if (Finishing || attempt.IsCancellationRequested) return;
            if (target is null)
            {
                verified = false;
                ShowNotice("鏆傛椂杩炰笉涓婂崈鏄熴€傚彲浠ラ噸璇曪紝鎴栧叧闂悗鍐嶆墦寮€銆?);
                FinishSmoke(3);
                return;
            }
            var reconnect = !loaded || !verified || gateway?.Origin != target.Origin;
            gateway = target;
            verified = true;
            if (host is not null && !IsVisible)
            {
                diagnostics?.Write(LifecycleEvent.TrayHidden);
                await host.SetVisibilityAsync(true, ++visibilityGeneration);
                if (!IsVisible || Finishing) return;
            }
            await InitializeAsync(attempt.Token);
            if (Finishing || attempt.IsCancellationRequested || !verified) return;
            if (host is not null && reconnect)
            {
                var value = await target.TryNativeBlankLoginAsync(attempt.Token);
                if (Finishing || attempt.IsCancellationRequested || !verified) return;
                if (value is not null)
                {
                    var cookies = browser.CoreWebView2.CookieManager;
                    var cookie = cookies.CreateCookie("whale", value, target.Origin.Host, "/");
                    cookie.IsHttpOnly = true;
                    cookie.SameSite = CoreWebView2CookieSameSiteKind.Strict;
                    cookies.AddOrUpdateCookie(cookie);
                }
            }
            if (navigate || reconnect)
                browser.CoreWebView2.Navigate(host is null ? target.Origin.AbsoluteUri : new Uri(target.Origin, "/#chat").AbsoluteUri);
        }
        catch (OperationCanceledException) when (attempt.IsCancellationRequested) { }
        catch (WebView2RuntimeNotFoundException ex)
        {
            if (!Finishing)
            {
                diagnostics?.Write(LifecycleEvent.WebViewInitializationFailed, ex.HResult);
                BrowserUnavailable("缂哄皯 Microsoft Edge WebView2 Runtime銆?);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException
            or InvalidOperationException or COMException or ArgumentException or Win32Exception or OperationCanceledException)
        {
            if (!Finishing)
            {
                diagnostics?.Write(LifecycleEvent.DesktopStartupFailed, ex.HResult);
                BrowserUnavailable("鎵撲笉寮€鍗冩槦銆傝妫€鏌ュ畨瑁咃紝鎴栭噸鏂拌繛鎺ュ悗鍐嶈瘯銆?);
            }
        }
        finally { connection = null; busy = false; if (!closed) reload.IsEnabled = true; }
    }

    private void EnableLocalPickers(WebView2 view, CoreWebView2 core)
    {
        core.Settings.IsWebMessageEnabled = true;
        var navigationVersion = 0;
        core.NavigationStarting += (_, _) => navigationVersion++;

        void Open(CoreWebView2WebMessageReceivedEventArgs e, Func<bool> sameDocument, Action<string> post)
        {
            var current = gateway;

            if (verified && !Finishing && current?.NovelReferenceDraft(e.Source, e.WebMessageAsJson) is { } draft)
            {
                _ = Dispatcher.InvokeAsync(() => OpenNovelReferenceAsync(draft, () =>
                    !Finishing && verified && ReferenceEquals(view, browser) && ReferenceEquals(gateway, current) && sameDocument()));
                return;
            }
            if (!verified || Finishing || current?.WorkspaceFolderRequest(e.Source, e.WebMessageAsJson) is not { } message) return;
            bool CurrentDocument() => !Finishing && verified && ReferenceEquals(view, browser)
                && gateway?.Origin == current.Origin && sameDocument();
            void Reply(string type, string? directory = null, bool failed = false)
            {
                if (!CurrentDocument()) return;
                try { post(JsonSerializer.Serialize(new { type, request = message.Ticket, directory, failed })); }
                catch (Exception ex) when (ex is InvalidOperationException or COMException) { } // Page closed during delivery.
            }

            if (message.Action == "probe") { Reply("qx.workspace.available"); return; }
            if (choosingWorkspace || !IsActive || !IsVisible || !loaded) { Reply("qx.workspace.folder", failed: true); return; }
            choosingWorkspace = true;
            // The modal dialog must not run inside a WebView2 callback.
            _ = Dispatcher.InvokeAsync(() =>
            {
                string? directory = null;
                var failed = false;
                try
                {
                    if (!CurrentDocument() || !IsVisible) return;
                    var dialog = new OpenFolderDialog { Title = "閫夋嫨鏈満鐩綍" };
                    if (dialog.ShowDialog(this) == true) directory = dialog.FolderName;
                }
                catch (Exception ex) when (ex is InvalidOperationException or COMException or Win32Exception) { failed = true; }
                finally { choosingWorkspace = false; }
                Reply("qx.workspace.folder", directory, failed);
            });
        }

        core.WebMessageReceived += (_, e) =>
        {
            if (verified && !Finishing && ReferenceEquals(view, browser) &&
                gateway?.Allows(e.Source) == true && new Uri(e.Source).PathAndQuery == "/")
            {
                if (e.WebMessageAsJson == "\"qx.desktop.probe\"") { core.PostWebMessageAsString("qx.desktop.available"); return; }
                if (e.WebMessageAsJson == "\"qx.desktop.options\"" && loaded && IsVisible)
                {
                    Dispatcher.BeginInvoke(OpenOptions);
                    return;
                }
            }
            var version = navigationVersion;
            Open(e, () => version == navigationVersion, core.PostWebMessageAsJson);
        };
        core.FrameCreated += (_, e) =>
        {
            var frame = e.Frame;
            var revision = 0;
            frame.NavigationStarting += (_, _) => revision++;
            frame.Destroyed += (_, _) => revision++;
            frame.WebMessageReceived += (_, message) =>
            {
                var version = navigationVersion;
                var frameRevision = revision;
                Open(message, () => version == navigationVersion && frameRevision == revision, frame.PostWebMessageAsJson);
            };
        };

    }

    private async Task OpenNovelReferenceAsync(byte[] draft, Func<bool> currentDocument)
    {
        if (host is null || openingNovelOperator || !IsActive || !IsVisible || !loaded || !currentDocument())
        {
            Array.Clear(draft);
            return;
        }
        openingNovelOperator = true;
        try
        {
            var picker = new OpenFileDialog { Title = "閫夋嫨涓€寮?V5 瑙掕壊鍙傝€?PNG", Filter = "PNG 鍥剧墖 (*.png)|*.png" };
            if (picker.ShowDialog(this) == true && currentDocument())
                await host.OpenNovelOperatorAsync(draft, lifetime.Token, picker.FileName);
        }
        catch (InvalidDataException ex)
        {
            if (currentDocument()) MessageBox.Show(this, ex.Message, "鍗冩槦缁樺浘");
        }
        catch (Exception ex) when (ex is IOException or InvalidOperationException or COMException or Win32Exception or OperationCanceledException)
        {
            if (currentDocument()) MessageBox.Show(this, "鍑哄浘绐楀彛鏈甯稿畬鎴愩€傝嫢宸茬‘璁ゅ彂閫侊紝璇峰厛鏍稿鍥炴墽銆?, "鍗冩槦缁樺浘");
        }
        finally { Array.Clear(draft); openingNovelOperator = false; }
    }

    private async Task OpenNovelOperatorAsync(WebView2 view, CoreWebView2 core, Gateway current, string ticket)
    {
        if (host is null || smoke || openingNovelOperator || !IsVisible) return;
        openingNovelOperator = true;
        byte[]? draft = null;
        try
        {
            var cookies = await core.CookieManager.GetCookiesAsync(current.Origin.AbsoluteUri);
            var credential = cookies.SingleOrDefault(cookie => cookie.Name == "whale" && cookie.IsHttpOnly && cookie.Path == "/");
            if (credential is not null)
                draft = await current.NovelDraftAsync(ticket, credential.Value, lifetime.Token);
            if (Finishing || !verified || !ReferenceEquals(gateway, current) || !ReferenceEquals(view, browser)) return;
            if (draft is null)
            {
                MessageBox.Show(this, "杩欎唤鑽夋涓嶅湪褰撳墠瀵硅瘽銆傚凡缁忔彁浜よ繃鐨勮瘽锛屽厛鏍稿鍥炴墽锛涙湭鎻愪氦鍙互鍥炲師瀵硅瘽閲嶆柊鍑嗗銆?, "鍗冩槦缁樺浘", MessageBoxButton.OK, MessageBoxImage.Information);
                return;
            }
            await host.OpenNovelOperatorAsync(draft, lifetime.Token);
        }
        catch (Exception ex) when (ex is IOException or System.Net.Http.HttpRequestException or JsonException
            or InvalidOperationException or COMException or Win32Exception or OperationCanceledException)
        {
            if (!Finishing) MessageBox.Show(this, "鏈兘纭鏈満鍑哄浘绐楀彛鐘舵€併€傝嫢宸插湪鐙珛绐楀彛鎻愪氦锛屽厛鏍稿鍥炴墽锛屼笉瑕侀噸鍙戙€?,
                "鍗冩槦缁樺浘", MessageBoxButton.OK, MessageBoxImage.Information);
        }
        finally { if (draft is not null) Array.Clear(draft); openingNovelOperator = false; }
    }

    private async Task InitializeAsync(CancellationToken cancellation)
    {
        if (browserFailed || (!initialized && browser.CoreWebView2 is not null))
        {
            var old = browser;
            browser = new WebView2 { Visibility = Visibility.Hidden };
            root.Children.Remove(old);
            root.Children.Insert(0, browser);
            DisposeView(old);
            browserFailed = initialized = false;
        }
        if (initialized) return;
        var view = browser;
        var folder = webViewFolder ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "QX", "WhaleLife", "WebView2");
        Directory.CreateDirectory(folder);
        var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: folder,
            options: new CoreWebView2EnvironmentOptions("--no-proxy-server"));
        cancellation.ThrowIfCancellationRequested();
        var controller = environment.CreateCoreWebView2ControllerOptions();
        controller.IsInPrivateModeEnabled = webViewFolder is null;
        await view.EnsureCoreWebView2Async(environment, controller);
        cancellation.ThrowIfCancellationRequested();
        var core = view.CoreWebView2 ?? throw new InvalidOperationException();
        var settings = core.Settings;
        settings.AreDevToolsEnabled = false;
        settings.AreDefaultScriptDialogsEnabled = true;
        settings.AreDefaultContextMenusEnabled = false;
        settings.AreBrowserAcceleratorKeysEnabled = false;
        settings.IsStatusBarEnabled = false;
        settings.IsPasswordAutosaveEnabled = false;
        settings.IsGeneralAutofillEnabled = false;
        settings.IsWebMessageEnabled = false;
        settings.AreHostObjectsAllowed = false;
        settings.IsSwipeNavigationEnabled = false;
        if (host is not null && !smoke) EnableLocalPickers(view, core);
        cancellation.ThrowIfCancellationRequested();
        ulong? navigation = null;
        core.NavigationStarting += (_, e) =>
        {
            e.Cancel = Finishing || !verified || !ReferenceEquals(view, browser) || gateway?.Allows(e.Uri) != true;
            if (!e.Cancel) navigation = e.NavigationId;
        };
        core.FrameNavigationStarting += (_, e) =>
            e.Cancel = Finishing || !verified || !ReferenceEquals(view, browser) || gateway?.Allows(e.Uri) != true;
        core.NewWindowRequested += (_, e) =>
        {
            e.Handled = true;
            // The pinned renderer opens rich links in a new tab. Keep only the
            // exact, currently bound artwork action inside this desktop window.
            if (!e.IsUserInitiated || Finishing || !verified || !ReferenceEquals(view, browser) || gateway is not { } current)
                return;
            if (current.AllowsChatArtwork(e.Uri)) core.Navigate(e.Uri);
            else if (current.NovelOperatorTicket(e.Uri) is { } ticket) _ = OpenNovelOperatorAsync(view, core, current, ticket);
        };
        core.DownloadStarting += (_, e) => { e.Cancel = true; e.Handled = true; };
        core.PermissionRequested += (_, e) =>
        {
            e.State = CoreWebView2PermissionState.Deny;
            e.SavesInProfile = false;
        };
        core.LaunchingExternalUriScheme += (_, e) => e.Cancel = true;
        core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
            CoreWebView2WebResourceRequestSourceKinds.All);
        core.WebResourceRequested += (_, e) =>
        {
            if (Finishing || !verified || !ReferenceEquals(view, browser) || gateway?.AllowsResource(e.Request.Uri) != true)
                e.Response = environment.CreateWebResourceResponse(null, 403, "Forbidden", "");
        };
        core.NavigationCompleted += async (_, e) =>
        {
            if (Finishing || !verified || !ReferenceEquals(view, browser) || navigation != e.NavigationId) return;
            var rendered = e.IsSuccess && e.HttpStatusCode is >= 200 and < 300
                && browser.Source is Uri source && gateway?.Allows(source.AbsoluteUri) == true;
            if (!rendered)
            {
                diagnostics?.Write(LifecycleEvent.WebViewNavigationFailed, e.HttpStatusCode, (int)e.WebErrorStatus);
                ShowNotice("椤甸潰娌℃湁鎵撳紑锛岃閲嶈瘯銆?);
                FinishSmoke(4);
                return;
            }
            browser.Visibility = Visibility.Visible;
            notice.Visibility = Visibility.Collapsed;
            loaded = true;
            if (!smoke) return;
            try
            {
                if (host is not null)
                {
                    // The fresh-install smoke requires the real upstream page to
                    // load modules, CSS and the authenticated chat view with blank native auth.
                    var ready = "false";
                    for (var attempt = 0; attempt < 25 && !closed && !smokeExiting; attempt++)
                    {
                        ready = await core.ExecuteScriptAsync("""
                            Boolean(document.querySelector('script[type="module"][src]') &&
                                [...document.styleSheets].some(s => s.href && new URL(s.href).host === location.host) &&
                                document.querySelector('#shell:not([hidden])') && location.hash === '#chat')
                            """);
                        if (ready == "true") break;
                        await Task.Delay(200);
                    }
                    if (ready != "true") { FinishSmoke(4); return; }
                }
                FinishSmoke(0);
            }
            catch (Exception ex) when (ex is InvalidOperationException or COMException)
            {
                diagnostics?.Write(LifecycleEvent.WebViewInitializationFailed, ex.HResult);
                FinishSmoke(4);
            }
        };
        core.ProcessFailed += (_, e) =>
        {
            if (Finishing || !ReferenceEquals(view, browser)) return;
            diagnostics?.Write(LifecycleEvent.WebViewFailure, e.ExitCode, (int)e.Reason, (int)e.ProcessFailedKind);
            // GPU/utility processes can restart independently and do not invalidate the chat view.
            if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited
                or CoreWebView2ProcessFailedKind.RenderProcessExited or CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)
                BrowserUnavailable("椤甸潰杩涚▼宸插仠姝㈠搷搴斻€傝閲嶆柊杩炴帴銆?);
        };
        initialized = true;
    }
}
