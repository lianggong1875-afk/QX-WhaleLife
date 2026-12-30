using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows.Threading;
using Forms = System.Windows.Forms;

namespace QX.WhaleLife.Desktop;

internal sealed class DesktopTray : IDisposable
{
    private readonly Forms.NotifyIcon icon;
    private readonly Forms.ContextMenuStrip menu;
    private readonly Icon? customIcon;
    private bool disposed;

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool DestroyIcon(nint hIcon);

    private static Icon? CreateStarIcon()
    {
        try
        {
            using var bitmap = new Bitmap(32, 32);
            using (var g = Graphics.FromImage(bitmap))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);
                using var bg = new SolidBrush(Color.FromArgb(38, 35, 68));
                using var bgPath = new GraphicsPath();
                const int r = 7;
                bgPath.AddArc(0, 0, r * 2, r * 2, 180, 90);
                bgPath.AddArc(32 - r * 2, 0, r * 2, r * 2, 270, 90);
                bgPath.AddArc(32 - r * 2, 32 - r * 2, r * 2, r * 2, 0, 90);
                bgPath.AddArc(0, 32 - r * 2, r * 2, r * 2, 90, 90);
                bgPath.CloseFigure();
                g.FillPath(bg, bgPath);

                using var star = new SolidBrush(Color.FromArgb(255, 234, 172));
                using var starPath = new GraphicsPath();
                starPath.AddBezier(16f, 4f, 17.3f, 10.7f, 21.3f, 14.7f, 28f, 16f);
                starPath.AddBezier(28f, 16f, 21.3f, 17.3f, 17.3f, 21.3f, 16f, 28f);
                starPath.AddBezier(16f, 28f, 14.7f, 21.3f, 10.7f, 17.3f, 4f, 16f);
                starPath.AddBezier(4f, 16f, 10.7f, 14.7f, 14.7f, 10.7f, 16f, 4f);
                starPath.CloseFigure();
                g.FillPath(star, starPath);
            }
            var handle = bitmap.GetHicon();
            try { return (Icon)Icon.FromHandle(handle).Clone(); }
            finally { DestroyIcon(handle); }
        }
        catch
        {
            return null;
        }
    }

    public DesktopTray(Dispatcher ui, Action open, Action preferences, Action stop)
    {
        menu = new Forms.ContextMenuStrip();
        menu.Items.Add("鎵撳紑鍗冩槦", null, (_, _) => ui.BeginInvoke(open));
        menu.Items.Add("绐楀彛涓庡悗鍙?, null, (_, _) => ui.BeginInvoke(preferences));
        menu.Items.Add(new Forms.ToolStripSeparator());
        menu.Items.Add("閫€鍑哄崈鏄熷苟鍋滄鍚庡彴", null, (_, _) => ui.BeginInvoke(stop));
        customIcon = CreateStarIcon();
        icon = new Forms.NotifyIcon
        {
            Text = "鍗冩槦 路 浠呮湰鏈哄悗鍙?,
            Icon = customIcon ?? SystemIcons.Application,
            Visible = true,
            ContextMenuStrip = menu
        };
        icon.MouseClick += (_, e) =>
        {
            if (e.Button == Forms.MouseButtons.Left) ui.BeginInvoke(open);
        };
        icon.DoubleClick += (_, _) => ui.BeginInvoke(open);
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        icon.Visible = false;
        icon.Dispose();
        customIcon?.Dispose();
        menu.Dispose();
    }
}
