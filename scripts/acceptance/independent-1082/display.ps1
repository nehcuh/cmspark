# Independent non-author acceptance for PR #1082 (#723): display scale and
# mode of a disposable hosted Windows session. Records what the session
# reports before and after; it never claims a scale it did not read back.
# Output: one JSON line on stdout. C# 5 only (Windows PowerShell 5.1 host).
#
# Scale request: the relative display-config DPI request that the Windows
# Settings app also relies on (documented by the public sample
# imniko/SetDPI, itself from lihas/windows-DPI-scaling-sample): a read on the
# source returns min/current/max as step indexes relative to the recommended
# scale; a set takes one step index relative to the recommended scale. The
# step list is the Settings slider. Nothing is assumed: every request is
# followed by a read-back of the monitor's effective DPI, and a bounded sweep
# runs only if the direct request did not produce the wanted DPI.
param(
  [int]$ScalePercent = 0,
  [int]$Width = 0,
  [int]$Height = 0
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
namespace Ind1082 {
  [StructLayout(LayoutKind.Sequential)] public struct LUID { public uint LowPart; public int HighPart; }
  [StructLayout(LayoutKind.Sequential)] public struct RATIONAL { public uint Numerator; public uint Denominator; }
  [StructLayout(LayoutKind.Sequential)] public struct PATH_SOURCE { public LUID adapterId; public uint id; public uint modeInfoIdx; public uint statusFlags; }
  [StructLayout(LayoutKind.Sequential)] public struct PATH_TARGET { public LUID adapterId; public uint id; public uint modeInfoIdx; public uint outputTechnology; public uint rotation; public uint scaling; public RATIONAL refreshRate; public uint scanLineOrdering; public int targetAvailable; public uint statusFlags; }
  [StructLayout(LayoutKind.Sequential)] public struct PATH_INFO { public PATH_SOURCE source; public PATH_TARGET target; public uint flags; }
  [StructLayout(LayoutKind.Explicit, Size = 64)] public struct MODE_INFO {
    [FieldOffset(0)] public uint infoType;
    [FieldOffset(4)] public uint id;
    [FieldOffset(8)] public LUID adapterId;
    [FieldOffset(16)] public uint width;
    [FieldOffset(20)] public uint height;
    [FieldOffset(24)] public uint pixelFormat;
    [FieldOffset(28)] public int positionX;
    [FieldOffset(32)] public int positionY;
  }
  [StructLayout(LayoutKind.Sequential)] public struct DEVICE_INFO_HEADER { public int type; public uint size; public LUID adapterId; public uint id; }
  // Read (type -3): 32 bytes = header + three step indexes.
  [StructLayout(LayoutKind.Sequential)] public struct DPI_SCALE_GET { public DEVICE_INFO_HEADER header; public int minScaleRel; public int curScaleRel; public int maxScaleRel; }
  // Write (type -4): 24 bytes = header + one step index.
  [StructLayout(LayoutKind.Sequential)] public struct DPI_SCALE_SET { public DEVICE_INFO_HEADER header; public int scaleRel; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public short dmSpecVersion; public short dmDriverVersion; public short dmSize; public short dmDriverExtra;
    public int dmFields;
    public int dmPositionX; public int dmPositionY; public int dmDisplayOrientation; public int dmDisplayFixedOutput;
    public short dmColor; public short dmDuplex; public short dmYResolution; public short dmTTOption; public short dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public short dmLogPixels;
    public int dmBitsPerPel; public int dmPelsWidth; public int dmPelsHeight; public int dmDisplayFlags; public int dmDisplayFrequency;
    public int dmICMMethod; public int dmICMIntent; public int dmMediaType; public int dmDitherType; public int dmReserved1; public int dmReserved2; public int dmPanningWidth; public int dmPanningHeight;
  }
  public class PathRow { public long adapter; public uint sourceId; public uint targetId; public uint width; public uint height; public int x; public int y; public uint outputTechnology; }
  // One flag set tried in the documented call order: buffer sizes, then the arrays.
  public class QueryRow { public uint flags; public int sizesRc, queryRc, paths, modes, retries; public bool ok; }
  public class ScaleRead {
    public int rc, minRel, curRel, maxRel, recommended, current, minimum, maximum, structSize;
    // rcTarget, rcSource: the result of the request with the target's and with
    // the source's identifier; ids: which one the session answered ("target",
    // "source"), else "none".
    public int rcTarget, rcSource;
    public string ids = "none";
    public bool valid;
    // How the display configuration was read: the flag set that answered and
    // what its two calls returned.
    public uint flags; public int sizesRc, queryRc, paths, modes;
  }
  public class ScaleAttempt { public string step; public int scaleRel; public int rc; public int dpiAfter; public bool wanted; public int rcTarget, rcSource; public string ids = "none"; }
  // Where the display request is made: the interactive session or not. The
  // input desktop is reduced to its being the default one; the session lock
  // state has no documented single-field read, so it is not reported.
  public class EnvRow {
    public int sessionId = -1, remoteSession = -1, connectState = -1;
    public string inputDesktop = "unavailable";
  }
  public static class Disp {
    // The Settings slider, in order.
    static readonly int[] Steps = { 100, 125, 150, 175, 200, 225, 250, 300, 350, 400, 450, 500 };
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
    [DllImport("user32.dll")] public static extern IntPtr GetThreadDpiAwarenessContext();
    [DllImport("user32.dll")] public static extern int GetAwarenessFromDpiAwarenessContext(IntPtr ctx);
    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int n);
    [DllImport("user32.dll")] static extern int GetDisplayConfigBufferSizes(uint flags, out uint numPaths, out uint numModes);
    [DllImport("user32.dll")] static extern int QueryDisplayConfig(uint flags, ref uint numPaths, [Out] PATH_INFO[] paths, ref uint numModes, [Out] MODE_INFO[] modes, IntPtr topology);
    [DllImport("user32.dll")] static extern int DisplayConfigGetDeviceInfo(ref DPI_SCALE_GET request);
    [DllImport("user32.dll")] static extern int DisplayConfigSetDeviceInfo(ref DPI_SCALE_SET request);
    // GetDpiForMonitor is exported by shcore.dll (Windows 8.1+), not user32.dll.
    [DllImport("shcore.dll")] static extern uint GetDpiForMonitor(IntPtr hmon, int type, out uint dpiX, out uint dpiY);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT pt, uint flags);
    [DllImport("user32.dll")] static extern IntPtr GetDesktopWindow();
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);
    [DllImport("gdi32.dll")] static extern int GetDeviceCaps(IntPtr dc, int index);
    [DllImport("user32.dll")] static extern bool SystemParametersInfo(int action, int param, ref int value, int winIni);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool EnumDisplaySettingsW(string device, int modeNum, ref DEVMODE dm);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int ChangeDisplaySettingsExW(string device, ref DEVMODE dm, IntPtr hwnd, uint flags, IntPtr param);
    [DllImport("wtsapi32.dll", CharSet = CharSet.Unicode)] static extern bool WTSQuerySessionInformationW(IntPtr server, int session, int infoClass, out IntPtr buffer, out uint bytes);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr buffer);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformationW(IntPtr handle, int index, StringBuilder info, uint length, out uint needed);
    [DllImport("kernel32.dll")] static extern bool ProcessIdToSessionId(IntPtr process, out int session);

    public static EnvRow Environment() {
      EnvRow e = new EnvRow();
      try { int s; if (ProcessIdToSessionId(System.Diagnostics.Process.GetCurrentProcess().Handle, out s)) e.sessionId = s; } catch (Exception) { }
      try { e.remoteSession = GetSystemMetrics(0x1000); } catch (Exception) { }
      // WTS_CURRENT_SERVER_HANDLE, the current session, WTSSessionInfoEx (25):
      // the connect state follows the level, the reserved field and the session id.
      try {
        IntPtr buffer; uint bytes;
        if (WTSQuerySessionInformationW(IntPtr.Zero, -1, 25, out buffer, out bytes)) {
          if (bytes >= 20) e.connectState = Marshal.ReadInt32(buffer, 16);
          WTSFreeMemory(buffer);
        }
      } catch (Exception) { }
      // DESKTOP_READOBJECTS and UOI_NAME.
      try {
        IntPtr desktop = OpenInputDesktop(0, false, 0x1);
        if (desktop != IntPtr.Zero) {
          StringBuilder name = new StringBuilder(256); uint needed;
          if (GetUserObjectInformationW(desktop, 2, name, 512, out needed)) e.inputDesktop = name.ToString() == "Default" ? "Default" : "not-default";
          CloseDesktop(desktop);
        }
      } catch (Exception) { }
      return e;
    }

    public static bool PhysicalContext() { return GetAwarenessFromDpiAwarenessContext(GetThreadDpiAwarenessContext()) == 2; }
    public static bool EnterPerMonitorV2() {
      try { return SetProcessDpiAwarenessContext(new IntPtr(-4)) && PhysicalContext(); } catch (Exception) { return false; }
    }
    public static int[] Screen() { return new int[] { GetSystemMetrics(0), GetSystemMetrics(1) }; }
    // The primary monitor's effective DPI (the Settings app's scale), as a
    // per-monitor-v2 process reads it; 0 when the session does not offer it.
    public static uint Dpi() {
      uint x, y; POINT p = new POINT(); p.X = 0; p.Y = 0;
      IntPtr mon = MonitorFromPoint(p, 1);
      if (mon == IntPtr.Zero) return 0;
      uint rc;
      try { rc = GetDpiForMonitor(mon, 0, out x, out y); } catch (Exception) { return 0; }
      return rc == 0 ? x : 0;
    }
    // Two independent readings of the same value: the desktop window's DPI and
    // the screen device context's logical pixels per inch. 0 when unavailable.
    public static int[] OtherDpi() {
      int[] r = new int[] { 0, 0 };
      try { uint w = GetDpiForWindow(GetDesktopWindow()); if (w > 0) r[0] = (int)w; } catch (Exception) { }
      try {
        IntPtr dc = GetDC(IntPtr.Zero);
        if (dc != IntPtr.Zero) { r[1] = GetDeviceCaps(dc, 88); ReleaseDC(IntPtr.Zero, dc); }
      } catch (Exception) { }
      return r;
    }
    // The documented call order: buffer sizes first, then the arrays. The flag
    // sets are tried in turn; the first that answers is used and every result
    // is kept. (-1000 - code when the display configuration could not be read;
    // -4 when no flag set answered at all.)
    static readonly uint[] FlagSets = { 0x12, 0x2, 0x11, 0x1 };
    public static List<QueryRow> Queries = new List<QueryRow>();
    public static int QueryCalls = 0;
    public static int LegacyNullArrayRc = -99;
    // The row of the flag set that answered the last read.
    public static QueryRow Answered = null;
    static int Query(out PATH_INFO[] paths, out MODE_INFO[] modes, out int code) {
      paths = new PATH_INFO[0]; modes = new MODE_INFO[0];
      code = -4;
      Answered = null;
      QueryCalls += 1;
      bool first = QueryCalls == 1;
      foreach (uint flags in FlagSets) {
        QueryRow row = new QueryRow(); row.flags = flags;
        if (first) Queries.Add(row);
        uint n = 0, m = 0;
        try { row.sizesRc = GetDisplayConfigBufferSizes(flags, out n, out m); } catch (Exception) { row.sizesRc = -1; }
        if (row.sizesRc != 0) { if (code == -4) code = -1000 - row.sizesRc; continue; }
        for (int attempt = 0; attempt < 4; attempt++) {
          PATH_INFO[] p = new PATH_INFO[n]; MODE_INFO[] q = new MODE_INFO[m];
          uint pn = n, qm = m;
          try { row.queryRc = QueryDisplayConfig(flags, ref pn, p, ref qm, q, IntPtr.Zero); } catch (Exception) { row.queryRc = -1; }
          row.retries = attempt + 1;
          if (row.queryRc != 0) {
            if (row.queryRc != 122) break;
            try { row.sizesRc = GetDisplayConfigBufferSizes(flags, out n, out m); } catch (Exception) { row.sizesRc = -1; }
            if (row.sizesRc != 0) break;
            continue;
          }
          if (pn > p.Length || qm > q.Length) { row.queryRc = -2; break; }
          paths = new PATH_INFO[pn]; Array.Copy(p, paths, pn);
          modes = new MODE_INFO[qm]; Array.Copy(q, modes, qm);
          row.paths = (int)pn; row.modes = (int)qm; row.ok = true;
          Answered = row;
          return 0;
        }
        if (code == -4) code = -1000 - (row.sizesRc != 0 ? row.sizesRc : row.queryRc);
      }
      return code;
    }
    // The undocumented form used by the third-round driver (sizes asked from
    // QueryDisplayConfig itself with empty arrays); recorded once, never relied on.
    public static int LegacyNullArrayQuery() {
      uint n = 0, m = 0;
      try { return QueryDisplayConfig(2, ref n, null, ref m, null, IntPtr.Zero); } catch (Exception) { return -1; }
    }
    public static QueryRow[] QueryRows() { return Queries.ToArray(); }
    static bool At(PATH_INFO p, MODE_INFO[] modes, int x, int y) {
      if (p.source.modeInfoIdx >= modes.Length) return false;
      MODE_INFO s = modes[p.source.modeInfoIdx];
      return s.infoType == 1 && s.positionX == x && s.positionY == y;
    }
    // The source at the origin of the desktop (the primary display), else the first.
    static int Pick(PATH_INFO[] paths, MODE_INFO[] modes) {
      for (int i = 0; i < paths.Length; i++) if (At(paths[i], modes, 0, 0)) return i;
      return 0;
    }
    public static PathRow[] Paths() {
      PATH_INFO[] paths; MODE_INFO[] modes; int code;
      if (Query(out paths, out modes, out code) != 0) return new PathRow[0];
      List<PathRow> rows = new List<PathRow>();
      foreach (PATH_INFO p in paths) {
        PathRow r = new PathRow();
        r.adapter = ((long)p.source.adapterId.HighPart << 32) | (uint)p.source.adapterId.LowPart;
        r.sourceId = p.source.id; r.targetId = p.target.id; r.outputTechnology = p.target.outputTechnology;
        if (p.source.modeInfoIdx < modes.Length) {
          MODE_INFO s = modes[p.source.modeInfoIdx];
          r.width = s.width; r.height = s.height; r.x = s.positionX; r.y = s.positionY;
        }
        rows.Add(r);
      }
      return rows.ToArray();
    }
    public static ScaleRead ReadScale() {
      PATH_INFO[] paths; MODE_INFO[] modes; int code;
      ScaleRead r = new ScaleRead(); r.rc = -2;
      r.structSize = Marshal.SizeOf(typeof(DPI_SCALE_GET));
      int q = Query(out paths, out modes, out code);
      // The row of the flag set that answered (or nothing, when none did).
      if (Answered != null) { r.flags = Answered.flags; r.sizesRc = Answered.sizesRc; r.queryRc = Answered.queryRc; r.paths = Answered.paths; r.modes = Answered.modes; }
      if (q != 0) { r.rc = code; return r; }
      if (paths.Length == 0) { r.rc = -3; return r; }
      PATH_INFO p = paths[Pick(paths, modes)];
      // The request is made with the target's identifier first and, when that
      // is refused, with the source's; which one the session answers is kept.
      DPI_SCALE_GET req = new DPI_SCALE_GET();
      req.header.type = -3; req.header.size = (uint)r.structSize;
      req.header.adapterId = p.target.adapterId; req.header.id = p.target.id;
      try { r.rc = DisplayConfigGetDeviceInfo(ref req); } catch (Exception) { r.rc = -1; }
      r.rcTarget = r.rc;
      if (r.rc != 0) {
        req = new DPI_SCALE_GET();
        req.header.type = -3; req.header.size = (uint)r.structSize;
        req.header.adapterId = p.source.adapterId; req.header.id = p.source.id;
        try { r.rc = DisplayConfigGetDeviceInfo(ref req); } catch (Exception) { r.rc = -1; }
      }
      r.rcSource = r.rc;
      r.ids = r.rc == 0 ? (r.rcTarget == 0 ? "target" : "source") : "none";
      r.minRel = req.minScaleRel; r.curRel = req.curScaleRel; r.maxRel = req.maxScaleRel;
      int rec = Math.Abs(r.minRel);
      if (r.rc == 0 && rec < Steps.Length && rec + r.curRel >= 0 && rec + r.curRel < Steps.Length && rec + r.maxRel < Steps.Length) {
        r.recommended = Steps[rec]; r.current = Steps[rec + r.curRel]; r.minimum = Steps[0]; r.maximum = Steps[rec + r.maxRel];
        r.valid = true;
      }
      return r;
    }
    // One step index relative to the recommended scale. ids is the identifier
    // the read succeeded with ("target" or "source"); when the read was
    // refused for both ("none"), each set tries the target's, then the source's.
    public static ScaleAttempt SetScale(int scaleRel, string ids) {
      PATH_INFO[] paths; MODE_INFO[] modes; int code;
      ScaleAttempt a = new ScaleAttempt(); a.scaleRel = scaleRel; a.rc = -2;
      int q = Query(out paths, out modes, out code);
      if (q != 0) { a.rc = code; return a; }
      if (paths.Length == 0) { a.rc = -3; return a; }
      PATH_INFO p = paths[Pick(paths, modes)];
      bool targetFirst = ids != "source";
      bool both = ids != "target" && ids != "source";
      for (int i = 0; i < (both ? 2 : 1); i++) {
        bool useTarget = both ? (i == 0 ? targetFirst : !targetFirst) : targetFirst;
        DPI_SCALE_SET req = new DPI_SCALE_SET();
        req.header.type = -4; req.header.size = (uint)Marshal.SizeOf(typeof(DPI_SCALE_SET));
        req.header.adapterId = useTarget ? p.target.adapterId : p.source.adapterId;
        req.header.id = useTarget ? p.target.id : p.source.id;
        req.scaleRel = scaleRel;
        try { a.rc = DisplayConfigSetDeviceInfo(ref req); } catch (Exception) { a.rc = -1; }
        if (useTarget) a.rcTarget = a.rc; else a.rcSource = a.rc;
        if (a.rc == 0) { a.ids = useTarget ? "target" : "source"; return a; }
      }
      return a;
    }
    // Index of the recommended scale, negated (0 = recommended), as the
    // system reports it to legacy readers; -1 when it cannot be read.
    public static int RecommendedOverride() {
      int value = 0;
      try { if (!SystemParametersInfo(0x009E, 0, ref value, 0)) return -1; return value; } catch (Exception) { return -1; }
    }
    public static int StepIndex(int percent) {
      for (int i = 0; i < Steps.Length; i++) if (Steps[i] == percent) return i;
      return -1;
    }
    public static int ModeCount() {
      int n = 0; DEVMODE dm = new DEVMODE(); dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
      for (int i = 0; i < 512; i++) { if (!EnumDisplaySettingsW(null, i, ref dm)) break; n++; }
      return n;
    }
    public static bool ModeListed(int w, int h) {
      DEVMODE dm = new DEVMODE(); dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
      for (int i = 0; i < 512; i++) {
        if (!EnumDisplaySettingsW(null, i, ref dm)) break;
        if (dm.dmPelsWidth == w && dm.dmPelsHeight == h) return true;
      }
      return false;
    }
    public static int[] Mode() {
      DEVMODE dm = new DEVMODE(); dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
      if (!EnumDisplaySettingsW(null, -1, ref dm)) return new int[] { 0, 0, 0, 0 };
      return new int[] { (int)dm.dmPelsWidth, (int)dm.dmPelsHeight, (int)dm.dmBitsPerPel, (int)dm.dmDisplayFrequency };
    }
    // Returns test-result, set-result and the mode's own reported width/height afterwards.
    public static int[] SetMode(int w, int h) {
      DEVMODE dm = new DEVMODE(); dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
      if (!EnumDisplaySettingsW(null, -1, ref dm)) return new int[] { -100, 0, 0 };
      dm.dmPelsWidth = w; dm.dmPelsHeight = h;
      dm.dmFields = 0x80000 | 0x100000;
      int test = ChangeDisplaySettingsExW(null, ref dm, IntPtr.Zero, 2, IntPtr.Zero);
      if (test != 0) return new int[] { test, -1, 0 };
      int set = ChangeDisplaySettingsExW(null, ref dm, IntPtr.Zero, 0x1, IntPtr.Zero);
      return new int[] { test, set, 0 };
    }
  }
}
'@

