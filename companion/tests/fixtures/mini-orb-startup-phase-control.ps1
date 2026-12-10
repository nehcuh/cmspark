param(
    [Parameter(Mandatory)][ValidateSet('ontime','pending','beforeWpf','afterAssemblies','inCompile','afterCompile','atRunEntry','beforeAppRun','atRender')][string]$Case,
    [Parameter(Mandatory)][string]$Driver,
    [Parameter(Mandatory)][string]$HostScript,
    [Parameter(Mandatory)][string]$WorkDir
)
# Isolated diagnostic control for the first-receipt timeout of the Windows
# PowerShell 5.1 WPF Mini host (#1061, #1076). It lives on a temporary
# diagnostic branch only, changes no product file and is never merged.
#
# 1. The original 7 s verdict is the checked-out driver's own Expect and
#    Get-StartupSnapshot, taken unchanged from the driver's AST and dot-sourced,
#    so the single pending ReadLineAsync task stays reachable afterwards.
# 2. Nothing is sampled before that verdict.
# 3. After a failed verdict the same pending read is watched for a bounded time.
#    A gated host is released only then. A late receipt is diagnostic and never
#    changes the verdict.
# 4. Only the owned test child is observed, through closed-set fields:
#      host      running | exited:<code> | u
#      pf, pc    PresentationFramework(.ni).dll / PresentationCore(.ni).dll listed
#      gfx       wpfgfx_v0400.dll listed
#      out       the compile output assembly is listed as a module, with the
#                shape of its path (cache | pair | flat)
#      csc       a csc.exe direct child of the host exists
#      cpu       host processor time in ms
#    u = that sample failed. Host stderr is reduced to a class and a size class.
# 5. The two non-Windows launch differences exist only so that this control's
#    logic can be rehearsed under PowerShell 7 on another OS. On Windows the
#    child is started with the driver's exact arguments.
$ErrorActionPreference='Stop'
$boundMs=20000

# ---- The checked-out driver's own verdict functions, unchanged. ----
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($Driver,[ref]$tokens,[ref]$errors)
if($errors){throw 'driver parse failed'}
foreach($fn in $ast.FindAll({param($item) $item -is [Management.Automation.Language.FunctionDefinitionAst] -and $item.Name -in 'Expect','Check','Get-StartupSnapshot'},$false)){
    . ([ScriptBlock]::Create($fn.Extent.Text))
}
if(-not (Get-Command Expect -CommandType Function -ErrorAction SilentlyContinue)){throw 'driver Expect was not found'}

# ---- Own-child helpers. When this does not compile, csc stays u. ----
$helper=$false
try {
    Add-Type -ErrorAction Stop -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class DiagProc {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct Entry {
        public uint Size;
        public uint Usage;
        public uint ProcessId;
        public IntPtr Heap;
        public uint Module;
        public uint Threads;
        public uint ParentProcessId;
        public int Priority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string ExeFile;
    }
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)] static extern bool Process32FirstW(IntPtr snapshot, ref Entry entry);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)] static extern bool Process32NextW(IntPtr snapshot, ref Entry entry);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
    [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr handle);
    [DllImport("ntdll.dll")] static extern int NtResumeProcess(IntPtr handle);

    // Direct child named <name> of the owned test child; 0 when there is none.
    public static uint FindChild(uint parent, string name) {
        IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
        if (snapshot == new IntPtr(-1)) throw new Exception("snapshot");
        try {
            Entry entry = new Entry();
            entry.Size = (uint)Marshal.SizeOf(typeof(Entry));
            if (!Process32FirstW(snapshot, ref entry)) return 0;
            do {
                if (entry.ParentProcessId == parent && string.Equals(entry.ExeFile, name, StringComparison.OrdinalIgnoreCase)) return entry.ProcessId;
            } while (Process32NextW(snapshot, ref entry));
        } finally { CloseHandle(snapshot); }
        return 0;
    }

    public static int Suspend(uint processId) {
        IntPtr handle = OpenProcess(0x0800, false, processId);
        if (handle == IntPtr.Zero) return -1;
        try { return NtSuspendProcess(handle); } finally { CloseHandle(handle); }
    }

    public static int Resume(uint processId) {
        IntPtr handle = OpenProcess(0x0800, false, processId);
        if (handle == IntPtr.Zero) return -1;
        try { return NtResumeProcess(handle); } finally { CloseHandle(handle); }
    }

    // Status: 0 watching, 1 held, 2 not seen before the timeout,
    // -1 seen but not suspended, -2 the sample failed.
    public static int Status;
    public static uint Held;
    public static void Watch(uint parent, string name, int timeoutMs) {
        System.Threading.Thread thread = new System.Threading.Thread(delegate() { WatchLoop(parent, name, timeoutMs); });
        thread.IsBackground = true;
        thread.Start();
    }
    static void WatchLoop(uint parent, string name, int timeoutMs) {
        Stopwatch clock = Stopwatch.StartNew();
        while (clock.ElapsedMilliseconds < timeoutMs) {
            try {
                uint found = FindChild(parent, name);
                if (found != 0) {
                    if (Suspend(found) == 0) { Held = found; Status = 1; } else { Status = -1; }
                    return;
                }
            } catch { Status = -2; return; }
            System.Threading.Thread.Sleep(1);
        }
        Status = 2;
    }
}
'@
    $helper=$true
} catch { $helper=$false }

