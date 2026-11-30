import { execFile } from "node:child_process"
import * as fs from "node:fs"
import * as path from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

type TrashExec = (file: string, args: string[], options: { timeout: number }) => Promise<unknown>

export type ProjectDirectoryTrashDeps = {
  /** Fault-injection seams for tests; production uses the host platform and Shell. */
  platform?: NodeJS.Platform
  execFile?: TrashExec
}

function fail(): never {
  throw new Error("MIGRATION_TRASH_FAILED")
}

function appleString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
}

const WINDOWS_SHELL_RECYCLE_SOURCE = String.raw`
using System;
using System.IO;
using System.Runtime.InteropServices;

namespace CMspark {
  [ComImport]
  [Guid("947AAB5F-0A5C-4C13-B4D6-4BF7836FC9F8")]
  internal class FileOperation { }

  [ComImport]
  [Guid("3AD05575-8857-4850-9277-11B85BDB8E09")]
  [CoClass(typeof(FileOperation))]
  [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IFileOperation {
    [PreserveSig] int Advise(IntPtr sink, out uint cookie);
    [PreserveSig] int Unadvise(uint cookie);
    [PreserveSig] int SetOperationFlags(uint flags);
    [PreserveSig] int SetProgressMessage([MarshalAs(UnmanagedType.LPWStr)] string message);
    [PreserveSig] int SetProgressDialog(IntPtr dialog);
    [PreserveSig] int SetProperties(IntPtr properties);
    [PreserveSig] int SetOwnerWindow(IntPtr owner);
    [PreserveSig] int ApplyPropertiesToItem(IntPtr item);
    [PreserveSig] int ApplyPropertiesToItems(IntPtr items);
    [PreserveSig] int RenameItem(IntPtr item, [MarshalAs(UnmanagedType.LPWStr)] string name, IntPtr sink);
    [PreserveSig] int RenameItems(IntPtr items, [MarshalAs(UnmanagedType.LPWStr)] string name);
    [PreserveSig] int MoveItem(IntPtr item, IntPtr destination, [MarshalAs(UnmanagedType.LPWStr)] string name, IntPtr sink);
    [PreserveSig] int MoveItems(IntPtr items, IntPtr destination);
    [PreserveSig] int CopyItem(IntPtr item, IntPtr destination, [MarshalAs(UnmanagedType.LPWStr)] string name, IntPtr sink);
    [PreserveSig] int CopyItems(IntPtr items, IntPtr destination);
    [PreserveSig] int DeleteItem(IntPtr item, IntPtr sink);
    [PreserveSig] int DeleteItems(IntPtr items);
    [PreserveSig] int NewItem(IntPtr destination, uint attributes, [MarshalAs(UnmanagedType.LPWStr)] string name,
      [MarshalAs(UnmanagedType.LPWStr)] string templateName, IntPtr sink);
    [PreserveSig] int PerformOperations();
    [PreserveSig] int GetAnyOperationsAborted([MarshalAs(UnmanagedType.Bool)] out bool aborted);
  }

  public static class ShellRecycle {
    private const uint FOF_SILENT = 0x00000004;
    private const uint FOF_NOCONFIRMATION = 0x00000010;
    private const uint FOF_ALLOWUNDO = 0x00000040;
    private const uint FOF_NOERRORUI = 0x00000400;
    private const uint FOFX_RECYCLEONDELETE = 0x00080000;
    private const uint FOFX_EARLYFAILURE = 0x00100000;
    private const uint DRIVE_REMOTE = 4;

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SHCreateItemFromParsingName(string path, IntPtr context, ref Guid interfaceId, out IntPtr item);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern uint GetDriveTypeW(string root);

    private static void Check(int result) {
      if (result < 0) Marshal.ThrowExceptionForHR(result);
    }

    private static bool IsExtendedLocalPath(string path) {
      return path.StartsWith(@"\\?\", StringComparison.Ordinal) && path.Length > 6 &&
        char.IsLetter(path[4]) && path[5] == ':';
    }

    private static void RefuseRemotePath(string path) {
      // Mapped and UNC network roots have no reliable Recycle Bin receipt. Do
      // not invoke a delete operation there, even with FOFX_RECYCLEONDELETE.
      if (path.StartsWith(@"\\", StringComparison.Ordinal) && !IsExtendedLocalPath(path)) {
        throw new InvalidOperationException("Network directory cannot be recycled safely");
      }
      string root = Path.GetPathRoot(path);
      if (string.IsNullOrEmpty(root) || GetDriveTypeW(root) == DRIVE_REMOTE) {
        throw new InvalidOperationException("Network directory cannot be recycled safely");
      }
    }

    public static void RecycleDirectory(string path) {
      RefuseRemotePath(path);
      IFileOperation operation = null;
      IntPtr item = IntPtr.Zero;
      try {
        operation = (IFileOperation)new FileOperation();
        uint flags = FOF_SILENT | FOF_NOCONFIRMATION | FOF_ALLOWUNDO | FOF_NOERRORUI |
          FOFX_RECYCLEONDELETE | FOFX_EARLYFAILURE;
        Check(operation.SetOperationFlags(flags));
        Guid shellItemId = new Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE");
        Check(SHCreateItemFromParsingName(path, IntPtr.Zero, ref shellItemId, out item));
        Check(operation.DeleteItem(item, IntPtr.Zero));
        int performed = operation.PerformOperations();
        bool aborted;
        int abortedResult = operation.GetAnyOperationsAborted(out aborted);
        Check(performed);
        Check(abortedResult);
        if (aborted) throw new InvalidOperationException("Recycle operation was aborted");
      } finally {
        if (item != IntPtr.Zero) Marshal.Release(item);
        if (operation != null) Marshal.FinalReleaseComObject(operation);
      }
    }
  }
}
`

