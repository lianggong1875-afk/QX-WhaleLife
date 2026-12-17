using System.Drawing;
using System.Windows.Threading;
using Forms = System.Windows.Forms;

namespace QX.WhaleLife.Desktop;

internal sealed class DesktopTray : IDisposable
{
    private readonly Forms.NotifyIcon icon;
    private readonly Forms.ContextMenuStrip menu;
    private bool disposed;

    public DesktopTray(Dispatcher ui, Action open, Action preferences, Action stop)
    {
        menu = new Forms.ContextMenuStrip();
        menu.Items.Add("打开千星", null, (_, _) => ui.BeginInvoke(open));
        menu.Items.Add("窗口与后台", null, (_, _) => ui.BeginInvoke(preferences));
        menu.Items.Add(new Forms.ToolStripSeparator());
        menu.Items.Add("退出千星并停止后台", null, (_, _) => ui.BeginInvoke(stop));
        icon = new Forms.NotifyIcon
        {
            Text = "千星 · 仅本机后台",
            Icon = SystemIcons.Application,
            Visible = true,
            ContextMenuStrip = menu
        };
        icon.DoubleClick += (_, _) => ui.BeginInvoke(open);
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        icon.Visible = false;
        icon.Dispose();
        menu.Dispose();
    }
}