function Get-ChildView {
    $state='u'; $pf='u'; $pc='u'; $gfx='u'; $out='u'; $shape='-'; $csc='u'; $cscCpu='na'; $cpu='na'; $found=[uint32]0
    try {
        $child.Refresh()
        if($child.HasExited){$state="exited:$($child.ExitCode)"}else{$state='running'}
    } catch {}
    if($state -ceq 'running'){
        $pf='n'; $pc='n'; $gfx='n'; $out='n'
        try {
            foreach($m in $child.Modules){
                $name=$m.ModuleName
                if($name -match '^PresentationFramework(\.ni)?\.dll$'){$pf='y'}
                elseif($name -match '^PresentationCore(\.ni)?\.dll$'){$pc='y'}
                elseif($name -ieq 'wpfgfx_v0400.dll'){$gfx='y'}
                elseif($m.FileName -match '\\Temp\\Cache\\[^\\]+\\[^\\]+\.dll$'){$out='y';$shape='cache'}
                elseif($m.FileName -match '\\Temp\\[^\\]+\\[^\\]+\.dll$'){$out='y';$shape='pair'}
                elseif($m.FileName -match '\\Temp\\[^\\]+\.dll$'){$out='y';$shape='flat'}
            }
        } catch { $pf='u'; $pc='u'; $gfx='u'; $out='u'; $shape='-' }
        try { $cpu=[int][Math]::Round($child.TotalProcessorTime.TotalMilliseconds) } catch { $cpu='u' }
    }
    if($helper){
        try {
            $found=[DiagProc]::FindChild([uint32]$child.Id,'csc.exe')
            if($found){$csc='y'}else{$csc='n'}
        } catch { $csc='u'; $found=[uint32]0 }
    }
    if($found -and $found -eq [DiagProc]::Held){
        try { $cscCpu=[int][Math]::Round([Diagnostics.Process]::GetProcessById([int]$found).TotalProcessorTime.TotalMilliseconds) } catch { $cscCpu='u' }
    }
    [pscustomobject][ordered]@{host=$state;pf=$pf;pc=$pc;gfx=$gfx;out=$out;shape=$shape;csc=$csc;cscCpu=$cscCpu;cpu=$cpu}
}
function Format-View($v){
    $shapeOut=$v.out
    if($v.out -ceq 'y'){$shapeOut='y:'+$v.shape}
    "host=$($v.host) pf=$($v.pf) pc=$($v.pc) gfx=$($v.gfx) out=$shapeOut csc=$($v.csc) csc_cpu=$($v.cscCpu) cpu=$($v.cpu)"
}
function Format-Series($v){
    "host=$($v.host),pf=$($v.pf),pc=$($v.pc),gfx=$($v.gfx),out=$($v.out),csc=$($v.csc)"
}
function Get-StderrClass([string]$text){
    if([string]::IsNullOrEmpty($text)){return 'none'}
    if($text -match 'error CS\d+'){'compile';return}
    if($text -match 'ParserError|MissingEndCurlyBrace|Unexpected token'){'parse';return}
    if($text -match 'FullyQualifiedErrorId\s*:\s*(\w+)'){'ps-error:'+$Matches[1];return}
    if($text -match 'Exception'){'exception';return}
    'other'
}
function Stamp($clock){
    $clock.Elapsed.TotalMilliseconds.ToString('F1',[Globalization.CultureInfo]::InvariantCulture)
}
function Add-Gate([string]$text,[string]$anchor,[string]$before,[string]$after){
    $i=$text.IndexOf($anchor,[StringComparison]::Ordinal)
    if($i -lt 0 -or $i -ne $text.LastIndexOf($anchor,[StringComparison]::Ordinal)){throw "gate anchor is not unique: $anchor"}
    $text.Substring(0,$i)+$before+$anchor+$after+$text.Substring($i+$anchor.Length)
}