function PathRows {
  $out = @()
  foreach ($p in [Ind1082.Disp]::Paths()) {
    $out += @{ adapter = $p.adapter; sourceId = $p.sourceId; targetId = $p.targetId; width = $p.width; height = $p.height; x = $p.x; y = $p.y; outputTechnology = $p.outputTechnology }
  }
  return ,$out
}
function ReadOf($r) {
  return @{ rc = $r.rc; rcTarget = $r.rcTarget; rcSource = $r.rcSource; ids = [string]$r.ids; minRel = $r.minRel; curRel = $r.curRel; maxRel = $r.maxRel; recommended = $r.recommended; current = $r.current; minimum = $r.minimum; maximum = $r.maximum; valid = [bool]$r.valid; structSize = $r.structSize; flags = $r.flags; sizesRc = $r.sizesRc; queryRc = $r.queryRc; paths = $r.paths; modes = $r.modes }
}
function QueryRows {
  $out = @()
  foreach ($q in [Ind1082.Disp]::QueryRows()) {
    $out += @{ flags = $q.flags; sizesRc = $q.sizesRc; queryRc = $q.queryRc; retries = $q.retries; paths = $q.paths; modes = $q.modes; ok = [bool]$q.ok }
  }
  return ,$out
}
# Display adapter facts of the disposable session (name and driver version
# are system facts); an empty row when the query fails or is slow.
function VideoRows {
  $out = @()
  try {
    foreach ($v in (Get-CimInstance -ClassName Win32_VideoController -OperationTimeoutSec 10 -ErrorAction Stop)) {
      $out += @{ name = [string]$v.Name; driverVersion = [string]$v.DriverVersion; width = [int]$v.CurrentHorizontalResolution; height = [int]$v.CurrentVerticalResolution }
    }
  } catch { $out = @() }
  return ,$out
}
# The monitor's effective DPI, read back until it is non-zero.
function ReadDpi {
  $value = [Ind1082.Disp]::Dpi()
  for ($i = 0; $i -lt 12 -and $value -eq 0; $i++) { Start-Sleep -Milliseconds 250; $value = [Ind1082.Disp]::Dpi() }
  return $value
}
# A scale change is applied asynchronously: wait for the wanted effective DPI.
function WaitDpi([int]$wanted, [int]$timeoutMs) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $value = [Ind1082.Disp]::Dpi()
  while ($sw.ElapsedMilliseconds -lt $timeoutMs -and $value -ne $wanted) { Start-Sleep -Milliseconds 250; $value = [Ind1082.Disp]::Dpi() }
  return $value
}

