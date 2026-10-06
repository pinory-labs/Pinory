import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { resourcesDir } from "../paths.ts";
import { windowsJobHashes } from "./windows-job-artifacts.ts";

// Use only .NET Framework-compatible C#: Windows PowerShell 5.1 is supported.
const nativeSource = String.raw`
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class PinoryJobLauncher {
  static string Decode(string value) { return Encoding.UTF8.GetString(Convert.FromBase64String(value)); }
  public static int Main(string[] args) {
    try { return Run(Decode(args[0]), Decode(args[1]), Decode(args[2]), UInt32.Parse(args[3]), UInt64.Parse(args[4]), UInt32.Parse(args[5]), args[6]); }
    catch (Exception error) { Console.Error.WriteLine(error.ToString()); return 1; }
  }
  [StructLayout(LayoutKind.Sequential)] struct IoCounters { public ulong a,b,c,d,e,f; }
  [StructLayout(LayoutKind.Sequential)] struct BasicLimit { public long a,b; public uint Flags; public UIntPtr min,max; public uint Processes; public UIntPtr affinity; public uint priority,scheduling; }
  [StructLayout(LayoutKind.Sequential)] struct ExtendedLimit { public BasicLimit Basic; public IoCounters Io; public UIntPtr ProcessMemory,JobMemory,PeakProcess,PeakJob; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct StartupInfo { public uint cb; public string reserved,desktop,title; public uint x,y,xSize,ySize,xCount,yCount,fill,flags; public ushort show,cbReserved; public IntPtr reserved2,input,output,error; }
  [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { public IntPtr process,thread; public uint pid,tid; }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int type, ref ExtendedLimit info, uint size);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool CreateProcess(string application, StringBuilder command, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref StartupInfo startup, out ProcessInfo process);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateProcess(IntPtr process, uint code);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool all, uint timeout);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  static void Check(bool ok, string operation) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error(), operation); }
  public static int Run(string executable, string command, string cwd, uint processes, ulong memory, uint parentPid, string ready) {
    IntPtr job = IntPtr.Zero, parent = IntPtr.Zero;
    ProcessInfo target = new ProcessInfo();
    bool assigned = false;
    try {
      job = CreateJobObject(IntPtr.Zero, null); Check(job != IntPtr.Zero, "CreateJobObject");
      ExtendedLimit limit = new ExtendedLimit(); limit.Basic.Flags = 0x2000; // KILL_ON_JOB_CLOSE, no breakaway
      if (processes > 0) { limit.Basic.Flags |= 0x8; limit.Basic.Processes = processes; }
      if (memory > 0) { limit.Basic.Flags |= 0x200; limit.JobMemory = new UIntPtr(memory); }
      Check(SetInformationJobObject(job, 9, ref limit, (uint)Marshal.SizeOf(limit)), "SetInformationJobObject");
      parent = OpenProcess(0x00100000, false, parentPid); Check(parent != IntPtr.Zero, "OpenProcess(parent)");
      StartupInfo startup = new StartupInfo(); startup.cb = (uint)Marshal.SizeOf(startup); startup.flags = 0x100;
      startup.input = GetStdHandle(-10); startup.output = GetStdHandle(-11); startup.error = GetStdHandle(-12);
      foreach (IntPtr handle in new IntPtr[] { startup.input, startup.output, startup.error }) Check(SetHandleInformation(handle, 1, 1), "SetHandleInformation");
      // Passing null makes CreateProcess resolve the executable from the
      // command line/PATH, matching Node's spawn behavior for common commands.
      Check(CreateProcess(null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, true, 0x08000004, IntPtr.Zero, String.IsNullOrEmpty(cwd) ? null : cwd, ref startup, out target), "CreateProcess(suspended)");
      Check(AssignProcessToJobObject(job, target.process), "AssignProcessToJobObject"); assigned = true;
      // Report the target PID separately from the supervisor PID. Callers
      // use the target identity for runtime ownership and diagnostics while
      // retaining the supervisor handle for Job Object cleanup.
      Console.Out.WriteLine(ready + ":" + target.pid); Console.Out.Flush();
      Check(ResumeThread(target.thread) != 0xffffffff, "ResumeThread");
      uint waited = WaitForMultipleObjects(2, new IntPtr[] { target.process, parent }, false, 0xffffffff);
      Check(waited != 0xffffffff, "WaitForMultipleObjects");
      if (waited == 1) return 137; // Parent died: finally closes the Job and kills its entire tree.
      uint code; Check(GetExitCodeProcess(target.process, out code), "GetExitCodeProcess"); return unchecked((int)code);
    } finally {
      // A failed assignment must never resume or leave the suspended child behind.
      if (!assigned && target.process != IntPtr.Zero) TerminateProcess(target.process, 1);
      if (job != IntPtr.Zero) CloseHandle(job);
      if (target.thread != IntPtr.Zero) CloseHandle(target.thread);
      if (target.process != IntPtr.Zero) CloseHandle(target.process);
      if (parent != IntPtr.Zero) CloseHandle(parent);
    }
  }
}`;