# ---- The gated copy of the real host text; the product file is not touched. ----
$hostText=[IO.File]::ReadAllText($HostScript)
$nl=if($hostText.Contains("`r`n")){"`r`n"}else{"`n"}
$gatePs='$null=[Console]::ReadLine()'
$gateCs='if (Console.ReadLine() == null) throw new Exception();'
$assemblies='Add-Type -AssemblyName PresentationFramework,PresentationCore,WindowsBase,System.Xaml,UIAutomationProvider,UIAutomationTypes'
$gated=$Case -in 'beforeWpf','afterAssemblies','afterCompile','atRunEntry','beforeAppRun','atRender'
switch($Case){
    'ontime'         { $phase='real host, unmodified'; $source=$hostText }
    'pending'        { $phase='fixture that never emits: blocked on stdin before anything else'; $source=$gatePs }
    'beforeWpf'      { $phase='engine started, script parsed, no host statement executed'; $source=$gatePs+$nl+$hostText }
    'afterAssemblies'{ $phase='WPF assemblies loaded (host line 2 returned), compile not started'; $source=Add-Gate $hostText $assemblies '' ($nl+$gatePs) }
    'inCompile'      { $phase='real host waiting on its csc.exe compile child, which is suspended on first sight'; $source=$hostText }
    'afterCompile'   { $phase='compile finished, output assembly loaded, Run() not entered'; $source=Add-Gate $hostText '[CMspark.Mini.OrbWindow]::Run()' ($gatePs+$nl) '' }
    'atRunEntry'     { $phase='inside Run() before anything else in it'; $source=Add-Gate $hostText 'public static void Run() {' '' (' '+$gateCs) }
    'beforeAppRun'   { $phase='Application and OrbWindow constructed, message loop not started'; $source=Add-Gate $hostText 'app.Run(window);' ($gateCs+$nl+'        ') '' }
    'atRender'       { $phase='ContentRendered raised, ready not emitted'; $source=Add-Gate $hostText 'Emit("ready");' ($gateCs+' ') '' }
}
$gatedHost=Join-Path $WorkDir ($Case+'-host.ps1')
[IO.File]::WriteAllText($gatedHost,$source,[Text.UTF8Encoding]::new($true))
$env:CMSPARK_MINI_POSITION_FILE=Join-Path $WorkDir ($Case+'-position')

$mutexName='Local\CMsparkMiniOrbNativeFixture'
$sta='-STA '
if($env:OS -cne 'Windows_NT'){$mutexName='CMsparkMiniOrbNativeFixture';$sta=''}
$lease=[Threading.Mutex]::new($false,$mutexName)
try{$acquired=$lease.WaitOne(0)}catch [Threading.AbandonedMutexException]{$acquired=$true}
if(-not $acquired){throw 'Another Mini orb fixture is using the desktop.'}

$start=[Diagnostics.ProcessStartInfo]::new()
$start.FileName=(Get-Process -Id $PID).Path
$start.Arguments='-NoProfile -NonInteractive '+$sta+'-ExecutionPolicy Bypass -File "'+$gatedHost+'"'
$start.CreateNoWindow=$true
$start.UseShellExecute=$false
$start.RedirectStandardInput=$start.RedirectStandardOutput=$start.RedirectStandardError=$true

