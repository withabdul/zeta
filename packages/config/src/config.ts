import { checkTimeZone, MAX_STEPS } from "@zeta/core";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// Owner settings that the CLI and the daemon keep between runs (~/.zeta/config.json).

export interface CliConfig {
  /** Provider id, for example "anthropic". */
  provider?: string;
  /** Undefined = the provider's default model. */
  model?: string;
  /** Effort per model, keyed "provider/model". A missing key = the model default. */
  efforts?: Record<string, string>;
  /** Messages typed while the agent works go in after its next tool call. Undefined = on. */
  steer?: boolean;
  /**
   * Models of the other roles. provider and model above are the default role. A missing role uses the default model.
   * The "vision" role of older versions is ignored: the default model reads images.
   */
  roles?: { smol?: RoleModel };
  /** The memory writer runs after each turn with the smol model. Undefined = off. */
  memoryAuto?: boolean;
  /** Telegram channel of the daemon (06, D10). The bot token is in the keys file as "telegram". */
  telegram?: TelegramConfig;
  /**
   * The owner's IANA time zone, for example "America/New_York". The owner can be in another zone
   * than the machine. Used for the agent's date, cron, quiet hours and follow-up times. Undefined = the system zone.
   */
  timezone?: string;
  /** Scheduler and interrupt policy of the daemon (06). Times are on the clock of `timezone`. */
  scheduler?: SchedulerConfig;
  /** History limits of Zeta engine sessions (03). */
  session?: SessionConfig;
  /** Context window in tokens per "provider/model". Replaces the models.dev value. */
  contextWindows?: Record<string, number>;
  /** Limits of one turn, for both engines. */
  limits?: TurnLimitsConfig;
}

export interface TurnLimitsConfig {
  /** Model calls per turn, in all modes. Undefined = 100. */
  maxSteps?: number;
}

/** The step limit of a turn. A value that is not a whole number of 1 or more uses the default. */
export function turnMaxSteps(config: CliConfig): number {
  const n = config.limits?.maxSteps;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 ? n : MAX_STEPS;
}

export interface SessionConfig {
  /** Compact the history when a request used this percent of the context window. Undefined = 70. */
  compactPercent?: number;
  /** Hours without a message before the history is compacted. 0 = never. Undefined = 6. */
  idleHours?: number;
}

export const COMPACT_PERCENT = 70;
export const IDLE_HOURS = 6;

/** The session limits with defaults. A value out of range uses the default. */
export function sessionLimits(config: CliConfig): { compactPercent: number; idleHours: number } {
  const p = config.session?.compactPercent;
  const h = config.session?.idleHours;
  return {
    compactPercent: typeof p === "number" && p >= 10 && p <= 95 ? p : COMPACT_PERCENT,
    idleHours: typeof h === "number" && h >= 0 ? h : IDLE_HOURS,
  };
}

export interface SchedulerConfig {
  /** "HH:MM". Inside the quiet hours, only urgent notices go now. Undefined = 22:00 to 07:00. */
  quietHours?: { start: string; end: string };
  /** Messages to the owner per hour. Undefined = 4. */
  maxPerHour?: number;
  /** The longest time a notice waits in the digest. Undefined = 60. */
  digestMinutes?: number;
  /** Minutes between heartbeats. 0 = no heartbeat. Undefined = 30. */
  heartbeatMinutes?: number;
}

export interface TelegramConfig {
  /** Telegram user ID of the owner. Only the owner can approve actions. */
  owner: number;
  /** User IDs of allowed senders (D2). They chat without file, shell or memory tools. */
  allow?: number[];
  /**
   * Chat IDs of groups where Zeta answers the owner and allowed senders, only when a message
   * mentions the bot or replies to it. Other members can read the replies. Undefined = private chats only.
   */
  groups?: number[];
  /** Work folder of Telegram sessions. Undefined = the home folder. */
  cwd?: string;
}

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export const isEffort = (v: string): v is Effort => (EFFORTS as readonly string[]).includes(v);

/** Key for the saved effort of one model, "provider/model". */
export const effortKey = (provider: string, model: string | undefined) => `${provider}/${model ?? "default"}`;

export interface RoleModel {
  provider: string;
  /** "default" = the provider's default model. */
  model: string;
}

export const CONFIG_PATH = join(homedir(), ".zeta", "config.json");
/** Memory store (04), one for all projects. */
export const MEMORY_PATH = join(homedir(), ".zeta", "memory.db");
/** Gateway sessions of the daemon (06). */
export const GATEWAY_PATH = join(homedir(), ".zeta", "gateway.db");
/** Scheduled jobs and notices of the daemon (06). */
export const SCHEDULER_PATH = join(homedir(), ".zeta", "scheduler.db");
/** Process ID of `zeta daemon --supervise` while it runs. */
export const SUPERVISOR_PID_PATH = join(homedir(), ".zeta", "daemon.pid");
/** Output of the daemon under `zeta daemon --supervise`. */
export const DAEMON_LOG_PATH = join(homedir(), ".zeta", "logs", "daemon.log");
/** Photos and videos from Telegram, and video frames: one folder per day (YYYY-MM-DD). */
export const MEDIA_DIR = join(homedir(), ".zeta", "media");
/** Media folders older than this are removed when the daemon starts. */
export const MEDIA_KEEP_DAYS = 7;

/** The folder of today in MEDIA_DIR (UTC date, as the Telegram adapter uses). */
export const mediaDayDir = (dir = MEDIA_DIR, now = new Date()) => join(dir, now.toISOString().slice(0, 10));

/** Removes the day folders of MEDIA_DIR that are older than keepDays. Returns the removed names. */
export function cleanMedia(dir = MEDIA_DIR, keepDays = MEDIA_KEEP_DAYS, now = new Date()): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const oldest = new Date(now.getTime() - keepDays * 86_400_000).toISOString().slice(0, 10);
  const old = names.filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n) && n < oldest);
  for (const n of old) rmSync(join(dir, n), { recursive: true, force: true });
  return old;
}

export function loadConfig(path = CONFIG_PATH): CliConfig {
  try {
    return readConfig(path);
  } catch {
    return {};
  }
}

/** Like loadConfig, but a file that is not a JSON object is an error, not {}. A missing file = {}. For a reload while Zeta runs. */
export function readConfig(path = CONFIG_PATH): CliConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw e;
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`${path} is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error(`${path} must contain a JSON object`);
  return data as CliConfig;
}

/** Merges the change into the file, so keys this version does not know stay. */
export function saveConfig(change: CliConfig, path = CONFIG_PATH): void {
  const next = { ...loadConfig(path), ...change };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
}

/** The owner's time zone from the config, checked; undefined = the system zone. Throws on a name that is not known. */
export function ownerTimeZone(config: CliConfig): string | undefined {
  return config.timezone === undefined ? undefined : checkTimeZone(config.timezone);
}

/**
 * The saved model and effort of a role, for a process without the /model picker (the daemon).
 * Undefined model = the provider default. An unset role uses the default role.
 */
export function savedRole(config: CliConfig, role: "default" | "smol"): { provider: string; model?: string; effort?: Effort } {
  const own = role === "default" ? undefined : config.roles?.[role];
  const provider = own?.provider ?? config.provider ?? "anthropic";
  const model = own ? (own.model === "default" ? undefined : own.model) : config.model;
  const saved = config.efforts?.[effortKey(provider, model)];
  return { provider, model, effort: saved && isEffort(saved) ? saved : undefined };
}
