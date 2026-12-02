/**
 * Keeps the computer from going to sleep while the agents run, and lets it sleep again once they stop. The display
 * may still turn off. On Windows a hidden PowerShell holds the "system required" flag until this process exits;
 * on macOS `caffeinate` does the same. Elsewhere it does nothing.
 */
export function keepAwake(platform: string = process.platform, pid: number = process.pid): (() => void) | null {
  const argv = awakeArgv(platform, pid);
  if (!argv) return null;
  try {
    const p = Bun.spawn(argv, { stdout: "ignore", stderr: "ignore" });
    return () => p.kill();
  } catch {
    return null;
  }
}

export function awakeArgv(platform: string, pid: number): string[] | null {
  if (platform === "darwin") return ["caffeinate", "-is", "-w", String(pid)];
  if (platform === "win32") {
    const script = [
      `$s = Add-Type -Name Power -Namespace Agents -PassThru -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);'`,
      "$s::SetThreadExecutionState([uint32]2147483649) > $null", // ES_CONTINUOUS | ES_SYSTEM_REQUIRED
      `Wait-Process -Id ${Math.trunc(pid)} -ErrorAction SilentlyContinue`,
    ].join("; ");
    return ["powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script];
  }
  return null;
}
