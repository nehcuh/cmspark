param(
  [Parameter(Mandatory)][string]$OutputFile,
  [Parameter(Mandatory)][string]$StopFile,
  [Parameter(Mandatory)][string]$ReadyFile,
  [Parameter(Mandatory)][int]$Threads,
  [string]$ExcludeDirectory = '',
  # The load ends by itself this many milliseconds after the script began, whether or not the
  # stop file ever comes. The ceiling is the fixture's own: a caller cannot raise it, so that
  # no run can wait on the load.
  [ValidateRange(1000, 240000)][int]$MaxMs = 240000,
  # Directories to read in place of the runner image's, for the fixture's own test.
  [string[]]$Root = @()
)
# Diagnostic load for the Quick Chat Windows acceptance (#917), selected only by a dispatched
# experiment. It keeps the machine's disk busy beside the acceptance by reading large files of the
# runner image without buffering, so that they are not cached and nothing else is evicted. Only
# counts leave the job: per second how much was read and how long a read waited. No file name, path
# or identifier is written. The app browser's own directory is not read, so that its first launch
# on this machine stays as cold as it would be without the load.
# Two limits end it: its own, counted from the moment this script began and at most four minutes;
# and the test that started it, which ends the process a minute after that ceiling at the latest.
$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false)
$clock = [Diagnostics.Stopwatch]::StartNew()
function Write-LoadLine([string]$Line) { [IO.File]::AppendAllText($OutputFile, $Line + "`n", $utf8) }
# What the script says of a failure of its own, as the pulse script does: the step it stopped at,
# the category and the type of the error by fixed names, and numbers. The message of the error is
# not written. The failure is the error record of a catch block of this script, or what its
# reader returned, which is the name of an exception and its code.
$script:loadErrorTypes = [Collections.Generic.HashSet[string]]::new([string[]]@(
  'ArgumentException', 'ArgumentNullException', 'ArgumentOutOfRangeException', 'InvalidOperationException', 'IOException',
  'FileNotFoundException', 'DirectoryNotFoundException', 'PathTooLongException', 'UnauthorizedAccessException', 'Win32Exception',
  'NotSupportedException', 'OverflowException', 'FormatException', 'KeyNotFoundException', 'IndexOutOfRangeException',
  'NullReferenceException', 'OutOfMemoryException', 'TimeoutException', 'PipelineStoppedException', 'CmdletInvocationException',
  'RuntimeException', 'MethodInvocationException', 'ItemNotFoundException', 'CommandNotFoundException',
  'DllNotFoundException', 'EntryPointNotFoundException'
), [StringComparer]::Ordinal)
function Get-LoadErrorName([string]$Name) {
  if ($script:loadErrorTypes.Contains($Name)) { return $Name }
  return 'other'
}
function Get-LoadErrorType($Exception) {
  if ($null -eq $Exception) { return '' }
  return Get-LoadErrorName $Exception.GetType().Name
}
function ConvertTo-LoadFailure($Failure) {
  if ($Failure -is [string]) {
    # What the reader returned: an exception's name and its facility code, nothing else.
    $matched = [regex]::Match($Failure, '^([A-Za-z]{1,64}):0x([0-9A-F]{8})$')
    return [ordered]@{
      category = 'reader'; type = (Get-LoadErrorName $matched.Groups[1].Value)
      innerType = ''; hresult = $(if ($matched.Success) { '0x' + $matched.Groups[2].Value } else { '' })
      native = $null; length = [Math]::Min(100000, $Failure.Length); line = 0
    }
  }
  $record = if ($Failure -is [Management.Automation.ErrorRecord]) { $Failure } else { $null }
  $exception = if ($record) { $record.Exception } else { $null }
  $inner = $exception
  while ($inner -and $inner.InnerException) { $inner = $inner.InnerException }
  $native = $null
  if ($inner -is [ComponentModel.Win32Exception]) { $native = [Math]::Min(65535, $inner.NativeErrorCode) }
  $line = if ($record.InvocationInfo) { [int]$record.InvocationInfo.ScriptLineNumber } else { 0 }
  return [ordered]@{
    category = $(if ($record) { [string]$record.CategoryInfo.Category } else { 'none' })
    type = (Get-LoadErrorType $exception)
    innerType = (Get-LoadErrorType $inner)
    hresult = $(if ($inner) { '0x{0:X8}' -f $inner.HResult } else { '' })
    native = $native
    length = [Math]::Min(100000, $(if ($inner) { ([string]$inner.Message).Length } else { 0 }))
    line = [Math]::Min(100000, [Math]::Max(0, $line))
  }
}
function Write-LoadFailure([string]$Stage, $Failure) {
  try {
    $fields = (ConvertTo-LoadFailure $Failure) | ConvertTo-Json -Compress
    Write-LoadLine ('{"k":"error","stage":"load","where":' + (ConvertTo-Json -InputObject $Stage -Compress) + ',' + $fields.TrimStart('{').TrimEnd('}') + '}')
  } catch { }
}
$source = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class QuickChat917DiskLoad {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct FindData {
    public uint Attributes;
    public uint CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh;
    public uint SizeHigh, SizeLow, Reserved0, Reserved1;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 14)] public string Alternate;
  }
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr FindFirstFileW(string name, out FindData data);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool FindNextFileW(IntPtr find, out FindData data);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool FindClose(IntPtr find);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr templateFile);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool ReadFile(IntPtr file, IntPtr buffer, int length, out int read, IntPtr overlapped);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern IntPtr VirtualAlloc(IntPtr address, UIntPtr size, uint type, uint protect);

  const int Block = 1 << 20, Alignment = 4096, Minimum = 4 << 20, Folder = 0x10, Link = 0x400, WalkMs = 20000;
  static readonly List<string> Files = new List<string>();
  static readonly List<long> Sizes = new List<long>();
  static readonly object _gate = new object();
  static int _next, _done, _refused, _directories;
  static long _bytes, _reads, _nanos, _slowest;
  static volatile bool _stop;
  static bool _walkStop;
  static readonly IntPtr None = new IntPtr(-1);
  static StreamWriter _progress;
  static Stopwatch _watch;

  static string Q(string value) {
    var b = new StringBuilder("\"");
    foreach (char c in value) {
      if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '-' || c == '_' || c == ' ' || c == ':') b.Append(c);
      else b.Append("\\u").Append(((int)c).ToString("x4"));
    }
    return b.Append("\"").ToString();
  }
  static string Iso() { return DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'"); }
  // One pass over each directory gives its names and sizes, so that a cold machine is not asked
  // for the attributes of every file. Links are not followed, so every file is read once and the
  // walk stays inside the given roots. The names never leave this process.
  // The walk itself pays the cold metadata cost of the image, so it is bounded: the readers
  // start with whatever the first seconds found instead of waiting for the whole tree.
  static void Collect(string directory, string exclude, int depth) {
    if (_walkStop || (_watch != null && _watch.ElapsedMilliseconds > WalkMs)) { _walkStop = true; return; }
    FindData data;
    _directories++;
    if (_progress != null && _directories % 2000 == 0) {
      _progress.WriteLine("{\"k\":\"stage\",\"where\":\"walk\",\"ms\":" + _watch.ElapsedMilliseconds + ",\"directories\":" + _directories + ",\"files\":" + Files.Count + "}");
      _progress.Flush();
    }
    IntPtr find = FindFirstFileW(directory.TrimEnd('\\') + "\\*", out data);
    if (find == None) return;
    var deeper = new List<string>();
    try {
      for (;;) {
        if (_walkStop || (_watch != null && _watch.ElapsedMilliseconds > WalkMs)) { _walkStop = true; break; }
        if ((data.Attributes & Link) != 0 || data.Name == "." || data.Name == "..") { }
        else {
          string child = directory.TrimEnd('\\') + "\\" + data.Name;
          if ((data.Attributes & Folder) != 0) {
            if (depth < 16 && (exclude.Length == 0 || !child.StartsWith(exclude, StringComparison.OrdinalIgnoreCase))) deeper.Add(child);
          } else {
            long size = ((long)data.SizeHigh << 32) | data.SizeLow;
            if (size >= Minimum && (exclude.Length == 0 || !child.StartsWith(exclude, StringComparison.OrdinalIgnoreCase))) lock (Files) { Files.Add(child); Sizes.Add(size); }
          }
        }
        if (!FindNextFileW(find, out data)) break;
      }
    } finally { FindClose(find); }
    foreach (string child in deeper) Collect(child, exclude, depth + 1);
  }
  // One reader keeps one unbuffered read of a megabyte outstanding at a time.
  static void Reader() {
    IntPtr block = VirtualAlloc(IntPtr.Zero, (UIntPtr)Block, 0x3000, 0x04);
    if (block == IntPtr.Zero) { Interlocked.Increment(ref _refused); return; }
    var watch = new Stopwatch();
    while (!_stop) {
      int index = Interlocked.Increment(ref _next) - 1;
      index %= Files.Count;
      // Generic read, all sharing, open existing, no buffering and a sequential scan hint.
      IntPtr file = CreateFileW(Files[index], 0x80000000u, 7u, IntPtr.Zero, 3u, 0x28000000u, IntPtr.Zero);
      if (file == None) { Interlocked.Increment(ref _refused); continue; }
      try {
        long left = Sizes[index] / Alignment * Alignment;
        while (left > 0 && !_stop) {
          int read;
          watch.Restart();
          bool ok = ReadFile(file, block, (int)Math.Min(Block, left), out read, IntPtr.Zero);
          watch.Stop();
          if (!ok || read <= 0) break;
          left -= read;
          lock (_gate) {
            _bytes += read;
            _reads++;
            _nanos += watch.Elapsed.Ticks;
            if (watch.ElapsedMilliseconds > _slowest) _slowest = watch.ElapsedMilliseconds;
          }
        }
      } finally { CloseHandle(file); }
      Interlocked.Increment(ref _done);
    }
  }
  // Returns null when the load ran to its stop; otherwise a short path-free failure code.
  public static string Run(string outputFile, string stopFile, string readyFile, string[] roots, string exclude, int threads, int maxMs) {
    StreamWriter output = null;
    try {
      if (IntPtr.Size != 8) return "unsupported-bitness";
      // Appending, so that the rows the script wrote before the readers were compiled stay.
      output = new StreamWriter(outputFile, true, new UTF8Encoding(false));
      var watch = Stopwatch.StartNew();
      _progress = output;
      _watch = watch;
      threads = Math.Max(1, Math.Min(16, threads));
      for (int i = 0; roots != null && i < roots.Length; i++) if (roots[i] != null && roots[i].Length > 0 && Directory.Exists(roots[i])) {
        Collect(roots[i], exclude ?? "", 0);
        output.WriteLine("{\"k\":\"stage\",\"where\":\"root\",\"i\":" + i + ",\"ms\":" + watch.ElapsedMilliseconds + ",\"directories\":" + _directories + ",\"files\":" + Files.Count + "}");
        output.Flush();
      }
      long walkMs = watch.ElapsedMilliseconds;
      var order = new List<int>();
      long total = 0, largest = 0;
      for (int i = 0; i < Files.Count; i++) { order.Add(i); total += Sizes[i]; if (Sizes[i] > largest) largest = Sizes[i]; }
      // Largest first, so that the readers stay busy on the disk for the whole run.
      order.Sort(delegate(int a, int b) { return Sizes[b].CompareTo(Sizes[a]); });
      var files = new List<string>();
      var sizes = new List<long>();
      foreach (int i in order) { files.Add(Files[i]); sizes.Add(Sizes[i]); }
      Files.Clear(); Files.AddRange(files);
      Sizes.Clear(); Sizes.AddRange(sizes);
      output.WriteLine("{\"k\":\"start\",\"t\":0,\"at\":" + Q(Iso()) + ",\"threads\":" + threads + ",\"files\":" + Files.Count + ",\"bytes\":" + total + ",\"largest\":" + largest
        + ",\"directories\":" + _directories + ",\"walkMs\":" + walkMs + ",\"roots\":" + (roots == null ? 0 : roots.Length) + ",\"budgetMs\":" + maxMs + "}");
      output.Flush();
      if (Files.Count == 0) return "no-readable-file";
      for (int i = 0; i < threads; i++) {
        Thread reader = new Thread(Reader);
        reader.IsBackground = true;
        reader.Priority = ThreadPriority.BelowNormal;
        reader.Start();
      }
      if (readyFile != null && readyFile.Length > 0) File.WriteAllText(readyFile, "ready");
      long next = 1000, seenBytes = 0, seenReads = 0, seenNanos = 0;
      int index = 0;
      for (;;) {
        // The budget is measured from this watch, which began before the walk, and the caller
        // has already taken the script's time before that off it.
        long now = watch.ElapsedMilliseconds;
        if ((stopFile != null && File.Exists(stopFile)) || now > Math.Max(1000, maxMs)) break;
        if (now < next) { Thread.Sleep(20); continue; }
        long bytes, reads, nanos, slowest;
        int done, refused;
        lock (_gate) { bytes = _bytes; reads = _reads; nanos = _nanos; slowest = _slowest; done = _done; refused = _refused; }
        double seconds = (now - (next - 1000)) / 1000.0;
        output.WriteLine("{\"k\":\"load\",\"i\":" + index++ + ",\"t\":" + now + ",\"at\":" + Q(Iso())
          + ",\"mb\":" + ((bytes - seenBytes) / 1048576.0).ToString("0.###", CultureInfo.InvariantCulture)
          + ",\"mbps\":" + ((bytes - seenBytes) / 1048576.0 / seconds).ToString("0.#", CultureInfo.InvariantCulture)
          + ",\"reads\":" + (reads - seenReads)
          + ",\"ms\":" + (reads > seenReads ? ((nanos - seenNanos) / 10000.0 / (reads - seenReads)).ToString("0.#", CultureInfo.InvariantCulture) : "null")
          + ",\"slow\":" + slowest + ",\"files\":" + done + ",\"refused\":" + refused + "}");
        output.Flush();
        seenBytes = bytes; seenReads = reads; seenNanos = nanos;
        next += 1000;
      }
      _stop = true;
      Thread.Sleep(150);
      output.WriteLine("{\"k\":\"end\",\"t\":" + watch.ElapsedMilliseconds + ",\"at\":" + Q(Iso()) + "}");
      output.Flush();
      return null;
    } catch (Exception ex) {
      try {
        if (output == null) return ex.GetType().Name + ":0x" + Marshal.GetHRForException(ex).ToString("X8");
        output.WriteLine("{\"k\":\"error\",\"stage\":\"load\",\"where\":\"run\",\"type\":" + Q(ex.GetType().Name) + ",\"hresult\":\"0x" + Marshal.GetHRForException(ex).ToString("X8") + "\"}");
        output.Flush();
      } catch { }
      return ex.GetType().Name + ":0x" + Marshal.GetHRForException(ex).ToString("X8");
    } finally {
      try { if (output != null) output.Close(); } catch { }
    }
  }
}
'@
Write-LoadLine '{"k":"stage","where":"begin"}'
try { Add-Type -TypeDefinition $source -ErrorAction Stop }
catch { Write-LoadFailure 'compile' $_; exit 0 }
if ($Root.Count) { $roots = [string[]]$Root }
else {
  $roots = @(
    $(if ($env:SystemDrive) { Join-Path $env:SystemDrive 'hostedtoolcache\windows' }),
    $env:ProgramFiles,
    ${env:ProgramFiles(x86)},
    $env:ProgramData
  ) | Where-Object { $_ }
}
Write-LoadLine ('{"k":"stage","where":"compiled","roots":' + $roots.Count + ',"clock":' + $clock.ElapsedMilliseconds + '}')
try {
  # What is left of the cap when the script has compiled its reader: the load ends at the cap
  # even if the stop file never comes.
  $budget = [int][Math]::Max([long]1000, [long]$MaxMs - $clock.ElapsedMilliseconds)
  $failure = [QuickChat917DiskLoad]::Run($OutputFile, $StopFile, $ReadyFile, [string[]]$roots, $ExcludeDirectory, $Threads, $budget)
  if ($failure) { Write-LoadFailure 'run' ([string]$failure) }
}
catch { Write-LoadFailure 'run' $_ }
exit 0