function quoteArgument(value: string): string {
  // CreateProcess passes a single command line. Match CommandLineToArgv/CRT escaping.
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1')}"`;
}

let launcherPromise: Promise<string> | undefined;
function bundledLauncher(): string | undefined {
  if (!windowsJobHashes[process.arch]) return undefined;
  const file = join(resourcesDir, "security", `win32-${process.arch}`, "supervisor.exe");
  return existsSync(file) ? file : undefined;
}
export function hasBundledWindowsJob(): boolean { return Boolean(bundledLauncher()); }

function getLauncher(): Promise<string> {
  return launcherPromise ??= (async () => {
    const bundled = bundledLauncher();
    if (bundled) {
      const hash = createHash("sha256").update(readFileSync(bundled)).digest("hex");
      if (hash !== windowsJobHashes[process.arch]) throw new Error("Bundled Job supervisor SHA-256 mismatch");
      return bundled;
    }
    // Compatibility for source checkouts or architectures without a release artifact.
    // A failed native handshake/Job assignment never falls back to ordinary spawn.
    return compileLauncher();
  })().catch(error => { launcherPromise = undefined; throw error; });
}

async function compileLauncher(): Promise<string> {
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  if (!existsSync(powershell)) throw new Error("Windows PowerShell is unavailable");
  const directory = mkdtempSync(join(tmpdir(), "pinory-job-native-"));
  const executable = join(directory, "supervisor.exe");
  const script = `$ErrorActionPreference='Stop'\ntry { Add-Type -OutputType ConsoleApplication -OutputAssembly '${executable.replaceAll("'", "''")}' -TypeDefinition @'\n${nativeSource}\n'@\n} catch { [Console]::Error.WriteLine($_.ToString()); exit 1 }`;
  try {
    await new Promise<void>((resolveCompile, rejectCompile) => {
      const compiler = spawn(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
      let stderr = "";
      compiler.stderr.on("data", chunk => { stderr = (stderr + String(chunk)).slice(-65536); });
      const timer = setTimeout(() => { compiler.kill(); rejectCompile(new Error(`Job supervisor compilation timed out: ${stderr}`)); }, 20_000);
      compiler.once("error", error => { clearTimeout(timer); rejectCompile(error); });
      compiler.once("close", code => { clearTimeout(timer); code === 0 ? resolveCompile() : rejectCompile(new Error(`Job supervisor compilation failed (${code}): ${stderr}`)); });
    });
    process.once("exit", () => { try { rmSync(directory, { recursive: true, force: true }); } catch { /* supervisor may still be releasing its executable */ } });
    return executable;
  } catch (error) { rmSync(directory, { recursive: true, force: true }); throw error; }
}

/** Prepare the launcher before a caller starts its protocol timeout. */
export async function prepareWindowsJob(): Promise<void> {
  if (process.platform !== "win32") return;
  await getLauncher();
}

export type WindowsJobProcess = {
  child: ChildProcessWithoutNullStreams;
  targetPid: number;
};

export async function startWindowsJob(options: {
  executable: string; arguments: string[]; cwd?: string; env: NodeJS.ProcessEnv;
  maxProcesses?: number; maxMemoryBytes?: number; readyToken: string;
  signal?: AbortSignal;
}): Promise<WindowsJobProcess> {
  const launcher = await getLauncher();
  options.signal?.throwIfAborted();
  if (options.maxProcesses !== undefined && options.maxProcesses > 0xffffffff) throw new Error("Windows process limit exceeds DWORD range");
  const encode = (value: string) => Buffer.from(value).toString("base64");
  const args = [encode(options.executable), encode([options.executable, ...options.arguments].map(quoteArgument).join(" ")),
    encode(options.cwd ?? ""), String(limit(options.maxProcesses)), String(limit(options.maxMemoryBytes)), String(process.pid), options.readyToken];
  if (args.join(" ").length > 32000) throw new Error("Windows supervisor command exceeds CreateProcess limit");
  const child = spawn(launcher, args, { cwd: options.cwd, env: options.env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const supervisorStdout = child.stdout;
  const supervisorStderr = child.stderr;
  const targetStdout = new PassThrough();
  const targetStderr = new PassThrough();
  // The supervisor resumes the target immediately after writing its ready
  // frame. Buffer both output streams from the first byte so startup output
  // cannot be lost while the caller attaches its listeners after start().
  (child as ChildProcessWithoutNullStreams).stdout = targetStdout;
  (child as ChildProcessWithoutNullStreams).stderr = targetStderr;
  supervisorStdout.on("end", () => targetStdout.end());
  supervisorStderr.on("end", () => targetStderr.end());
  const abort = () => child.kill();
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    const result = await new Promise<WindowsJobProcess>((resolveReady, rejectReady) => {
      let output = Buffer.alloc(0);
      let stderr = "";
      let handshakeComplete = false;
      let settled = false;
      const marker = Buffer.from(`${options.readyToken}:`);
      const finish = (error?: Error, result?: WindowsJobProcess) => {
        settled = true;
        clearTimeout(timer);
        if (error) {
          supervisorStdout.off("data", onOutput); supervisorStderr.off("data", onErrorOutput);
          child.off("error", onError); child.off("close", onClose);
          // No caller has received these streams yet; reject the startup Promise.
          targetStdout.destroy(); targetStderr.destroy();
          rejectReady(error);
        } else if (result) resolveReady(result);
        else rejectReady(new Error("Job supervisor handshake did not include a target PID"));
      };
      const timer = setTimeout(() => finish(new Error(`Job supervisor startup timed out: ${stderr.trim() || output.toString().trim() || "no output"}`)), 15_000);
      const onOutput = (chunk: Buffer) => {
        if (handshakeComplete) {
          targetStdout.write(chunk);
          return;
        }
        output = Buffer.concat([output, chunk]);
        const at = output.indexOf(marker);
        if (at !== -1) {
          const lineEnd = output.indexOf(10, at + marker.length);
          if (lineEnd === -1) return;
          const targetPid = Number.parseInt(output.subarray(at + marker.length, lineEnd).toString("ascii").trim(), 10);
          if (!Number.isSafeInteger(targetPid) || targetPid <= 0) {
            finish(new Error("Invalid Job supervisor target PID"));
            return;
          }
          handshakeComplete = true;
          const remainder = output.subarray(lineEnd + 1);
          if (remainder.length) targetStdout.write(remainder);
          finish(undefined, { child, targetPid });
        } else if (output.length > 64 * 1024) finish(new Error("Invalid Job supervisor handshake"));
      };
      const onErrorOutput = (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-65536);
        targetStderr.write(chunk);
      };
      const onError = (error: Error) => {
        if (settled) {
          targetStdout.destroy(error);
          targetStderr.destroy(error);
          return;
        }
        finish(error);
      };
      const onClose = (code: number | null) => {
        if (settled) return;
        finish(new Error(`Job supervisor exited ${code}: ${stderr.trim() || output.toString().trim()}`));
      };
      supervisorStdout.on("data", onOutput); supervisorStderr.on("data", onErrorOutput);
      child.once("error", onError); child.once("close", onClose);
    });
    options.signal?.throwIfAborted();
    return result;
  } catch (error) {
    child.kill();
    throw error;
  } finally { options.signal?.removeEventListener("abort", abort); }
}

function limit(value: number | undefined): number {
  if (value === undefined) return 0;
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error("Runner limits must be positive safe integers");
  return value;
}
