param(
  [Parameter(Mandatory)][string]$OutputFile,
  [Parameter(Mandatory)][string]$StopFile,
  [Parameter(Mandatory)][string]$ReadyFile,
  [string]$Profile = '',
  [string[]]$Watched = @('chrome.exe', 'msedge.exe'),
  [int]$IntervalMs = 50,
  [int]$RingMs = 30000,
  [int]$FineMs = 20000,
  [int]$MaxMs = 240000
)
# De-identified machine pulse for the Quick Chat Windows acceptance (#917). It samples the
# isolated runner while the acceptance runs and writes one JSON object per line: system counters,
# per-process deltas under a per-run tag, and the thread states and loaded module names of the
# watched browser tree. It never records raw process identifiers, command lines, window titles
# or paths; files of the isolated browser profile keep their base and inner directory names only.
$ErrorActionPreference = 'Stop'
$script:startedUtc = [DateTime]::UtcNow
$utf8 = [Text.UTF8Encoding]::new($false)
function Write-PulseLine([string]$Line) { [IO.File]::AppendAllText($OutputFile, $Line + "`n", $utf8) }
# What the script says of a failure of its own: the step it stopped at, the category and the type
# of the error by fixed names, and numbers. The message of the error is not written: it can name
# a path, an account or a file of the machine. The failure is the error record of a catch block
# of this script, or what its reader returned, which is the name of an exception and its code.
$script:pulseErrorTypes = [Collections.Generic.HashSet[string]]::new([string[]]@(
  'ArgumentException', 'ArgumentNullException', 'ArgumentOutOfRangeException', 'InvalidOperationException', 'IOException',
  'FileNotFoundException', 'DirectoryNotFoundException', 'PathTooLongException', 'UnauthorizedAccessException', 'Win32Exception',
  'NotSupportedException', 'OverflowException', 'FormatException', 'KeyNotFoundException', 'IndexOutOfRangeException',
  'NullReferenceException', 'OutOfMemoryException', 'TimeoutException', 'PipelineStoppedException', 'CmdletInvocationException',
  'RuntimeException', 'MethodInvocationException', 'ItemNotFoundException', 'CommandNotFoundException',
  'DllNotFoundException', 'EntryPointNotFoundException'
), [StringComparer]::Ordinal)
function Get-PulseErrorName([string]$Name) {
  if ($script:pulseErrorTypes.Contains($Name)) { return $Name }
  return 'other'
}
function Get-PulseErrorType($Exception) {
  if ($null -eq $Exception) { return '' }
  return Get-PulseErrorName $Exception.GetType().Name
}
function ConvertTo-PulseFailure($Failure) {
  if ($Failure -is [string]) {
    # What the reader returned: an exception's name and its facility code, nothing else.
    $matched = [regex]::Match($Failure, '^([A-Za-z]{1,64}):0x([0-9A-F]{8})$')
    return [ordered]@{
      category = 'reader'; type = (Get-PulseErrorName $matched.Groups[1].Value)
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
    type = (Get-PulseErrorType $exception)
    innerType = (Get-PulseErrorType $inner)
    hresult = $(if ($inner) { '0x{0:X8}' -f $inner.HResult } else { '' })
    native = $native
    length = [Math]::Min(100000, $(if ($inner) { ([string]$inner.Message).Length } else { 0 }))
    line = [Math]::Min(100000, [Math]::Max(0, $line))
  }
}
function Write-PulseFailure([string]$Stage, $Failure) {
  try {
    $fields = (ConvertTo-PulseFailure $Failure) | ConvertTo-Json -Compress
    Write-PulseLine ('{"k":"error","stage":"pulse","where":' + (ConvertTo-Json -InputObject $Stage -Compress) + ',' + $fields.TrimStart('{').TrimEnd('}') + '}')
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

public static class QuickChat917Pulse {
  [StructLayout(LayoutKind.Sequential)]
  struct PerfInfo {
    public uint Size;
    public UIntPtr CommitTotal, CommitLimit, CommitPeak, PhysicalTotal, PhysicalAvailable, SystemCache, KernelTotal, KernelPaged, KernelNonpaged, PageSize;
    public uint HandleCount, ProcessCount, ThreadCount;
  }
  [StructLayout(LayoutKind.Explicit, Size = 16)]
  struct PdhValue {
    [FieldOffset(0)] public uint Status;
    [FieldOffset(8)] public double Double;
  }
  [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int informationClass, byte[] information, int length, out int returnLength);
  [DllImport("kernel32.dll")] public static extern ulong GetTickCount64();
  [DllImport("kernel32.dll")] static extern bool GetSystemTimes(out long idle, out long kernel, out long user);
  // The unprefixed names live in psapi.dll as forwarders only; kernel32.dll exports the K32 names.
  [DllImport("kernel32.dll", EntryPoint = "K32GetPerformanceInfo")] static extern bool GetPerformanceInfo(out PerfInfo information, uint size);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", EntryPoint = "K32EnumProcessModulesEx", SetLastError = true)] static extern bool EnumProcessModulesEx(IntPtr process, IntPtr modules, int size, out int needed, uint filter);
  [DllImport("kernel32.dll", EntryPoint = "K32GetModuleBaseNameW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)] static extern uint GetModuleBaseNameW(IntPtr process, IntPtr module, StringBuilder name, int size);
  [DllImport("iphlpapi.dll")] static extern uint GetExtendedTcpTable(byte[] table, ref int size, bool order, int family, int tableClass, uint reserved);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] static extern uint PdhOpenQueryW(string source, IntPtr userData, out IntPtr query);
  [DllImport("pdh.dll", CharSet = CharSet.Unicode, ExactSpelling = true)] static extern uint PdhAddEnglishCounterW(IntPtr query, string path, IntPtr userData, out IntPtr counter);
  [DllImport("pdh.dll")] static extern uint PdhCollectQueryData(IntPtr query);
  [DllImport("pdh.dll")] static extern uint PdhGetFormattedCounterValue(IntPtr counter, uint format, out IntPtr type, out PdhValue value);
  [DllImport("pdh.dll")] static extern uint PdhCloseQuery(IntPtr query);

  static readonly string[] Counters = {
    @"\Processor(_Total)\% DPC Time", @"\System\Context Switches/sec",
    @"\PhysicalDisk(_Total)\Disk Read Bytes/sec", @"\PhysicalDisk(_Total)\Disk Write Bytes/sec",
    @"\PhysicalDisk(_Total)\Disk Reads/sec", @"\PhysicalDisk(_Total)\Disk Writes/sec",
    @"\PhysicalDisk(_Total)\Current Disk Queue Length", @"\PhysicalDisk(_Total)\Avg. Disk sec/Read",
    @"\PhysicalDisk(_Total)\Avg. Disk sec/Write", @"\PhysicalDisk(_Total)\% Idle Time",
    @"\Memory\Pages Input/sec", @"\Memory\Pages Output/sec", @"\Memory\Page Faults/sec",
    @"\Memory\Cache Faults/sec", @"\Memory\Available MBytes",
    @"\Processor Information(_Total)\% of Maximum Frequency", @"\Processor Information(_Total)\% Processor Performance",
    @"\Processor Information(_Total)\% Processor Utility", @"\Memory\Page Reads/sec",
    @"\PhysicalDisk(_Total)\Avg. Disk Bytes/Read", @"\Memory\Standby Cache Normal Priority Bytes", @"\Memory\Modified Page List Bytes",
    @"\System\File Read Bytes/sec", @"\System\File Read Operations/sec", @"\Memory\Cache Bytes"
  };
  sealed class Proc {
    public uint Pid, Parent, Handles;
    public int Tag, EntryOffset, ThreadCount, CoThreads;
    public string Name = "";
    public long Created, User, Kernel, Faults, ReadOps, WriteOps, ReadBytes, WriteBytes, WorkingSet, HardFaults;
    public long CoUser, CoKernel, CoFaults, CoReadOps, CoWriteOps, CoReadBytes, CoWriteBytes, CoWorkingSet;
    public bool Seen, Watched, CoNew, HasHandles;
    public IntPtr Handle = IntPtr.Zero;
    public Dictionary<ulong, int> ThreadTags = new Dictionary<ulong, int>();
    public Dictionary<ulong, long[]> ThreadTimes = new Dictionary<ulong, long[]>();
    public List<string> Modules = new List<string>();
  }
  static byte[] _buffer = new byte[4 << 20];
  static GCHandle _pin;
  static Dictionary<uint, Proc> _tracked = new Dictionary<uint, Proc>();
  static List<Proc> _order = new List<Proc>(), _born = new List<Proc>(), _closing = new List<Proc>();
  static List<string> _coExits = new List<string>();
  static Dictionary<string, int> _errors = new Dictionary<string, int>();
  static Queue<string> _ring = new Queue<string>();
  static int _ringMax, _nextTag, _pidOffset = 80, _nameOffset = 56, _threadOffset = -1, _stride = 80, _wsOffset, _handles = 0, _io = 1, _names = 1, _samples;
  static string _shape = "", _slots = "[]", _probe = "";
  static string[] _watched = new string[0];
  static string _tcpState = "";
  static StreamWriter _out;
  static Process _self;
  static object _gate = new object();
  static volatile bool _stop, _fine;
  static ulong _fineUntil;
  static long _lastIdle, _lastKernel, _lastUser, _coSelf;
  static bool _haveTimes;
  static double _lastBusy = double.NaN, _lastPrivileged = double.NaN;
  static double[] _lastValues;
  static string _lastMemory = "[]";
  static IntPtr _query = IntPtr.Zero;
  static IntPtr[] _counter = new IntPtr[0];
  static byte[] _tcp = new byte[1 << 16];

  static long I64(byte[] b, int o) {
    return (long)((ulong)b[o] | ((ulong)b[o + 1] << 8) | ((ulong)b[o + 2] << 16) | ((ulong)b[o + 3] << 24) | ((ulong)b[o + 4] << 32) | ((ulong)b[o + 5] << 40) | ((ulong)b[o + 6] << 48) | ((ulong)b[o + 7] << 56));
  }
  static uint I32(byte[] b, int o) { return (uint)(b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)); }
  static int I16(byte[] b, int o) { return b[o] | (b[o + 1] << 8); }
  static string Iso(DateTime value) { return "\"" + value.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture) + "\""; }
  static string Q(string value) {
    var b = new StringBuilder("\"");
    foreach (char c in value) {
      if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '-' || c == '_' || c == ' ' || c == ':') b.Append(c);
      else b.Append("\\u").Append(((int)c).ToString("x4"));
    }
    return b.Append("\"").ToString();
  }
  static string N(double value) { return double.IsNaN(value) || double.IsInfinity(value) ? "null" : value.ToString("0.###", CultureInfo.InvariantCulture); }
  // Magnitude class of a value: only its order of size leaves the machine.
  static string Class(long value) {
    return value == 0 ? "0" : value < 0 ? "k" : value < 0x100 ? "a" : value < 0x10000 ? "b" : value < 0x100000000L ? "c"
      : value < (1L << 40) ? "d" : value < (1L << 48) ? "e" : value < (1L << 56) ? "f" : "g";
  }
  static long Ms(long fileTime) { return fileTime <= 0 ? 0 : (fileTime + 5000) / 10000; }
  static uint Port(uint raw) { return ((raw & 0xff) << 8) | ((raw >> 8) & 0xff); }
  static void Emit(string row) { try { lock (_gate) { _out.WriteLine(row); } } catch { } }
  static void Error(string stage, Exception ex, ulong tick) {
    int seen;
    _errors.TryGetValue(stage, out seen);
    seen++;
    _errors[stage] = seen;
    if (seen != 1 && seen % 100 != 0) return;
    string message = ex.Message ?? "";
    // An entry point or library that is missing names only the function and its library.
    bool plain = message.StartsWith("NT_") || message.StartsWith("TCP_") || ex is EntryPointNotFoundException || ex is DllNotFoundException;
    Emit("{\"k\":\"error\",\"stage\":" + Q(stage) + ",\"t\":" + tick + ",\"type\":" + Q(ex.GetType().Name) + ",\"hresult\":\"0x" + Marshal.GetHRForException(ex).ToString("X8") + "\",\"code\":" + Q(plain ? message : "") + ",\"n\":" + seen + "}");
  }
  static string Name(byte[] b, int used, int o, long baseAddress) {
    int length = I16(b, o);
    long pointer = I64(b, o + 8);
    if (length <= 0 || pointer <= 0) return "";
    long relative = pointer - baseAddress;
    if (relative < 0 || relative + length > used) return "";
    return Encoding.Unicode.GetString(b, (int)relative, length);
  }
  static int Query() {
    for (;;) {
      int used;
      int status = NtQuerySystemInformation(5, _buffer, _buffer.Length, out used);
      if (status == 0) return used;
      if ((uint)status != 0xC0000004u || _buffer.Length >= (64 << 20)) throw new InvalidOperationException("NT_" + ((uint)status).ToString("X8"));
      if (_pin.IsAllocated) _pin.Free();
      _buffer = new byte[_buffer.Length * 2];
      _pin = GCHandle.Alloc(_buffer, GCHandleType.Pinned);
    }
  }
  // The system process table has no stable public layout across releases, so the offsets are
  // located from live data. A thread array candidate is accepted only when every entry holds as
  // many thread entries as its own count says and each names its own process with sane state
  // values; an image name candidate only when nearly every name points into the buffer.
  static bool ThreadsMatch(byte[] b, int used, int pidOffset, int start, int stride) {
    int off = 0, entries = 0, threads = 0;
    for (;;) {
      int next = (int)I32(b, off);
      int end = next == 0 ? used : off + next;
      int count = (int)I32(b, off + 4);
      int span = end - off - start;
      if (next != 0 && next < 256 || end > used) { _probe = "size e" + entries; return false; }
      // The leading idle entry carries system totals in place of its own counts.
      long pid = I64(b, off + pidOffset);
      if (pid != 0) {
        // The image name is appended after the threads, inside the same entry.
        if (count > 4096 || span < count * stride || span - count * stride > 2048) { _probe = "span e" + entries + " n" + count + " s" + span; return false; }
        for (int i = 0; i < count; i++) {
          int t = off + start + i * stride;
          // Threads of the earliest system processes carry a small creation time; zero and small
          // values are kept, only a value beyond a calendar date is refused.
          long created = I64(b, t + 16);
          bool owner = I64(b, t + 40) == pid;
          int state = (int)I32(b, t + 68), wait = (int)I32(b, t + 72);
          if (!owner || state < 0 || state > 8 || wait < 0 || wait > 64 || created > 150000000000000000L) {
            _probe = "thread e" + entries + " t" + i + " p" + (owner ? 1 : 0) + " s" + state + " w" + wait + " c" + Class(created);
            return false;
          }
          threads++;
        }
      }
      entries++;
      if (next == 0) break;
      off += next;
    }
    if (entries < 5 || threads < 20) { _probe = "short e" + entries + " t" + threads; return false; }
    _probe = "";
    return true;
  }
  static bool NamesMatch(byte[] b, int used, int o, long baseAddress) {
    int off = 0, entries = 0, named = 0, timed = 0;
    for (;;) {
      int next = (int)I32(b, off);
      int end = next == 0 ? used : off + next;
      if (next != 0 && (next < 256 || end > used)) return false;
      int length = I16(b, off + o), maximum = I16(b, off + o + 2);
      long pointer = I64(b, off + o + 8), created = I64(b, off + o - 24);
      if (length < 0 || length > maximum || maximum > 1024 || (length & 1) != 0) return false;
      if (length == 0) { if (pointer != 0) return false; } else {
        long relative = pointer - baseAddress;
        if (relative < 0 || relative + length > used) return false;
        named++;
      }
      if (created == 0 || created >= 120000000000000000L && created <= 150000000000000000L) timed++;
      entries++;
      if (next == 0) break;
      off += next;
    }
    return named * 5 >= entries * 4 && timed * 10 >= entries * 9;
  }
  // Every entry but the leading idle one must hold a small positive handle count.
  static int HandleState(byte[] b, int used) {
    int off = 0, matched = 0, entries = 0;
    for (;;) {
      int next = (int)I32(b, off);
      int end = next == 0 ? used : off + next;
      if (off > 0 && I32(b, off + _nameOffset + 40) <= 0x2000000u) matched++;
      entries++;
      if (next == 0) break;
      off += next;
    }
    return entries > 1 && matched == entries - 1 ? 1 : 2;
  }
  // Page faults, the working set, four quota values, page file use under its peak, private pages
  // and six I/O counts form one block behind the address-space sizes. Its position is accepted
  // where every entry holds its address-space sizes in order, its working set and its peak are
  // page aligned and within the machine's sizes, its page file use under its peak and
  // non-negative quota and I/O values, and at least half of the entries a working set. The peak
  // is not required to cover the current set: the kernel's own entries report a small peak beside
  // a large set (observed on the hosted build: set 54992896, peak 118784). A quota limit of zero
  // means no limit, so usage above it is no contradiction. `record` keeps the first failed
  // condition of one position, so that an unseen release can be read offline.
  static string _counterProbe = "";
  static bool CountersAt(byte[] b, int used, int ws, bool record) {
    int off = 0, entries = 0, live = 0;
    string verdict = "";
    for (;;) {
      int next = (int)I32(b, off);
      if (I64(b, off + _pidOffset) != 0) {
        long peakVirtual = I64(b, off + ws - 32), virtualSize = I64(b, off + ws - 24), peak = I64(b, off + ws - 8), set = I64(b, off + ws);
        long file = I64(b, off + ws + 40), filePeak = I64(b, off + ws + 48);
        if (peakVirtual < virtualSize || virtualSize < peak) verdict = "sizes e" + entries + " pv " + peakVirtual + " v " + virtualSize + " p " + peak;
        else if (set < 0 || set > (1L << 36) || peak > (1L << 40) || (set & 4095) != 0 || (peak & 4095) != 0 || I32(b, off + ws - 16) > 0x7fffffffu) verdict = "set e" + entries + " ws " + set + " peak " + peak + " faults " + I32(b, off + ws - 16);
        else if (file < 0 || file > filePeak) verdict = "page-file e" + entries + " use " + file + " peak " + filePeak;
        else for (int k = 8; k <= 104; k += 8) if (I64(b, off + ws + k) < 0) { verdict = "negative +" + k + " e" + entries; break; }
        if (verdict.Length > 0) { if (record) _counterProbe = verdict; return false; }
        if (set >= 65536) live++;
        entries++;
      }
      if (next == 0) break;
      off += next;
    }
    if (entries == 0 || live * 2 < entries) { if (record) _counterProbe = "live " + live + " of " + entries; return false; }
    return true;
  }
  // Magnitude class of every 8-byte slot of the leading entries, for a release whose layout is not
  // the classic one, so that the layout can be read offline. No value leaves the machine.
  static string Slots(byte[] b, int used, int span) {
    var text = new StringBuilder(4096);
    int off = 0, shown = 0;
    text.Append('[');
    for (;;) {
      int next = (int)I32(b, off);
      var row = new StringBuilder(96);
      for (int slot = 0; slot < span; slot++) {
        int at = off + _nameOffset - 48 + slot * 8;
        long value = at + 8 <= used ? I64(b, at) : 0;
        row.Append(Class(value));
      }
      if (shown > 0) text.Append(',');
      text.Append(Q(row.ToString()));
      shown++;
      if (next == 0 || shown >= 40) break;
      off += next;
    }
    return text.Append(']').ToString();
  }
  static void Probe(byte[] b, int used) {
    long baseAddress = _pin.AddrOfPinnedObject().ToInt64();
    _threadOffset = -1;
    _pidOffset = -1;
    _wsOffset = 0;
    foreach (int stride in new int[] { 80, 96 }) {
      foreach (int pidOffset in new int[] { 80, 88 }) {
        for (int start = 184; start <= 768 && _threadOffset < 0; start += 8) {
          if (!ThreadsMatch(b, used, pidOffset, start, stride)) continue;
          _pidOffset = pidOffset;
          _threadOffset = start;
          _stride = stride;
        }
        if (_threadOffset >= 0) break;
      }
      if (_threadOffset >= 0) break;
    }
    if (_pidOffset < 0) {
      _pidOffset = 80;
      _nameOffset = 56;
      _handles = 0;
      _io = 0;
      _names = 0;
      _slots = Slots(b, used, 80);
      // Which condition of the classic position failed, so that an unseen release can be read offline.
      ThreadsMatch(b, used, 80, 256, 80);
      // Sizes of the leading entries only, to recognise the layout of an unseen release.
      var sizes = new StringBuilder(128);
      int at = 0;
      for (int i = 0; i < 24 && at < used; i++) {
        int next = (int)I32(b, at);
        if (i > 0) sizes.Append(',');
        sizes.Append('[').Append(next).Append(',').Append(I32(b, at + 4)).Append(']');
        if (next == 0) break;
        at += next;
      }
      _shape = sizes.ToString();
      return;
    }
    _nameOffset = -1;
    _names = 2;
    foreach (int nameOffset in new int[] { 56, 64 }) {
      if (!NamesMatch(b, used, nameOffset, baseAddress)) continue;
      _nameOffset = nameOffset;
      _names = 1;
      break;
    }
    if (_nameOffset < 0) _nameOffset = _pidOffset - 24;
    _handles = HandleState(b, used);
    int found = 0;
    for (int ws = _nameOffset + 40; ws <= _threadOffset - 104; ws += 8) {
      if (!CountersAt(b, used, ws, false)) continue;
      found++;
      _wsOffset = ws;
    }
    _io = found == 1 ? 1 : 0;
    _counterProbe = "";
    // Why the block was not located: how many positions passed, and when none did, the first
    // condition that failed at the classic position.
    if (_io != 1) {
      _wsOffset = 0;
      _counterProbe = found == 0 ? "none" : "many " + found;
      if (found == 0) {
        CountersAt(b, used, _nameOffset + 88, true);
        _counterProbe = "none " + _counterProbe;
      }
    }
    if (_threadOffset != _nameOffset + 200 || _io != 1 || _wsOffset != _nameOffset + 88) _slots = Slots(b, used, (_threadOffset - _nameOffset + 48) / 8);
  }
  static string OpenCounters() {
    uint status;
    status = PdhOpenQueryW(null, IntPtr.Zero, out _query);
    if (status != 0) { _query = IntPtr.Zero; return "PDH_OPEN_" + status.ToString("X8"); }
    _counter = new IntPtr[Counters.Length];
    for (int i = 0; i < Counters.Length; i++) {
      IntPtr counter;
      status = PdhAddEnglishCounterW(_query, Counters[i], IntPtr.Zero, out counter);
      _counter[i] = status == 0 ? counter : IntPtr.Zero;
    }
    return null;
  }
  static void Collect(double[] values) {
    if (_query == IntPtr.Zero) return;
    if (PdhCollectQueryData(_query) != 0) return;
    for (int i = 0; i < _counter.Length; i++) {
      if (_counter[i] == IntPtr.Zero) continue;
      IntPtr type;
      PdhValue value;
      if (PdhGetFormattedCounterValue(_counter[i], 0x00008200, out type, out value) != 0 || (value.Status != 0 && value.Status != 1)) continue;
      values[i] = value.Double;
    }
  }
  static string Memory(PerfInfo perf, bool measured) {
    if (!measured) return "[]";
    var b = new StringBuilder(48);
    long page = (long)perf.PageSize.ToUInt64();
    ulong limit = perf.CommitLimit.ToUInt64();
    b.Append('[').Append((page * (long)perf.PhysicalAvailable.ToUInt64()) >> 20).Append(',').Append((page * (long)perf.SystemCache.ToUInt64()) >> 20).Append(',');
    b.Append(limit == 0 ? "null" : N(100.0 * perf.CommitTotal.ToUInt64() / limit)).Append(',');
    b.Append(perf.ThreadCount).Append(',').Append(perf.ProcessCount).Append(',').Append(perf.HandleCount).Append(']');
    return b.ToString();
  }
  static void FlushRing() {
    lock (_gate) {
      foreach (string rows in _ring) _out.WriteLine(rows);
      _ring.Clear();
    }
  }
  static void SyncCoarse() {
    foreach (Proc proc in _tracked.Values) {
      proc.CoUser = proc.User; proc.CoKernel = proc.Kernel; proc.CoFaults = proc.Faults;
      proc.CoReadOps = proc.ReadOps; proc.CoWriteOps = proc.WriteOps; proc.CoReadBytes = proc.ReadBytes; proc.CoWriteBytes = proc.WriteBytes;
      proc.CoThreads = proc.ThreadCount; proc.CoWorkingSet = proc.WorkingSet; proc.CoNew = false;
    }
    _coExits.Clear();
    _coSelf = _self.TotalProcessorTime.Ticks;
  }
  static void ThreadRows(Proc proc, ulong tick, List<string> pending) {
    var histogram = new Dictionary<string, int>();
    var active = new List<string>();
    int mainTag = -1, mainState = 0, mainWait = 0;
    long mainCreated = long.MaxValue;
    int count = Math.Min(proc.ThreadCount, 2048);
    for (int i = 0; i < count; i++) {
      int t = proc.EntryOffset + _threadOffset + i * _stride;
      ulong thread = (ulong)I64(_buffer, t + 48);
      int state = (int)I32(_buffer, t + 68), wait = (int)I32(_buffer, t + 72);
      long created = I64(_buffer, t + 16), kernel = I64(_buffer, t), user = I64(_buffer, t + 8);
      int tag;
      if (!proc.ThreadTags.TryGetValue(thread, out tag)) { tag = proc.ThreadTags.Count; proc.ThreadTags[thread] = tag; }
      long[] prior;
      if (!proc.ThreadTimes.TryGetValue(thread, out prior)) { prior = new long[2]; proc.ThreadTimes[thread] = prior; }
      long userDelta = Math.Max(0, user - prior[1]), kernelDelta = Math.Max(0, kernel - prior[0]);
      prior[0] = kernel;
      prior[1] = user;
      string key = state + ":" + wait;
      int seen;
      histogram.TryGetValue(key, out seen);
      histogram[key] = seen + 1;
      if (created > 0 && created < mainCreated) { mainCreated = created; mainTag = tag; mainState = state; mainWait = wait; }
      if ((userDelta != 0 || kernelDelta != 0) && active.Count < 24)
        active.Add("[" + tag + "," + state + "," + wait + "," + Ms(userDelta) + "," + Ms(kernelDelta) + "]");
    }
    var b = new StringBuilder(256);
    b.Append("{\"k\":\"t\",\"t\":").Append(tick).Append(",\"p\":").Append(proc.Tag).Append(",\"m\":[").Append(mainTag).Append(',').Append(mainState).Append(',').Append(mainWait).Append("],\"a\":[");
    for (int i = 0; i < active.Count; i++) { if (i > 0) b.Append(','); b.Append(active[i]); }
    b.Append("],\"h\":{");
    bool first = true;
    foreach (KeyValuePair<string, int> entry in histogram) { if (!first) b.Append(','); first = false; b.Append(Q(entry.Key)).Append(':').Append(entry.Value); }
    pending.Add(b.Append("}}").ToString());
  }
  // Connections of the watched tree: state, remote port and a loopback flag only, never an address.
  static void TcpRow(ulong tick, List<string> pending) {
    var mine = new Dictionary<string, int>();
    var others = new Dictionary<int, int>();
    int unknown = 0;
    for (int family = 0; family < 2; family++) {
      int rowSize = family == 0 ? 24 : 56;
      int size = _tcp.Length;
      // Class 5 is the owner-process table; the owner-module class has longer rows.
      int familyId = family == 0 ? 2 : 23;
      uint status = GetExtendedTcpTable(_tcp, ref size, false, familyId, 5, 0);
      if (status == 122) {
        Array.Resize(ref _tcp, size + 1024);
        size = _tcp.Length;
        status = GetExtendedTcpTable(_tcp, ref size, false, familyId, 5, 0);
      }
      if (status != 0) { Error("tcp", new InvalidOperationException("TCP_" + status.ToString("X8")), tick); continue; }
      int count = (int)I32(_tcp, 0);
      for (int i = 0; i < count; i++) {
        int r = 4 + i * rowSize;
        if (r + rowSize > size) break;
        uint state, remote;
        bool loopback;
        if (family == 0) {
          state = I32(_tcp, r);
          remote = Port(I32(_tcp, r + 16));
          loopback = I32(_tcp, r + 12) == 0x0100007Fu;
        } else {
          remote = Port(I32(_tcp, r + 44));
          state = I32(_tcp, r + 48);
          loopback = _tcp[r + 24 + 15] == 1;
          for (int k = 0; k < 15; k++) if (_tcp[r + 24 + k] != 0) loopback = false;
        }
        Proc owner;
        uint process = family == 0 ? I32(_tcp, r + 20) : I32(_tcp, r + 52);
        if (state > 12) { unknown++; continue; }
        if (_tracked.TryGetValue(process, out owner) && owner.Watched) {
          string key = owner.Tag + "|" + state + "|" + remote + "|" + (loopback ? 1 : 0);
          int total;
          mine.TryGetValue(key, out total);
          mine[key] = total + 1;
        } else {
          int total;
          others.TryGetValue((int)state, out total);
          others[(int)state] = total + 1;
        }
      }
    }
    var b = new StringBuilder(256);
    b.Append("\"c\":[");
    bool first = true;
    foreach (KeyValuePair<string, int> entry in mine) {
      if (!first) b.Append(',');
      first = false;
      string[] parts = entry.Key.Split('|');
      b.Append('[').Append(parts[0]).Append(',').Append(parts[1]).Append(',').Append(parts[2]).Append(',').Append(parts[3]).Append(',').Append(entry.Value).Append(']');
    }
    b.Append("],\"o\":[");
    first = true;
    foreach (KeyValuePair<int, int> entry in others) { if (!first) b.Append(','); first = false; b.Append('[').Append(entry.Key).Append(',').Append(entry.Value).Append(']'); }
    b.Append("],\"u\":").Append(unknown);
    string body = b.ToString();
    if (body == _tcpState) return;
    _tcpState = body;
    pending.Add("{\"k\":\"net\",\"t\":" + tick + "," + body + "}");
  }
  static int ParentTag(Proc proc) {
    Proc parent;
    return _tracked.TryGetValue(proc.Parent, out parent) && parent != proc ? parent.Tag : -1;
  }
  static void CoarseRow(ulong tick, string at) {
    var b = new StringBuilder(4096);
    b.Append("{\"k\":\"c\",\"t\":").Append(tick).Append(",\"at\":").Append(at).Append(",\"v\":[").Append(N(_lastBusy)).Append(',').Append(N(_lastPrivileged));
    for (int i = 0; i < _lastValues.Length; i++) b.Append(',').Append(N(_lastValues[i]));
    b.Append("],\"m\":").Append(_lastMemory).Append(",\"p\":[");
    bool first = true;
    var born = new List<string>();
    foreach (Proc proc in _tracked.Values) {
      long userDelta = proc.User - proc.CoUser, kernelDelta = proc.Kernel - proc.CoKernel, faultDelta = proc.Faults - proc.CoFaults;
      long readDelta = proc.ReadBytes - proc.CoReadBytes, writeDelta = proc.WriteBytes - proc.CoWriteBytes;
      long readOps = proc.ReadOps - proc.CoReadOps, writeOps = proc.WriteOps - proc.CoWriteOps;
      bool changed = proc.CoNew || proc.ThreadCount != proc.CoThreads || (proc.WorkingSet >> 12) != (proc.CoWorkingSet >> 12)
        || userDelta != 0 || kernelDelta != 0 || faultDelta != 0 || readDelta != 0 || writeDelta != 0 || readOps != 0 || writeOps != 0;
      if (proc.CoNew) born.Add("[" + proc.Tag + "," + ParentTag(proc) + "," + Q(proc.Name) + "]");
      proc.CoUser = proc.User; proc.CoKernel = proc.Kernel; proc.CoFaults = proc.Faults;
      proc.CoReadOps = proc.ReadOps; proc.CoWriteOps = proc.WriteOps; proc.CoReadBytes = proc.ReadBytes; proc.CoWriteBytes = proc.WriteBytes;
      proc.CoThreads = proc.ThreadCount; proc.CoWorkingSet = proc.WorkingSet; proc.CoNew = false;
      if (!changed) continue;
      if (!first) b.Append(',');
      first = false;
      b.Append('[').Append(proc.Tag).Append(',').Append(Ms(userDelta)).Append(',').Append(Ms(kernelDelta)).Append(',').Append(proc.ThreadCount).Append(',').Append(proc.WorkingSet >> 10).Append(',');
      b.Append(faultDelta).Append(',').Append(readOps).Append(',').Append(writeOps).Append(',').Append(readDelta).Append(',').Append(writeDelta).Append(']');
    }
    b.Append("],\"n\":[").Append(string.Join(",", born.ToArray())).Append("],\"x\":[").Append(string.Join(",", _coExits.ToArray())).Append("],\"sc\":").Append(Ms(_self.TotalProcessorTime.Ticks - _coSelf)).Append('}');
    _coExits.Clear();
    _coSelf = _self.TotalProcessorTime.Ticks;
    lock (_gate) { _out.WriteLine(b.ToString()); _out.Flush(); }
  }
  static void Sample(ulong tick, string at, int gap, int index, int fineMs) {
    ulong begun = GetTickCount64();
    long selfStart = _self.TotalProcessorTime.Ticks;
    var pending = new List<string>();
    var b = new StringBuilder(4096);
    long idle, kernel, user;
    double busy = double.NaN, privileged = double.NaN;
    bool timed = GetSystemTimes(out idle, out kernel, out user);
    if (timed && _haveTimes && kernel > _lastKernel) {
      double total = (double)(kernel - _lastKernel);
      busy = 100.0 * (total - (double)(idle - _lastIdle)) / total;
      privileged = 100.0 * (total - (double)(user - _lastUser)) / total;
    }
    _lastIdle = idle; _lastKernel = kernel; _lastUser = user;
    _haveTimes = _haveTimes || timed;
    double[] values = new double[Counters.Length];
    for (int i = 0; i < values.Length; i++) values[i] = double.NaN;
    Collect(values);
    var perf = new PerfInfo();
    bool measured = GetPerformanceInfo(out perf, (uint)Marshal.SizeOf(typeof(PerfInfo)));
    string memory = Memory(perf, measured);
    int used = Query();
    int off = 0;
    bool trigger = false;
    _order.Clear();
    _born.Clear();
    foreach (Proc tracked in _tracked.Values) tracked.Seen = false;
    for (;;) {
      int next = (int)I32(_buffer, off);
      int end = next == 0 ? used : off + next;
      if (next != 0 && (next < 256 || end > used)) break;
      uint pid = (uint)I64(_buffer, off + _pidOffset), parent = (uint)I64(_buffer, off + _pidOffset + 8);
      int threads = _threadOffset >= 0 && pid != 0 ? (int)I32(_buffer, off + 4) : 0;
      if (_threadOffset >= 0 && threads * _stride > end - off - _threadOffset) threads = (end - off - _threadOffset) / _stride;
      Proc proc;
      bool fresh = !_tracked.TryGetValue(pid, out proc);
      if (fresh) {
        proc = new Proc();
        proc.Pid = pid;
        proc.Tag = _nextTag++;
        proc.Created = I64(_buffer, off + _nameOffset - 24);
        proc.Name = Name(_buffer, used, off + _nameOffset, _pin.AddrOfPinnedObject().ToInt64());
        proc.Watched = Array.IndexOf(_watched, proc.Name.ToLowerInvariant()) >= 0;
        proc.CoNew = true;
        _tracked[pid] = proc;
        _born.Add(proc);
        if (proc.Watched) trigger = true;
      }
      // The leading idle entry carries the system idle time where a process keeps its own times.
      long userTime = pid == 0 ? 0 : I64(_buffer, off + _nameOffset - 16), kernelTime = pid == 0 ? 0 : I64(_buffer, off + _nameOffset - 8);
      long hardFaults = _wsOffset > 0 ? (long)I32(_buffer, off + _nameOffset - 40) : 0;
      long workingSet = 0, faults = 0, readOps = 0, writeOps = 0, readBytes = 0, writeBytes = 0;
      if (_wsOffset > 0) {
        workingSet = I64(_buffer, off + _wsOffset);
        faults = (long)I32(_buffer, off + _wsOffset - 16);
        readOps = I64(_buffer, off + _wsOffset + 64);
        writeOps = I64(_buffer, off + _wsOffset + 72);
        readBytes = I64(_buffer, off + _wsOffset + 88);
        writeBytes = I64(_buffer, off + _wsOffset + 96);
      }
      long userDelta = Math.Max(0, userTime - proc.User), kernelDelta = Math.Max(0, kernelTime - proc.Kernel), setDelta = Math.Max(0, workingSet - proc.WorkingSet);
      long faultDelta = Math.Max(0, faults - proc.Faults), readDelta = Math.Max(0, readBytes - proc.ReadBytes), writeDelta = Math.Max(0, writeBytes - proc.WriteBytes);
      long hardDelta = Math.Max(0, hardFaults - proc.HardFaults);
      long readOpsDelta = Math.Max(0, readOps - proc.ReadOps), writeOpsDelta = Math.Max(0, writeOps - proc.WriteOps);
      proc.Parent = parent;
      proc.User = userTime; proc.Kernel = kernelTime; proc.WorkingSet = workingSet; proc.Faults = faults; proc.HardFaults = hardFaults;
      proc.ReadOps = readOps; proc.WriteOps = writeOps; proc.ReadBytes = readBytes; proc.WriteBytes = writeBytes;
      proc.ThreadCount = threads; proc.EntryOffset = off; proc.Seen = true;
      if (_handles == 1) { proc.Handles = I32(_buffer, off + _nameOffset + 40); proc.HasHandles = true; }
      _order.Add(proc);
      if (!fresh && (userDelta != 0 || kernelDelta != 0 || faultDelta != 0 || hardDelta != 0 || readDelta != 0 || writeDelta != 0 || setDelta != 0)) {
        b.Length = 0;
        b.Append("{\"k\":\"p\",\"t\":").Append(tick).Append(",\"p\":").Append(proc.Tag);
        if (userDelta != 0) b.Append(",\"u\":").Append(Ms(userDelta));
        if (kernelDelta != 0) b.Append(",\"ke\":").Append(Ms(kernelDelta));
        if (faultDelta != 0) b.Append(",\"f\":").Append(faultDelta);
        if (hardDelta != 0) b.Append(",\"hf\":").Append(hardDelta);
        b.Append(",\"th\":").Append(threads).Append(",\"ws\":").Append(workingSet >> 10);
        if (proc.HasHandles) b.Append(",\"h\":").Append(proc.Handles);
        if (readDelta != 0 || writeDelta != 0 || readOpsDelta != 0 || writeOpsDelta != 0)
          b.Append(",\"io\":[").Append(readOpsDelta).Append(',').Append(writeOpsDelta).Append(',').Append(readDelta).Append(',').Append(writeDelta).Append(']');
        pending.Add(b.Append('}').ToString());
      }
      if (next == 0) break;
      off += next;
    }
    List<Proc> gone = null;
    foreach (Proc tracked in _tracked.Values) if (!tracked.Seen) { if (gone == null) gone = new List<Proc>(); gone.Add(tracked); }
    long now = DateTime.UtcNow.ToFileTime();
    if (gone != null) foreach (Proc dead in gone) {
      _tracked.Remove(dead.Pid);
      _closing.Add(dead);
      pending.Add("{\"k\":\"x\",\"t\":" + tick + ",\"p\":" + dead.Tag + ",\"u\":" + Ms(dead.User) + ",\"ke\":" + Ms(dead.Kernel) + ",\"th\":" + dead.ThreadCount + ",\"life\":" + (dead.Created > 0 ? Ms(now - dead.Created) : 0) + "}");
      _coExits.Add("[" + dead.Tag + "," + Ms(Math.Max(0, dead.User - dead.CoUser)) + "," + Ms(Math.Max(0, dead.Kernel - dead.CoKernel)) + "]");
    }
    foreach (Proc proc in _born)
      pending.Add("{\"k\":\"n\",\"t\":" + tick + ",\"at\":" + at + ",\"p\":" + proc.Tag + ",\"pp\":" + ParentTag(proc) + ",\"ct\":" + Iso(DateTime.FromFileTimeUtc(proc.Created > 0 ? proc.Created : 0)) + ",\"name\":" + Q(proc.Name) + "}");
    bool fineNow = trigger || tick < _fineUntil;
    if (trigger) { if (!_fine) FlushRing(); _fine = true; _fineUntil = tick + (ulong)Math.Max(1000, fineMs); }
    else if (_fine && tick >= _fineUntil) { _fine = false; _ring.Clear(); }
    if (fineNow) {
      if (_threadOffset >= 0) foreach (Proc proc in _order) if (proc.Watched && proc.ThreadCount > 0) ThreadRows(proc, tick, pending);
      TcpRow(tick, pending);
    }
    b.Length = 0;
    b.Append("{\"k\":\"s\",\"t\":").Append(tick).Append(",\"at\":").Append(at).Append(",\"v\":[").Append(N(busy)).Append(',').Append(N(privileged));
    for (int i = 0; i < values.Length; i++) b.Append(',').Append(N(values[i]));
    b.Append("],\"m\":").Append(memory).Append(",\"sl\":").Append(GetTickCount64() - begun).Append(",\"sc\":").Append(Ms(_self.TotalProcessorTime.Ticks - selfStart)).Append(",\"g\":").Append(gap).Append('}');
    string system = b.ToString();
    _lastBusy = busy; _lastPrivileged = privileged; _lastValues = values; _lastMemory = memory;
    if (fineNow) {
      _out.WriteLine(system);
      foreach (string row in pending) _out.WriteLine(row);
      _out.Flush();
      SyncCoarse();
    } else {
      _ring.Enqueue(pending.Count == 0 ? system : system + "\n" + string.Join("\n", pending.ToArray()));
      while (_ring.Count > _ringMax) _ring.Dequeue();
    }
    _samples++;
    if (!fineNow && index % 5 == 4) CoarseRow(tick, at);
  }
  static void ModuleLoop() {
    IntPtr modules = Marshal.AllocHGlobal(4096 * IntPtr.Size);
    var name = new StringBuilder(260);
    var targets = new List<Proc>();
    try {
      while (!_stop) {
        lock (_gate) {
          for (int i = _closing.Count - 1; i >= 0; i--) { if (_closing[i].Handle != IntPtr.Zero) CloseHandle(_closing[i].Handle); _closing.RemoveAt(i); }
          targets.Clear();
          foreach (Proc proc in _tracked.Values) if (proc.Watched && proc.Seen) targets.Add(proc);
        }
        foreach (Proc proc in targets) {
          if (_stop) break;
          try {
            if (proc.Handle == IntPtr.Zero) {
              proc.Handle = OpenProcess(0x0410, false, proc.Pid);
              if (proc.Handle == IntPtr.Zero) continue;
            }
            int needed;
            if (!EnumProcessModulesEx(proc.Handle, modules, 4096 * IntPtr.Size, out needed, 0x03)) continue;
            int count = Math.Min(needed / IntPtr.Size, 4096);
            List<string> fresh = null;
            for (int i = 0; i < count; i++) {
              name.Length = 0;
              if (GetModuleBaseNameW(proc.Handle, Marshal.ReadIntPtr(modules, i * IntPtr.Size), name, name.Capacity) == 0) continue;
              string text = name.ToString();
              if (proc.Modules.Contains(text)) continue;
              proc.Modules.Add(text);
              if (fresh == null) fresh = new List<string>();
              fresh.Add(text);
            }
            if (fresh == null || !_fine) continue;
            var b = new StringBuilder(512);
            b.Append("{\"k\":\"mod\",\"t\":").Append(GetTickCount64()).Append(",\"p\":").Append(proc.Tag).Append(",\"m\":[");
            for (int i = 0; i < fresh.Count; i++) { if (i > 0) b.Append(','); b.Append(Q(fresh[i])); }
            Emit(b.Append("]}").ToString());
          } catch (Exception ex) { Error("modules", ex, GetTickCount64()); }
        }
        Thread.Sleep(50);
      }
    } finally { Marshal.FreeHGlobal(modules); }
  }
  // Creation and last-write offsets of the isolated browser profiles (the app window's and the
  // warm-launch controls'), by base and inner name only.
  static void Census(string profile, DateTime startedUtc, ulong tick) {
    if (string.IsNullOrEmpty(profile)) return;
    try {
      string own = Path.GetFullPath(profile);
      string parent = Path.GetDirectoryName(own);
      if (parent == null || !Directory.Exists(parent)) return;
      var roots = new List<string>();
      var labels = new List<string>();
      foreach (string candidate in Directory.GetDirectories(parent)) {
        string label = Path.GetFileName(candidate);
        if (candidate != own && !label.StartsWith("warm-launch-", StringComparison.Ordinal)) continue;
        roots.Add(candidate);
        labels.Add(Q(label));
      }
      var files = new List<string>();
      var dirs = new List<string>();
      for (int r = 0; r < roots.Count; r++) {
        var pending = new Stack<string>();
        pending.Push(roots[r]);
        int budget = 8000;
        while (pending.Count > 0 && budget > 0) {
          string directory = pending.Pop();
          try {
            foreach (string child in Directory.GetDirectories(directory)) {
              if (budget-- <= 0) break;
              try { dirs.Add("[" + r + "," + Q(Relative(roots[r], child)) + "," + Offset(File.GetCreationTimeUtc(child), startedUtc) + "]"); } catch { }
              if (child.Length - roots[r].Length < 80) pending.Push(child);
            }
            foreach (string child in Directory.GetFiles(directory)) {
              if (budget-- <= 0) break;
              try {
                var info = new FileInfo(child);
                files.Add("[" + r + "," + Q(Path.GetFileName(child)) + "," + Q(Relative(roots[r], Path.GetDirectoryName(child))) + "," + info.Length + "," + Offset(info.CreationTimeUtc, startedUtc) + "," + Offset(info.LastWriteTimeUtc, startedUtc) + "]");
              } catch { }
            }
          } catch { }
        }
      }
      Emit("{\"k\":\"files\",\"t\":" + tick + ",\"at\":" + Iso(DateTime.UtcNow) + ",\"base\":" + Iso(startedUtc) + ",\"labels\":[" + string.Join(",", labels.ToArray()) + "],\"f\":[" + string.Join(",", files.ToArray()) + "],\"d\":[" + string.Join(",", dirs.ToArray()) + "]}");
    } catch (Exception ex) { Error("census", ex, tick); }
  }
  static string Relative(string root, string child) { return child.Length > root.Length ? child.Substring(root.Length).TrimStart('\\') : ""; }
  static long Offset(DateTime time, DateTime startedUtc) { return (long)(time - startedUtc).TotalMilliseconds; }

  // Returns null when the pulse ran to its stop; otherwise a short path-free failure code.
  public static string Run(string outputFile, string stopFile, string readyFile, string profile, string[] watched, int intervalMs, int ringMs, int fineMs, int maxMs) {
    ulong started = GetTickCount64();
    DateTime startedUtc = DateTime.UtcNow;
    try {
      if (IntPtr.Size != 8) return "unsupported-bitness";
      _self = Process.GetCurrentProcess();
      IntPtr keep = _self.Handle;
      _self.PriorityClass = ProcessPriorityClass.BelowNormal;
      Thread.CurrentThread.Priority = ThreadPriority.BelowNormal;
      _watched = new string[watched == null ? 0 : watched.Length];
      for (int i = 0; i < _watched.Length; i++) _watched[i] = (watched[i] ?? "").ToLowerInvariant();
      intervalMs = Math.Max(20, Math.Min(1000, intervalMs));
      _ringMax = Math.Max(20, ringMs / intervalMs);
      _lastValues = new double[Counters.Length];
      _out = new StreamWriter(outputFile, false, new UTF8Encoding(false), 1 << 16);
      string counters = OpenCounters();
      _pin = GCHandle.Alloc(_buffer, GCHandleType.Pinned);
      Probe(_buffer, Query());
      var failed = new List<string>();
      for (int i = 0; i < _counter.Length; i++) if (_counter[i] == IntPtr.Zero) failed.Add(i.ToString(CultureInfo.InvariantCulture));
      Emit("{\"k\":\"start\",\"t\":" + started + ",\"at\":" + Iso(startedUtc) + ",\"interval\":" + intervalMs + ",\"fine\":" + fineMs + ",\"ring\":" + ringMs
        + ",\"cpu\":" + Environment.ProcessorCount + ",\"pidOffset\":" + _pidOffset + ",\"nameOffset\":" + _nameOffset + ",\"threadOffset\":" + _threadOffset + ",\"stride\":" + _stride
        + ",\"handles\":" + _handles + ",\"io\":" + _io + ",\"names\":" + _names + ",\"wsOffset\":" + _wsOffset + ",\"counters\":[" + string.Join(",", failed.ToArray()) + "],\"pdh\":" + (counters == null ? "null" : Q(counters)) + ",\"shape\":[" + _shape + "],\"slots\":" + _slots + ",\"probe\":" + Q(_probe) + ",\"counterProbe\":" + Q(_counterProbe) + "}");
      lock (_gate) { _out.Flush(); }
      if (readyFile != null && readyFile.Length > 0) File.WriteAllText(readyFile, "ready");
      Thread modules = new Thread(ModuleLoop);
      modules.IsBackground = true;
      modules.Priority = ThreadPriority.Lowest;
      modules.Start();
      ulong previous = GetTickCount64();
      for (int index = 0; ; index++) {
        ulong now = GetTickCount64();
        if ((stopFile != null && File.Exists(stopFile)) || now - started > (ulong)Math.Max(1000, maxMs)) break;
        ulong tick = GetTickCount64();
        try { lock (_gate) { Sample(tick, Iso(DateTime.UtcNow), (int)(tick - previous), index, fineMs); } }
        catch (Exception ex) { Error("sample", ex, tick); }
        previous = tick;
        int wait = intervalMs - (int)(GetTickCount64() - now);
        Thread.Sleep(wait > 0 ? wait : 1);
      }
      _stop = true;
      modules.Join(1000);
      FlushRing();
      if (_lastValues != null && _samples > 0) CoarseRow(GetTickCount64(), Iso(DateTime.UtcNow));
      Census(profile, startedUtc, GetTickCount64());
      Emit("{\"k\":\"end\",\"t\":" + GetTickCount64() + ",\"at\":" + Iso(DateTime.UtcNow) + ",\"samples\":" + _samples + "}");
      lock (_gate) { _out.Flush(); _out.Close(); }
      return null;
    } catch (Exception ex) {
      try {
        if (_out == null) return ex.GetType().Name + ":0x" + Marshal.GetHRForException(ex).ToString("X8");
        Emit("{\"k\":\"error\",\"stage\":\"run\",\"t\":" + GetTickCount64() + ",\"type\":" + Q(ex.GetType().Name) + ",\"hresult\":\"0x" + Marshal.GetHRForException(ex).ToString("X8") + "\"}");
        lock (_gate) { _out.Flush(); _out.Close(); }
      } catch { }
      return ex.GetType().Name + ":0x" + Marshal.GetHRForException(ex).ToString("X8");
    }
  }
}
'@
try { Add-Type -TypeDefinition $source -ErrorAction Stop }
catch { Write-PulseFailure 'compile' $_; exit 0 }
try {
  $failure = [QuickChat917Pulse]::Run($OutputFile, $StopFile, $ReadyFile, $Profile, [string[]]$Watched, $IntervalMs, $RingMs, $FineMs, $MaxMs)
  if ($failure) { Write-PulseFailure 'run' ([string]$failure) }
}
catch { Write-PulseFailure 'run' $_ }
try {
  $computer = Get-CimInstance -ClassName Win32_ComputerSystem -Property TotalPhysicalMemory, Manufacturer, Model, HypervisorPresent -ErrorAction Stop
  $processors = @(Get-CimInstance -ClassName Win32_Processor -Property NumberOfLogicalProcessors, MaxClockSpeed, Name -ErrorAction Stop)
  Write-PulseLine (([ordered]@{
    k = 'machine'; at = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ'); os = [Environment]::OSVersion.VersionString
    cpus = [Environment]::ProcessorCount; memoryMb = [int]($computer.TotalPhysicalMemory / 1MB)
    logical = [int]($processors | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum
    maxClock = [int]($processors | Measure-Object -Property MaxClockSpeed -Maximum).Maximum
    manufacturer = [string]$computer.Manufacturer; model = [string]$computer.Model; hypervisor = [bool]$computer.HypervisorPresent
    processor = [string]($processors | Select-Object -First 1 -ExpandProperty Name)
  } | ConvertTo-Json -Compress))
}
catch { Write-PulseFailure 'machine' $_ }
try {
  $disks = @(Get-PhysicalDisk -ErrorAction Stop | ForEach-Object { @([string]$_.MediaType, [string]$_.BusType, [int]($_.Size / 1GB), [int]$_.LogicalSectorSize) })
  Write-PulseLine (([ordered]@{ k = 'disks'; at = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ'); d = $disks } | ConvertTo-Json -Compress -Depth 4))
}
catch { Write-PulseFailure 'disks' $_ }
try {
  $status = Get-MpComputerStatus -ErrorAction Stop
  $fields = 'AMServiceEnabled', 'AntispywareEnabled', 'AntivirusEnabled', 'BehaviorMonitorEnabled', 'IoavProtectionEnabled', 'NISEnabled',
    'OnAccessProtectionEnabled', 'RealTimeProtectionEnabled', 'IsTamperProtected', 'DefenderSignaturesOutOfDate', 'AntivirusSignatureLastUpdated',
    'AntivirusSignatureVersion', 'AMEngineVersion', 'AMProductVersion', 'AMRunningMode', 'QuickScanStartTime', 'QuickScanEndTime',
    'FullScanStartTime', 'FullScanEndTime', 'RebootRequired'
  $projection = [ordered]@{ k = 'defender' }
  foreach ($name in $fields) {
    $property = $status.PSObject.Properties[$name]
    if ($null -eq $property) { continue }
    $value = $property.Value
    if ($value -is [datetime]) { $value = $value.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ') }
    if ($null -eq $value -or $value -is [bool] -or $value -is [int] -or $value -is [long] -or $value -is [string]) { $projection[$name] = $value }
  }
  Write-PulseLine (($projection | ConvertTo-Json -Compress))
}
catch { Write-PulseFailure 'defender' $_ }
try {
  $preference = Get-MpPreference -ErrorAction Stop
  $fields = 'DisableRealtimeMonitoring', 'DisableBehaviorMonitoring', 'DisableIOAVProtection', 'DisableScriptScanning', 'DisableArchiveScanning',
    'MAPSReporting', 'CloudBlockLevel', 'CloudExtendedTimeout', 'RealTimeScanDirection', 'PUAProtection', 'EnableControlledFolderAccess', 'SignatureUpdateInterval'
  $projection = [ordered]@{ k = 'defender-preference' }
  foreach ($name in $fields) {
    $property = $preference.PSObject.Properties[$name]
    if ($null -eq $property) { continue }
    $value = $property.Value
    if ($value -is [array]) { $value = $value.Count }
    if ($null -eq $value -or $value -is [bool] -or $value -is [int] -or $value -is [long]) { $projection[$name] = $value }
  }
  Write-PulseLine (($projection | ConvertTo-Json -Compress))
}
catch { Write-PulseFailure 'defender-preference' $_ }
try {
  $events = @(Get-WinEvent -FilterHashtable @{ LogName = 'Microsoft-Windows-Windows Defender/Operational'; StartTime = $script:startedUtc.AddMinutes(-20) } -ErrorAction Stop)
  $rows = [Collections.Generic.List[object]]::new()
  foreach ($event in ($events | Select-Object -First 600)) {
    if ($null -eq $event.TimeCreated) { continue }
    $rows.Add(@($event.Id, $event.Level, $event.TimeCreated.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')))
  }
  Write-PulseLine (([ordered]@{ k = 'defender-events'; at = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ'); total = $events.Count; e = $rows.ToArray() } | ConvertTo-Json -Compress -Depth 5))
}
catch {
  if ([string]$_.Exception.Message -notmatch 'No events were found') { Write-PulseFailure 'defender-events' $_ }
  else { Write-PulseLine '{"k":"defender-events","total":0,"e":[]}' }
}
exit 0
