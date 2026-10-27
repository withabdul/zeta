import { existsSync } from "node:fs";

// Shell runner for the Bash tool of the Zeta engine: a clean environment, a time limit and an output limit.

/** Variables the shell gets from Zeta. Others (API keys, tokens) stay out. */
const ENV_KEEP = new Set(
  [
    "PATH", "PATHEXT", "HOME", "USER", "USERNAME", "LOGNAME", "SHELL", "LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE", "TERM", "TZ",
    "TMPDIR", "TEMP", "TMP", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
    "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "COMMONPROGRAMFILES", "PSMODULEPATH",
    "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME",
  ].map((k) => k.toUpperCase()),
);

export function cleanEnv(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && ENV_KEEP.has(k.toUpperCase())) out[k] = v;
  return out;
}

export interface Shell {
  /** Name for the tool description, for example "PowerShell". */
  name: string;
  /** The program and its arguments, before the command. */
  argv: string[];
}

/** PowerShell on Windows; bash, else sh, on other systems. */
export function defaultShell(platform = process.platform): Shell {
  if (platform === "win32") return { name: "PowerShell", argv: ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command"] };
  return existsSync("/bin/bash") ? { name: "bash", argv: ["/bin/bash", "-c"] } : { name: "sh", argv: ["/bin/sh", "-c"] };
}

export interface ShellResult {
  /** stdout and stderr, cut at the output limit. */
  output: string;
  code: number | null;
  timedOut: boolean;
  truncated: boolean;
}

export interface ShellOptions {
  cwd: string;
  timeoutMs: number;
  /** Characters of output to keep. Default 200 000. */
  maxChars?: number;
  shell?: Shell;
}

const MAX_CHARS = 200_000;

async function collect(stream: ReadableStream<Uint8Array>, take: (s: string) => void) {
  const decoder = new TextDecoder();
  for await (const chunk of stream) take(decoder.decode(chunk, { stream: true }));
  take(decoder.decode());
}

/** Runs one command line in the shell. Never throws for a command that fails: the result has its exit code. */
export async function runShell(command: string, o: ShellOptions): Promise<ShellResult> {
  const shell = o.shell ?? defaultShell();
  const max = o.maxChars ?? MAX_CHARS;
  let output = "";
  let truncated = false;
  const take = (s: string) => {
    const room = max - output.length;
    if (s.length > room) truncated = true;
    if (room > 0) output += s.slice(0, room);
  };
  const proc = Bun.spawn([...shell.argv, command], { cwd: o.cwd, env: cleanEnv(), stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  let timedOut = false;
  let killed!: () => void;
  const afterKill = new Promise<void>((r) => (killed = r));
  const timer = setTimeout(() => {
    timedOut = true;
    proc.kill();
    killed();
  }, o.timeoutMs);
  try {
    // A child of the shell can keep the pipes open after the kill: stop reading 1 s later.
    await Promise.race([Promise.all([collect(proc.stdout, take), collect(proc.stderr, take), proc.exited]), afterKill.then(() => Bun.sleep(1000))]);
  } finally {
    clearTimeout(timer);
  }
  return { output, code: proc.exitCode, timedOut, truncated };
}