$child=$null
$cscPid=[uint32]0
$resumed=$false
$sw=[Diagnostics.Stopwatch]::new()
try{
    # t0 is the launch of the owned test child; every time below is relative to it.
    $sw.Start()
    $child=[Diagnostics.Process]::Start($start)
    $tLaunch=Stamp $sw
    if($Case -ceq 'inCompile' -and $helper){[DiagProc]::Watch([uint32]$child.Id,'csc.exe',7000)}
    $child.StandardInput.AutoFlush=$true
    $stage='startup'
    $tRead0=Stamp $sw
    $err='OK'
    try { . Expect 'ready' } catch { $err=$_.Exception.Message }
    $tVerdict=Stamp $sw

    $verdict=if($err -ceq 'OK'){'ok'}elseif($err -clike 'no receipt at *'){'no-receipt'}elseif($err -clike 'unexpected receipt at *'){'unexpected'}else{'other'}
    $readId='u'; $readStatus='u'
    try { $readId=$read.Id; $readStatus=[string]$read.Status } catch {}
    $view=Get-ChildView
    $tSample=Stamp $sw

    $hold='na'
    if($Case -ceq 'inCompile'){
        $hold='not-seen'
        if(-not $helper){$hold='unavailable'}
        elseif([DiagProc]::Status -eq 1){$hold='held';$cscPid=[uint32][DiagProc]::Held}
        elseif([DiagProc]::Status -eq -1){$hold='seen-not-held'}
        elseif([DiagProc]::Status -eq -2){$hold='sample-failed'}
    }

    # The verdict and the deadline sample are printed before anything else can fail.
    "PHASE990 result case=$Case phase=`"$phase`" planned_release=$(if($hold -ceq 'held'){'resume-csc'}elseif($gated){'stdin'}else{'none'}) verdict=$verdict orig=`"$err`" hold=$hold"
    "PHASE990 time t_launch=$tLaunch t_read0=$tRead0 t_verdict=$tVerdict t_sample=$tSample read_id=$readId read_status_at_verdict=$readStatus"
    "PHASE990 view $(Format-View $view)"

    # ---- Bounded observation of the same pending read, after the verdict. ----
    $release='none'
    $tRelease='-'
    $late='not-watched'
    $tLate='-'
    $tWatchEnd='-'
    $readIdLate='-'
    $series=''
    $polls=0
    $pollMs='-'
    if($verdict -ne 'ok'){
        if($hold -ceq 'held'){
            $release='resume-csc'
            if([DiagProc]::Resume($cscPid) -eq 0){$resumed=$true}else{$release='resume-csc-failed'}
        }
        elseif($gated){
            $release='stdin'
            $child.StandardInput.WriteLine('release')
        }
        $tRelease=Stamp $sw
        if(-not $read){$late='no-read'}
        else{
            $loop=[Diagnostics.Stopwatch]::StartNew()
            $last=''
            $parts=@()
            while($loop.ElapsedMilliseconds -lt $boundMs -and -not $read.IsCompleted){
                try { $v=Format-Series (Get-ChildView) } catch { $v='u' }
                if($v -ne $last){$parts+=('+'+$loop.ElapsedMilliseconds+':'+$v);$last=$v}
                $polls++
                Start-Sleep -Milliseconds 5
            }
            $pollMs=[int][Math]::Round($loop.Elapsed.TotalMilliseconds/[Math]::Max(1,$polls))
            $tWatchEnd=Stamp $sw
            try { $readIdLate=$read.Id } catch {}
            try {
                if(-not $read.IsCompleted){$late='none'}
                elseif([string]$read.Status -cne 'RanToCompletion'){$late='fault'}
                elseif($null -eq $read.Result){$late='eof'}
                elseif($read.Result -ceq 'ready'){$late='ready'}
                else{$late='other'}
            } catch { $late='u' }
            if($late -in 'ready','other','eof'){$tLate=$tWatchEnd}
            $series=$parts -join ';'
        }
    }
    $viewEnd=Get-ChildView
    $tEnd=Stamp $sw

    $exitCode='running'
    if(-not $child.HasExited){$child.Kill();$null=$child.WaitForExit(5000)}
    if($child.HasExited){$exitCode=[string]$child.ExitCode}
    $stderrClass='u'
    $stderrContent='u'
    try {
        $text=$child.StandardError.ReadToEnd()
        $stderrClass=Get-StderrClass $text
        if([string]::IsNullOrEmpty($text)){$stderrContent='empty'}else{$stderrContent='nonempty'}
    } catch {}

    "PHASE990 watch release=$release t_release=$tRelease kind=$late read_id=$readIdLate t_late=$tLate t_watch_end=$tWatchEnd t_end=$tEnd polls=$polls poll_ms=$pollMs"
    "PHASE990 series $series"
    "PHASE990 final $(Format-View $viewEnd) exit=$exitCode stderr_class=$stderrClass stderr_content=$stderrContent"
}
finally{
    if($cscPid -and -not $resumed){
        try {
            if([DiagProc]::FindChild([uint32]$child.Id,'csc.exe') -eq $cscPid){$null=[DiagProc]::Resume($cscPid)}
        } catch {}
    }
    if($child){
        try { if(-not $child.HasExited){$child.Kill();$null=$child.WaitForExit(5000)} } catch {}
        $child.Dispose()
    }
    try { $lease.ReleaseMutex() } catch {}
    $lease.Dispose()
}
