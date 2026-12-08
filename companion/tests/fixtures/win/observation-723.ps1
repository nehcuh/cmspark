# GitHub #723 D2 unshipped fixed-content observation windows; no user-window enumeration or input.
param([Parameter(Mandatory=$true)][ValidateSet('occluded','clear')][string]$Mode,
 [Parameter(Mandatory=$true)][string]$Ready, [Parameter(Mandatory=$true)][string]$VerifyRequest,
 [Parameter(Mandatory=$true)][string]$Verified)
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop' -or $PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1) { throw 'D2_723_DESKTOP51_REQUIRED' }
Microsoft.PowerShell.Utility\Add-Type -AssemblyName PresentationFramework
Microsoft.PowerShell.Utility\Add-Type -AssemblyName PresentationCore
Microsoft.PowerShell.Utility\Add-Type -AssemblyName WindowsBase
Microsoft.PowerShell.Utility\Add-Type -AssemblyName System.Xaml
$refs = @([System.Windows.Window].Assembly.Location, [System.Windows.Media.Brushes].Assembly.Location, [System.Windows.Threading.Dispatcher].Assembly.Location, [System.Xaml.XamlReader].Assembly.Location, [System.IO.FileSystemWatcher].Assembly.Location)
Microsoft.PowerShell.Utility\Add-Type -ReferencedAssemblies $refs -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;
using System.Windows.Interop;
public static class ObservationFixture723 {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll", EntryPoint="GetWindowLongW")] static extern int GetWindowLong(IntPtr hwnd, int index);
  [DllImport("user32.dll", EntryPoint="SetWindowLongW")] static extern int SetWindowLong(IntPtr hwnd, int index, int value);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", SetLastError=true)] static extern IntPtr GetWindow(IntPtr h, uint command);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);
  const uint GW_HWNDPREV = 3; // the window above in Z order
  const int DWMWA_CLOAKED = 14;
  const int MAX_OCCLUDERS = 6;
  static RECT RectOf(IntPtr h) { RECT r; if(!GetWindowRect(h, out r)) throw new InvalidOperationException("D2_723_RECT_QUERY_FAILED"); return r; }
  static bool Valid(RECT r) { return r.Right > r.Left && r.Bottom > r.Top; }
  static bool Intersects(RECT a, RECT b) { return a.Left < b.Right && b.Left < a.Right && a.Top < b.Bottom && b.Top < a.Bottom; }
  static string RectJson(RECT r) { return "{\"x\":"+r.Left+",\"y\":"+r.Top+",\"width\":"+(r.Right-r.Left)+",\"height\":"+(r.Bottom-r.Top)+"}"; }
  // Independent Z-order query: every visible, uncloked window above the target
  // whose physical rect intersects it. Only hwnd/rect/owned are published.
  static string OccludersJson(IntPtr target, uint self, out bool truncated) {
    truncated=false; int count=0;
    var sb=new StringBuilder(); var seen=new List<IntPtr>(); seen.Add(target);
    RECT tr=RectOf(target);
    IntPtr h=GetWindow(target, GW_HWNDPREV);
    for (int steps=0; h!=IntPtr.Zero; steps++) {
      if (steps > 4096) throw new InvalidOperationException("D2_723_ZORDER_TRAVERSAL_RUNAWAY");
      if (seen.Contains(h)) { h=GetWindow(h, GW_HWNDPREV); continue; }
      seen.Add(h);
      if (IsWindowVisible(h)) {
        int cloaked=0;
        if (DwmGetWindowAttribute(h, DWMWA_CLOAKED, out cloaked, 4)!=0) throw new InvalidOperationException("D2_723_CLOAK_QUERY_FAILED");
        if (cloaked==0) {
          uint pid=0; uint tid=GetWindowThreadProcessId(h, out pid);
          if (tid==0 || pid==0) throw new InvalidOperationException("D2_723_PID_QUERY_FAILED");
          RECT r=RectOf(h);
          if (Valid(r) && Intersects(r, tr)) {
            if (count==MAX_OCCLUDERS) { truncated=true; break; }
            if (count>0) sb.Append(',');
            sb.Append("{\"hwnd\":").Append(h.ToInt64()).Append(",\"rect\":").Append(RectJson(r)).Append(",\"owned\":").Append(pid==self?"true":"false").Append('}');
            count++;
          }
        }
      }
      h=GetWindow(h, GW_HWNDPREV);
    }
    return sb.ToString();
  }
  // Fixed fictional markers only: the target and the owned overlay never render
  // real content, and no title/ pixel ever leaves this fixture.
  static Window Pattern(bool overlay, string mode) {
    var w = new Window { Title = overlay ? "CMspark fixed observation overlay 723" : "CMspark fixed observation acceptance 723",
      WindowStartupLocation=WindowStartupLocation.Manual, ResizeMode=ResizeMode.NoResize, Topmost=true };
    var grid = new Grid { Background=Brushes.White };
    grid.Children.Add(new TextBlock { Text = overlay ? "OVERLAY723" : "TARGET723", FontSize = overlay ? 28 : 48,
      Foreground = Brushes.Black, HorizontalAlignment=HorizontalAlignment.Center, VerticalAlignment=VerticalAlignment.Center });
    w.Content=grid;
    if (!overlay) { w.Left=80; w.Top=80; w.Width=420; w.Height=240; return w; }
    // clear: the owned overlay sits beside the target and intersects nothing;
    // occluded: the same owned overlay covers part of the target client area.
    w.Width=260; w.Height=120; w.ShowActivated=false;
    if (mode == "clear") { w.Left=600; w.Top=400; } else { w.Left=140; w.Top=140; }
    w.SourceInitialized += delegate { var h=new WindowInteropHelper(w).Handle; SetWindowLong(h,-20,GetWindowLong(h,-20)|0x08000000); if((GetWindowLong(h,-20)&0x08000000)==0) throw new InvalidOperationException("D2_723_NOACTIVATE_REQUIRED"); };
    return w;
  }
  static void Publish(string file, Window target, Window other) {
    var h=new WindowInteropHelper(target).Handle;
    var o=other==null ? IntPtr.Zero : new WindowInteropHelper(other).Handle;
    uint pid; uint self=(uint)System.Diagnostics.Process.GetCurrentProcess().Id;
    if(!IsWindow(h) || GetWindowThreadProcessId(h,out pid)==0 || pid!=self ||
      (o!=IntPtr.Zero && (!IsWindow(o) || !IsWindowVisible(o) || GetWindowThreadProcessId(o,out pid)==0 || pid!=self))) throw new InvalidOperationException("D2_723_OWNED_WINDOW_REQUIRED");
    if(o==IntPtr.Zero) throw new InvalidOperationException("D2_723_OWNED_WINDOW_REQUIRED");
    RECT tr=RectOf(h), or=RectOf(o);
    if(!Valid(tr) || !Valid(or)) throw new InvalidOperationException("D2_723_RECT_INVALID");
    bool truncated; string occluders=OccludersJson(h, self, out truncated);
    string json="{\"hwnd\":"+h.ToInt64()+",\"other\":"+o.ToInt64()+",\"foreground\":"+GetForegroundWindow().ToInt64()+",\"minimized\":"+(IsIconic(h)?"true":"false")+",\"desktop51\":true,\"targetRect\":"+RectJson(tr)+",\"otherRect\":"+RectJson(or)+",\"occluders\":["+occluders+"],\"occludersTruncated\":"+(truncated?"true":"false")+"}";
    using(var s=new FileStream(file+".pending",FileMode.CreateNew,FileAccess.Write,FileShare.None))
    using(var writer=new StreamWriter(s,new System.Text.UTF8Encoding(false))) writer.Write(json);
    File.Move(file+".pending",file);
  }
  public static void Run(string mode,string ready,string request,string verified) {
    Window target=Pattern(false,mode), other=null;
    var dispatcher=target.Dispatcher;
    bool rendered=false, verifiedOnce=false;
    var watcher=new FileSystemWatcher(Path.GetDirectoryName(request),Path.GetFileName(request));
    watcher.NotifyFilter=NotifyFilters.FileName;
    Action verify=delegate {
      if (!rendered || verifiedOnce || !File.Exists(request)) return;
      verifiedOnce=true; Publish(verified,target,other);
    };
    watcher.Created += delegate { dispatcher.BeginInvoke(verify); };
    watcher.EnableRaisingEvents=true;
    target.ContentRendered += delegate {
      if(rendered) return; rendered=true;
      target.Activate();
      other=Pattern(true,mode); other.Show();
      Publish(ready,target,other); verify();
    };
    var timer=new DispatcherTimer { Interval=TimeSpan.FromSeconds(45) };
    timer.Tick += delegate { timer.Stop(); target.Close(); };
    target.Closed += delegate { if(other!=null) other.Close(); };
    timer.Start();
    try { target.ShowDialog(); } finally { timer.Stop(); watcher.Dispose(); if(other!=null) other.Close(); }
  }
}
'@
[ObservationFixture723]::Run($Mode,$Ready,$VerifyRequest,$Verified)