function windowsRecycleCommand(directory: string): string {
  const quoted = `'${directory.replace(/'/g, "''")}'`
  return `$ErrorActionPreference = 'Stop'\n` +
    `try {\n` +
    `  Add-Type -TypeDefinition @'\n${WINDOWS_SHELL_RECYCLE_SOURCE}\n'@\n` +
    `  [CMspark.ShellRecycle]::RecycleDirectory(${quoted})\n` +
    `} catch {\n` +
    `  [Console]::Error.WriteLine('MIGRATION_TRASH_FAILED')\n` +
    `  exit 1\n` +
    `}\n`
}

const hostExec: TrashExec = async (file, args, options) => {
  await execFileAsync(file, args, options)
}

/**
 * Move one real directory to the OS trash. There is no permanent-delete fallback
 * and no recursive deletion of the source. Tests inject a mock instead of Shell.
 */
export async function moveDirectoryToTrash(
  directory: string,
  deps: ProjectDirectoryTrashDeps = {},
): Promise<void> {
  if (typeof directory !== "string" || !directory.trim() || directory.includes("\0")) fail()
  const absolute = path.resolve(directory)
  let listed: fs.Stats
  try { listed = fs.lstatSync(absolute) } catch { fail() }
  if (listed.isSymbolicLink() || !listed.isDirectory()) fail()
  let real = ""
  try { real = fs.realpathSync(absolute) } catch { fail() }
  if (path.normalize(real) !== path.normalize(absolute)) fail()
  const platform = deps.platform || process.platform
  const execute = deps.execFile || hostExec
  try {
    if (platform === "darwin") {
      await execute("osascript", ["-e", `tell application "Finder" to delete (POSIX file ${appleString(real)})`], { timeout: 60_000 })
    } else if (platform === "win32") {
      const command = windowsRecycleCommand(real)
      const encoded = Buffer.from(command, "utf16le").toString("base64")
      await execute("powershell.exe", ["-NoProfile", "-NonInteractive", "-Sta", "-EncodedCommand", encoded], { timeout: 60_000 })
    } else {
      await execute("gio", ["trash", "--", real], { timeout: 60_000 })
    }
  } catch (error) {
    if (error instanceof Error && error.message === "MIGRATION_TRASH_FAILED") throw error
    fail()
  }
  try {
    fs.lstatSync(real)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return
    fail()
  }
  fail()
}
