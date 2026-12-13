param([Parameter(Mandatory)][string]$Helper, [Parameter(Mandatory)][int]$ParentPid)
$ErrorActionPreference = 'Stop'

# Keep the staged script, real process objects and all its managed guards. Replace
# only the Win32 declarations so the controls never send a desktop message.
$source = [IO.File]::ReadAllText($Helper)
$declaration = '(?m)^    \[DllImport\([^\r\n]+\)\] static extern [^;]+;'
$imports = [regex]::Matches($source, $declaration)
if ($imports.Count -ne 11) { throw 'Unexpected handoff imports.' }
$start = $imports[0].Index
$length = $imports[10].Index + $imports[10].Length - $start
if (($source.Substring($start, $length) -replace $declaration, '').Trim()) { throw 'Non-native handoff code in shim range.' }
$shim = @'
    public static int TrayPid, AppPid, Attempts, Inputs;
    public static string Scenario;
    static readonly IntPtr source = (IntPtr)41, target = (IntPtr)73;
    static ulong GetTickCount64() {
        if (Scenario == "exact") return 11000;
        if (Scenario == "late") return 11001;
        return 1453;
    }
    static bool GetLastInputInfo(ref LastInput input) {
        Inputs++;
        input.tick = Scenario == "new-input" || (Scenario == "recheck-input" && Inputs == 2) ? 1001u : 1000u;
        return true;
    }
    static IntPtr GetForegroundWindow() { return Scenario == "no-source" ? IntPtr.Zero : source; }
    static uint GetWindowThreadProcessId(IntPtr h, out uint pid) { pid = (uint)(h == source ? TrayPid : AppPid); return 1; }
    static int GetClassName(IntPtr h, StringBuilder text, int size) { return text.Append(h == source ? "SystrayClass" : "Chrome_WidgetWin_1").Length; }
    static int GetWindowText(IntPtr h, StringBuilder text, int size) { return text.Append("127.0.0.1_/").Length; }
    static bool IsWindowVisible(IntPtr h) { return h == target; }
    static IntPtr GetAncestor(IntPtr h, uint mode) { return h; }
    static bool EnumWindows(EnumProc callback, IntPtr unused) { return callback(target, unused); }
    static IntPtr GetLastActivePopup(IntPtr h) { return h; }
    static IntPtr SendMessageTimeout(IntPtr h, uint msg, UIntPtr cmd, IntPtr t, uint flags, uint ms, out UIntPtr result) {
        if (h != source || t != target || msg != 0x0112 || cmd.ToUInt64() != 0xf150 || flags != 0x22 || ms != 250)
            throw new InvalidOperationException("unexpected message arguments");
        Attempts++;
        result = UIntPtr.Zero;
        return Scenario == "send-zero" ? IntPtr.Zero : (IntPtr)1;
    }
'@
$invoke = [scriptblock]::Create($source.Remove($start, $length).Insert($start, $shim))
function Add-Type([string]$TypeDefinition) {
  if (-not ('QuickChatForeground' -as [type])) { Microsoft.PowerShell.Utility\Add-Type -TypeDefinition $TypeDefinition }
  [QuickChatForeground]::TrayPid = $ParentPid
  [QuickChatForeground]::AppPid = $PID
  [QuickChatForeground]::Scenario = $case
  [QuickChatForeground]::Attempts = 0
  [QuickChatForeground]::Inputs = 0
}
$self = [Diagnostics.Process]::GetCurrentProcess()
try {
  $exe = $self.MainModule.FileName
  $spawned = [DateTimeOffset]::new($self.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()
  $rows = foreach ($case in 'wrong-exe','no-source','new-input','late','recheck-input','send-zero','valid','exact','fresh-spawn','reused-pid','reused-pid-hour','disabled','no-opt-in') {
    $env:CMSPARK_QUICK_CHAT_WINDOWS_917 = if ($case -eq 'no-opt-in') { '0' } else { '1' }
    $env:CMSPARK_917_HANDOFF_RECEIPT = if ($case -eq 'disabled') { '0' } else { '1' }
    $expectedExe = if ($case -eq 'wrong-exe') { 'other-controlled-executable' } else { $exe }
    # A browser whose creation time lands a few milliseconds after the recorded spawn is the
    # process just started, not a reused identifier; one created a minute later is not. Every
    # receipt carries that distance in milliseconds, saturated far below an hour.
    $recorded = $spawned - $(if ($case -eq 'fresh-spawn') { 8 } elseif ($case -eq 'reused-pid') { 60000 } elseif ($case -eq 'reused-pid-hour') { 3600000 } else { 0 })
    $buffer = [IO.StringWriter]::new()
    $original = [Console]::Out
    try {
      [Console]::SetOut($buffer)
      & $invoke $ParentPid $PID $expectedExe 1000 $recorded '127.0.0.1_/'
    } finally { [Console]::SetOut($original); $buffer.Dispose() }
    [pscustomobject]@{ scenario = $case; output = $buffer.ToString(); attempts = [QuickChatForeground]::Attempts }
  }
  ConvertTo-Json -InputObject @($rows) -Compress
} finally { $self.Dispose() }