try {
  $perMonitor = [Ind1082.Disp]::EnterPerMonitorV2()
  $modeBefore = [Ind1082.Disp]::Mode()
  $dpiBefore = ReadDpi
  $pathsBefore = PathRows
  $scaleBefore = ReadOf ([Ind1082.Disp]::ReadScale())
  $overrideBefore = [Ind1082.Disp]::RecommendedOverride()
  $otherBefore = [Ind1082.Disp]::OtherDpi()
  $modesListed = [Ind1082.Disp]::ModeCount()
  # The undocumented sizing form of the third-round driver, asked once so the
  # receipt shows what the session answers to it.
  $legacyNullArrayRc = [Ind1082.Disp]::LegacyNullArrayQuery()
  $environment = [Ind1082.Disp]::Environment()
  $videoControllers = VideoRows
  $queryRows = QueryRows

  # --- mode -------------------------------------------------------------------
  $modeAttempts = @()
  $wantedModes = @()
  if ($Width -gt 0 -and $Height -gt 0) { $wantedModes += ,@($Width, $Height) }
  else { foreach ($m in @('1920,1080', '1680,1050', '1600,900', '1440,900', '1366,768', '1280,800', '1280,720')) { $parts = $m.Split(','); $wantedModes += ,@([int]$parts[0], [int]$parts[1]) } }
  foreach ($m in $wantedModes) {
    if ($m[0] -eq $modeBefore[0] -and $m[1] -eq $modeBefore[1]) { $modeAttempts += @{ requested = @($m); skipped = 'already'; listed = $true }; break }
    $listed = [Ind1082.Disp]::ModeListed($m[0], $m[1])
    if (-not $listed) { $modeAttempts += @{ requested = @($m); skipped = 'not-listed'; listed = $false }; continue }
    $r = [Ind1082.Disp]::SetMode($m[0], $m[1])
    $now = [Ind1082.Disp]::Mode()
    $modeAttempts += @{ requested = @($m); listed = $true; test = $r[0]; set = $r[1]; mode = @($now) }
    if ($r[0] -eq 0 -and $r[1] -eq 0 -and $now[0] -eq $m[0] -and $now[1] -eq $m[1]) { break }
    Start-Sleep -Milliseconds 500
  }
  Start-Sleep -Milliseconds 1500
  $modeAfterMode = [Ind1082.Disp]::Mode()
  $dpiAfterMode = ReadDpi

  # --- scale ------------------------------------------------------------------
  $dpiAttempts = @()
  $appliedDpiWritten = $false
  $scaleStep = 'none'
  $dpiFinal = $dpiAfterMode
  $scaleError = $null
  $readForDirect = $null
  $scaleIds = 'none'
  $scaleCapped = $false
  $acceptedButIneffective = 0
  if ($ScalePercent -gt 0) {
    # A fault in this section is a recorded fact; the readings taken after
    # it are still printed. The raw error text can name paths.
    try {
      $wanted = [int](96 * $ScalePercent / 100)
      $idxWanted = [Ind1082.Disp]::StepIndex($ScalePercent)
      $direct = @()
      $read = [Ind1082.Disp]::ReadScale()
      $readForDirect = ReadOf $read
      $scaleIds = [string]$read.ids
      # The comma binds tighter than the minus in PowerShell: each pair is built
      # from a string and one parenthesised difference.
      if ($read.valid) {
        $idxRec = [Ind1082.Disp]::StepIndex($read.recommended)
        if ($idxWanted -ge 0 -and $idxRec -ge 0) { $direct += ,@('recommended-from-read', ($idxWanted - $idxRec)) }
      }
      $idxOverride = [Ind1082.Disp]::RecommendedOverride()
      if ($idxOverride -ge 0 -and $idxWanted -ge 0) { $direct += ,@('recommended-from-override', ($idxWanted - $idxOverride)) }
      $order = @()
      foreach ($d in $direct) { $order += ,$d }
      foreach ($rel in @(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, -1, -2, -3, -4, -5, -6, -7, -8)) { $order += ,@('sweep', $rel) }
      $seen = @{}
      foreach ($o in $order) {
        $key = [string]$o[1]
        if ($seen.ContainsKey($key)) { continue }
        $seen[$key] = $true
        $a = [Ind1082.Disp]::SetScale([int]$o[1], $scaleIds)
        $after = 0
        $hit = $false
        if ($a.rc -eq 0) {
          $after = WaitDpi $wanted 4000
          $hit = ($after -eq $wanted)
        } else { $after = [Ind1082.Disp]::Dpi() }
        $dpiAttempts += @{ step = [string]$o[0]; scaleRel = $a.scaleRel; ids = [string]$a.ids; rc = $a.rc; rcTarget = $a.rcTarget; rcSource = $a.rcSource; dpiAfter = $after; wanted = $hit }
        if ($hit) { $scaleStep = [string]$o[0]; $dpiFinal = $after; break }
        if ($a.rc -eq 0) {
          $acceptedButIneffective += 1
          # A request the session accepts without reaching the wanted scale
          # is tried four times at most; each one waits for the read-back.
          if ($acceptedButIneffective -ge 4) { $scaleCapped = $true; break }
          Start-Sleep -Milliseconds 600
        }
      }
      Start-Sleep -Milliseconds 2000
      $dpiFinal = [Ind1082.Disp]::Dpi()
      if ($dpiFinal -eq $wanted) {
        # The primary display's scale as legacy readers expect it (the public
        # sample does the same); this session is disposable.
        try {
          $key = 'HKCU:\Control Panel\Desktop\WindowMetrics'
          Set-ItemProperty -Path $key -Name 'AppliedDPI' -Value ([int]($ScalePercent * 0.96)) -Type DWord -ErrorAction Stop
          $appliedDpiWritten = $true
        } catch { $appliedDpiWritten = $false }
      }
    } catch {
      $scaleMessage = [string]$_.Exception.Message -replace '[A-Za-z]:\\[^\s"'']+', '[path]'
      $scaleMessage = $scaleMessage -replace '\s+', ' '
      if ($scaleMessage.Length -gt 200) { $scaleMessage = $scaleMessage.Substring(0, 200) }
      $scaleKind = [string]$_.Exception.GetType().FullName
      if ($_.Exception.InnerException) { $scaleKind += ' / ' + [string]$_.Exception.InnerException.GetType().FullName }
      $scaleError = 'SCALE_SECTION_FAILED ' + $scaleKind + ' line ' + [string]$_.InvocationInfo.ScriptLineNumber + ' ' + $scaleMessage
    }
  }
  $dpiFinal = [Ind1082.Disp]::Dpi()
  $modeFinal = [Ind1082.Disp]::Mode()
  $pathsAfter = PathRows
  $scaleAfter = ReadOf ([Ind1082.Disp]::ReadScale())
  $overrideAfter = [Ind1082.Disp]::RecommendedOverride()
  $otherAfter = [Ind1082.Disp]::OtherDpi()
  $scaleReadBack = 0
  if ($dpiFinal -gt 0) { $scaleReadBack = [math]::Round(100 * $dpiFinal / 96, 4) }
  $achieved = $true
  $note = 'none'
  if ($ScalePercent -gt 0 -and $dpiFinal -ne [int](96 * $ScalePercent / 100)) { $achieved = $false; $note = 'wanted effective DPI was not read back' }
  if ($scaleCapped -and -not $achieved) { $note = 'wanted effective DPI was not read back; requests the session accepted but that did not reach it were capped' }
  $scaleReadForDirect = $readForDirect
  [ordered]@{
    perMonitorV2 = [bool]$perMonitor
    psVersion = [string]$PSVersionTable.PSVersion
    requested = @{ scalePercent = $ScalePercent; width = $Width; height = $Height }
    environment = @{ sessionId = $environment.sessionId; remoteSession = $environment.remoteSession; connectState = $environment.connectState; inputDesktop = [string]$environment.inputDesktop; videoControllers = @($videoControllers) }
    # The display configuration read: what the session answered to each flag set
    # of the first read, and to the undocumented sizing form.
    queries = @{ calls = [Ind1082.Disp]::QueryCalls; firstRead = @($queryRows); legacyNullArrayRc = $legacyNullArrayRc }
    before = @{ mode = @($modeBefore); dpi = $dpiBefore; desktopWindowDpi = $otherBefore[0]; deviceCapsDpi = $otherBefore[1]; paths = @($pathsBefore); scale = $scaleBefore; recommendedOverrideIndex = $overrideBefore }
    modesListed = $modesListed
    modeAttempts = @($modeAttempts)
    afterModeChange = @{ mode = @($modeAfterMode); dpi = $dpiAfterMode }
    scaleReadForDirect = $scaleReadForDirect
    dpiAttempts = @($dpiAttempts)
    scaleStep = $scaleStep
    scaleError = $scaleError
    scaleCapped = $scaleCapped
    acceptedButIneffective = $acceptedButIneffective
    appliedDpiWritten = $appliedDpiWritten
    after = @{ mode = @($modeFinal); dpi = $dpiFinal; desktopWindowDpi = $otherAfter[0]; deviceCapsDpi = $otherAfter[1]; scalePercent = $scaleReadBack; screen = @([Ind1082.Disp]::Screen()); paths = @($pathsAfter); scale = $scaleAfter; recommendedOverrideIndex = $overrideAfter }
    scaleAchieved = $achieved
    note = $note
  } | ConvertTo-Json -Depth 6 -Compress
} catch {
  # The driver reads this line; the raw error text can name paths.
  $message = [string]$_.Exception.Message -replace '[A-Za-z]:\\[^\s"'']+', '[path]'
  $message = $message -replace '\s+', ' '
  if ($message.Length -gt 240) { $message = $message.Substring(0, 240) }
  [ordered]@{ error = 'SCRIPT_FAILED'; kind = [string]$_.Exception.GetType().FullName; id = [string]$_.FullyQualifiedErrorId; line = [string]$_.InvocationInfo.ScriptLineNumber; message = $message; psVersion = [string]$PSVersionTable.PSVersion } | ConvertTo-Json -Compress
  exit 1
}
