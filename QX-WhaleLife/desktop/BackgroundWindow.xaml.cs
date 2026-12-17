using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Windows;

namespace QX.WhaleLife.Desktop;

// The close choice lives outside the swappable application folder. An explicit
// --config uses only its own directory, including a private Startup sandbox.
internal sealed class DesktopPreferences(string? config)
{
    private readonly string directory = config is null
        ? Directory.GetParent(Path.TrimEndingDirectorySeparator(AppContext.BaseDirectory))!.FullName
        : Path.GetDirectoryName(Path.GetFullPath(config))!;
    private string Marker => Path.Combine(directory, "close-to-tray");
    public bool CloseToTray
    {
        get => File.Exists(Marker);
        set
        {
            if (value) File.WriteAllText(Marker, "tray\n");
            else File.Delete(Marker);
        }
    }

    private string StartupLink
    {
        get
        {
            var startup = config is null
                ? Environment.GetFolderPath(Environment.SpecialFolder.Startup)
                : Path.Combine(directory, "Startup");
            if (string.IsNullOrEmpty(startup)) throw new IOException();
            var id = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(directory.ToUpperInvariant())))[..10];
            return Path.Combine(startup, $"千星-{id}.lnk");
        }
    }

    public bool AtLogin
    {
        get => File.Exists(StartupLink);
        set
        {
            var path = StartupLink;
            var exe = Environment.ProcessPath ?? throw new IOException();
            var args = config is null ? "--background" : $"--background --config \"{Path.GetFullPath(config)}\"";
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            var shell = Type.GetTypeFromProgID("WScript.Shell") ?? throw new IOException();
            dynamic shortcut = ((dynamic)Activator.CreateInstance(shell)!).CreateShortcut(path);
            if (File.Exists(path))
            {
                if (!string.Equals((string)shortcut.TargetPath, exe, StringComparison.OrdinalIgnoreCase) ||
                    (string)shortcut.Arguments != args) throw new IOException();
                if (!value) File.Delete(path);
            }
            else if (value)
            {
                shortcut.TargetPath = exe;
                shortcut.WorkingDirectory = AppContext.BaseDirectory;
                shortcut.Arguments = args;
                shortcut.Description = "登录 Windows 后在后台打开千星";
                shortcut.Save();
            }
        }
    }
}

internal partial class BackgroundWindow : Window
{
    public BackgroundWindow(DesktopPreferences options, bool toTray, Action<bool> setTray, Action exit)
    {
        InitializeComponent();
        CloseChoice.IsChecked = toTray;
        try { LoginChoice.IsChecked = options.AtLogin; }
        catch (IOException) { LoginChoice.IsEnabled = false; Feedback.Text = "Windows 启动文件夹不可用。"; }

        void Bind(System.Windows.Controls.CheckBox box, Action<bool> action)
        {
            // Checked/Unchecked also fires for keyboard and UI Automation toggles.
            bool reverting = false;
            box.Checked += Save;
            box.Unchecked += Save;
            void Save(object sender, RoutedEventArgs args)
            {
                if (reverting) return;
                try
                {
                    action(box.IsChecked == true);
                    Feedback.Text = "已保存";
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException or COMException or Win32Exception)
                {
                    reverting = true;
                    box.IsChecked = box.IsChecked != true;
                    reverting = false;
                    Feedback.Text = "未能保存，请检查文件夹权限或启动快捷方式。";
                }
            }
        }
        Bind(CloseChoice, enabled =>
        {
            options.CloseToTray = enabled;
            setTray(enabled);
        });
        Bind(LoginChoice, enabled => options.AtLogin = enabled);
        Quit.Click += (_, _) => { Close(); Dispatcher.BeginInvoke(exit); };
    }
}
