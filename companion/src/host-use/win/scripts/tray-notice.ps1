$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
$owner = Get-Process -Id ([int]$env:CMSPARK_NOTICE_OWNER) -ErrorAction Stop
Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase,System.Xaml
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TrayNoticePlacement {
    [StructLayout(LayoutKind.Sequential)] struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] struct Monitor { public int Size; public Rect Bounds, Work; public int Flags; }
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point cursor);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(Point point, int fallback);
    [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr monitor, ref Monitor info);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, int flags);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr hwnd, int index);
    [DllImport("user32.dll")] static extern int SetWindowLong(IntPtr hwnd, int index, int style);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    public static void DpiAware() { try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) {} }
    public static IntPtr MonitorAtLaunch() { Point point; GetCursorPos(out point); return MonitorFromPoint(point, 2); }
    public static void NoActivate(IntPtr hwnd) { SetWindowLong(hwnd,-20,GetWindowLong(hwnd,-20)|0x08000000|0x80); }
    public static void Place(IntPtr hwnd, IntPtr screen, bool toast) {
        var monitor=new Monitor { Size=Marshal.SizeOf(typeof(Monitor)) }; Rect rect;
        if (!GetMonitorInfo(screen,ref monitor)||!GetWindowRect(hwnd,out rect)) return;
        int width=rect.Right-rect.Left,height=rect.Bottom-rect.Top,margin=12;
        try { margin=(int)Math.Round(12*GetDpiForWindow(hwnd)/96.0); } catch (EntryPointNotFoundException) {}
        var area=monitor.Work;
        int x=toast?area.Right-width-margin:area.Left+(area.Right-area.Left-width)/2;
        int y=toast?area.Bottom-height-margin:area.Top+(area.Bottom-area.Top-height)/2;
        SetWindowPos(hwnd,IntPtr.Zero,Math.Max(area.Left,x),Math.Max(area.Top,y),0,0,0x0015);
    }
}
'@
[TrayNoticePlacement]::DpiAware()
$display = [TrayNoticePlacement]::MonitorAtLaunch()
$transient = [int]$request.seconds -gt 0
$window = [Windows.Window]::new()
$window.Title = $request.title
$window.WindowStyle = 'None'
$window.ResizeMode = 'NoResize'
$window.AllowsTransparency = $true
$window.Background = [Windows.Media.Brushes]::Transparent
$window.SizeToContent = 'Height'
$window.Width = if ($transient) { 207 } elseif ($request.fields) { 265 } else { 350 }
$window.ShowActivated = [bool]$request.fields
$window.ShowInTaskbar = !$transient
$window.Topmost = $transient
$window.FontFamily = [Windows.Media.FontFamily]::new('Segoe UI, Microsoft YaHei UI')
$system = [Windows.SystemParameters]::HighContrast
$brushes = [Windows.Media.BrushConverter]::new()
function Paint($hex, $fallback) { if ($system) { return $fallback }; return $brushes.ConvertFromString($hex) }
$paper = Paint '#FBF8FF' ([Windows.SystemColors]::WindowBrush)
$ink = Paint '#1B1A32' ([Windows.SystemColors]::WindowTextBrush)
$muted = Paint '#514F68' ([Windows.SystemColors]::WindowTextBrush)
$accent = Paint '#4C3AC0' ([Windows.SystemColors]::HighlightBrush)
$onAccent = Paint '#FFFFFF' ([Windows.SystemColors]::HighlightTextBrush)
$outline = Paint '#B1ADD1' ([Windows.SystemColors]::WindowTextBrush)
$tonal = Paint '#EDE9FF' ([Windows.SystemColors]::ControlBrush)

