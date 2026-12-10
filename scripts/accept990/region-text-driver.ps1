# Fabricated multi-line target window + drag on the INSTALLED product's own region picker.
# Adapted from companion/tests/fixtures/mini-region-driver.ps1 (v1.17.1): no system-wide input
# injection, only PostMessage to a picker whose parent is the installed tray process.
param([Parameter(Mandatory)][int]$TrayPid, [Parameter(Mandatory)][string]$Finished, [ValidateSet('english','mixed')][string]$Variant = 'english')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
public class Accept990RegionDriver {
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
  public static IntPtr FindPicker() { return FindWindow(null, "CMspark Mini - Select region"); }
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point p);
  [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hwnd, ref Point p);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);
  public static void Mouse(IntPtr h, Point p, uint msg, int button) {
    if (WindowFromPoint(p) != h || !ScreenToClient(h,ref p)) throw new Exception("picker not at test coordinates");
    int packed = ((p.Y & 65535) << 16) | (p.X & 65535);
    if (!PostMessage(h,msg,new IntPtr(button),new IntPtr(packed))) throw new Exception("could not deliver test event");
  }
}
'@ -ReferencedAssemblies System.Drawing
$null = [Accept990RegionDriver]::SetThreadDpiAwarenessContext([IntPtr]::new(-4))
$form = New-Object Windows.Forms.Form
$form.FormBorderStyle = 'None'
$form.StartPosition = 'Manual'
$form.AutoScaleMode = 'None'
$form.ClientSize = New-Object Drawing.Size(640,300)
$form.Location = New-Object Drawing.Point(100,120)
$form.TopMost = $true
$form.ShowInTaskbar = $false
$form.BackColor = [Drawing.Color]::White
$label = New-Object Windows.Forms.Label
$label.AutoSize = $false
$label.Location = New-Object Drawing.Point(50,60)
$label.Size = New-Object Drawing.Size(540,190)
$label.BackColor = [Drawing.Color]::White
$label.ForeColor = [Drawing.Color]::Black
$label.Font = New-Object Drawing.Font('Consolas',34,[Drawing.FontStyle]::Regular,[Drawing.GraphicsUnit]::Pixel)
# Entirely fictional acceptance content. Chinese is built from code points so this file
# stays pure ASCII (Windows PowerShell 5.1 would misread BOM-less UTF-8 as ANSI).
if ($Variant -eq 'mixed') {
  $zhNote = -join ([char[]](0x6CE8,0x610F,0xFF1A))
  $zhKeep = -join ([char[]](0x4FDD,0x7559,0x539F,0x6587,0x3002))
  $label.Text = $zhNote + 'Payment failed 42' + "`n" + $zhKeep + "`n" + 'Alpha Bravo Charlie'
} else {
  $label.Text = "Alpha Bravo Charlie`n`nDelta Echo 42`nGolf Hotel India"
}
$form.Controls.Add($label)
$watch = [Diagnostics.Stopwatch]::StartNew()
$clock = New-Object Windows.Forms.Timer
$clock.Interval = 150
$sent = $false
$failure = $null
$form.Add_Shown({
  $form.Refresh()
  $form.Activate()
  # Probe bare form area: the Label child control has its own HWND.
  $spot = $form.PointToScreen([Drawing.Point]::new(20,20))
  if ([Accept990RegionDriver]::WindowFromPoint($spot) -ne $form.Handle) {
    $script:failure = 'fabricated window is not visible'
    $form.Close()
    return
  }
  [Console]::WriteLine('READY')
  $clock.Start()
})
$clock.Add_Tick({
  try {
    if ($watch.Elapsed.TotalSeconds -gt 90) { throw 'picker did not complete' }
    if (Test-Path -LiteralPath $Finished) { $form.Close(); return }
    if ($sent) { return }
    $h = [Accept990RegionDriver]::FindPicker()
    if ($h -eq [IntPtr]::Zero) { return }
    [uint32]$pickerPid = 0
    $null = [Accept990RegionDriver]::GetWindowThreadProcessId($h,[ref]$pickerPid)
    $candidate = Get-CimInstance Win32_Process -Filter "ProcessId=$pickerPid"
    # The installed tray (node.exe ... cmspark-agent.js tray) owns the picker, not this harness.
    if ($candidate.ParentProcessId -ne $TrayPid -or $candidate.Name -ne 'powershell.exe' -or
      $candidate.CommandLine -notmatch 'mini-region\.ps1"?\s+-OwnerPid\s+\d+') { return }
    $script:sent = $true
    # Reverse drag: start bottom-right, release top-left. Selection is 550 x 210 logical pixels.
    $a = $form.PointToScreen([Drawing.Point]::new(590,260))
    $b = $form.PointToScreen([Drawing.Point]::new(40,50))
    [Accept990RegionDriver]::Mouse($h,$a,0x201,1)
    [Accept990RegionDriver]::Mouse($h,$b,0x200,1)
    [Accept990RegionDriver]::Mouse($h,$b,0x202,0)
  } catch {
    $script:failure = $_.Exception.Message
    $form.Close()
  }
})
try { [void]$form.ShowDialog() } finally { $clock.Dispose(); $form.Dispose() }
if ($failure) { [Console]::Error.WriteLine($failure); exit 1 }