function Label([string]$text, $color, [int]$size) {
    $result = [Windows.Controls.TextBlock]::new()
    $result.Text = $text; $result.FontSize = $size; $result.Foreground = $color
    $result.TextWrapping = 'Wrap'; $result.VerticalAlignment = 'Center'
    return $result
}
function Brand {
    $logo = [Windows.Controls.Canvas]::new(); $logo.Width = 24; $logo.Height = 24
    $glyph = [Windows.Shapes.Path]::new()
    $glyph.Data = [Windows.Media.Geometry]::Parse('M5,5 L12,12 5,19 M12,12 L20,12')
    $glyph.Stroke = $onAccent; $glyph.StrokeThickness = 2.3; $glyph.StrokeStartLineCap = 'Round'; $glyph.StrokeEndLineCap = 'Round'
    [void]$logo.Children.Add($glyph)
    $core = [Windows.Shapes.Path]::new(); $core.Fill = $onAccent
    $core.Data = [Windows.Media.Geometry]::Parse('M12,7.5 16.5,12 12,16.5 7.5,12 Z')
    [void]$logo.Children.Add($core)
    foreach ($xy in @(@(5,5),@(5,19),@(20,12))) {
        $node = [Windows.Shapes.Ellipse]::new(); $node.Width = 4.6; $node.Height = 4.6; $node.Fill = $onAccent
        [Windows.Controls.Canvas]::SetLeft($node,$xy[0]-2.3); [Windows.Controls.Canvas]::SetTop($node,$xy[1]-2.3)
        [void]$logo.Children.Add($node)
    }
    $box = [Windows.Controls.Viewbox]::new(); $box.Width = 18; $box.Height = 18; $box.Child = $logo
    $tile = [Windows.Controls.Border]::new(); $tile.Width = 27; $tile.Height = 27; $tile.Background = $accent
    $tile.CornerRadius = 8; $tile.Child = $box; $tile.Margin = '0,0,8,0'
    return $tile
}
function CloseButton([string]$caption) {
    $b = [Windows.Controls.Button]::new()
    $b.Content = $caption; $b.Cursor = 'Hand'
    [Windows.Automation.AutomationProperties]::SetName($b,'关闭')
    $b.Template = [Windows.Markup.XamlReader]::Parse('<ControlTemplate xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" TargetType="Button"><Border CornerRadius="14" Background="{TemplateBinding Background}" Padding="{TemplateBinding Padding}"><ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/></Border></ControlTemplate>')
    $b.Add_Click({$window.Close()})
    return $b
}
$card = [Windows.Controls.Border]::new(); $card.CornerRadius = '16,16,10,16'; $card.BorderThickness = 1; $card.BorderBrush = $outline; $card.Background = $paper
$body = [Windows.Controls.StackPanel]::new(); $card.Child = $body; $window.Content = $card
$head = [Windows.Controls.DockPanel]::new(); $head.Margin = '11,10,9,7'
$headFrame = [Windows.Controls.Border]::new(); $headFrame.CornerRadius = '15,15,0,0'; $headFrame.Child = $head
if (!$transient) { $headFrame.Background = $tonal }
[void]$body.Children.Add($headFrame)
$brand = Brand; [Windows.Controls.DockPanel]::SetDock($brand,'Left'); [void]$head.Children.Add($brand)
if ($transient) {
    $close = CloseButton '×'; $close.Width = 23; $close.Height = 23; $close.FontSize = 15
    $close.Focusable = $false; $close.Background = [Windows.Media.Brushes]::Transparent; $close.Foreground = $muted
    [Windows.Controls.DockPanel]::SetDock($close,'Right'); [void]$head.Children.Add($close)
}
$heading = Label $window.Title $ink 14; $heading.FontWeight = 'SemiBold'; [void]$head.Children.Add($heading)
$content = [Windows.Controls.StackPanel]::new()
$scroll = [Windows.Controls.ScrollViewer]::new(); $scroll.Content = $content
$scroll.MaxHeight = [Math]::Max(72,[Math]::Floor([Windows.SystemParameters]::WorkArea.Height * .55))
$scroll.VerticalScrollBarVisibility = 'Auto'; $scroll.Margin = if ($transient) { '46,0,10,10' } else { '13,6,13,4' }
[void]$body.Children.Add($scroll)
if ($request.fields) {
    foreach ($field in $request.fields) {
        $row = [Windows.Controls.DockPanel]::new()
        $row.Margin = '0,4,0,4'; $name = Label $field.label $muted 12; $name.Width = 66
        [Windows.Controls.DockPanel]::SetDock($name,'Left'); [void]$row.Children.Add($name)
        [void]$row.Children.Add((Label $field.value $ink 12))
        [void]$content.Children.Add($row)
        if ($field -ne $request.fields[-1]) {
            $separator = [Windows.Controls.Border]::new(); $separator.Height = 1; $separator.Background = $tonal; [void]$content.Children.Add($separator)
        }
    }
} else { [void]$content.Children.Add((Label $request.message $muted 13)) }
if (!$transient) {
    $close = CloseButton '关闭'; $close.Background = $accent; $close.Foreground = $onAccent
    $close.HorizontalAlignment = 'Right'; $close.Padding = '16,4'; $close.MinWidth = 64; $close.MinHeight = 30; $close.Margin = '12,6,12,10'
    [void]$body.Children.Add($close)
    $window.Add_PreviewKeyDown({ if ($_.Key -eq 'Escape') { $window.Close() } })
}
$helper = [Windows.Interop.WindowInteropHelper]::new($window)
$window.Add_SourceInitialized({ if ($transient) { [TrayNoticePlacement]::NoActivate($helper.Handle) } })
$window.Add_ContentRendered({ [TrayNoticePlacement]::Place($helper.Handle,$display,$transient) })
$ownerTimer = [Windows.Threading.DispatcherTimer]::new(); $ownerTimer.Interval = [TimeSpan]::FromSeconds(2)
$ownerTimer.Add_Tick({ if ($owner.HasExited) { $window.Close() } })
$ownerTimer.Start()
$timer = [Windows.Threading.DispatcherTimer]::new()
if ($transient) {
    $timer.Interval = [TimeSpan]::FromSeconds([int]$request.seconds)
    $timer.Add_Tick({ $window.Close() }); $window.Add_ContentRendered({ $timer.Start() })
}
$window.Add_Closed({ $ownerTimer.Stop(); $timer.Stop(); $window.Dispatcher.InvokeShutdown() })
$window.Show()
[Windows.Threading.Dispatcher]::Run()
