import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { nextRun, parseCron } from "./cron";

// Scheduled jobs, notifications and scheduler state in SQLite (06), so they stay after a daemon restart.

const SCHEMA_VERSION = 2;

/** Limit of jobs that wait, so an agent cannot fill the schedule. */
export const MAX_JOBS = 50;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  cron        TEXT,
  next_run    TEXT NOT NULL,
  prompt      TEXT NOT NULL,
  priority    TEXT NOT NULL,
  guarded     INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  last_run    TEXT,
  last_status TEXT,
  origin      TEXT
);
CREATE INDEX IF NOT EXISTS jobs_next_run ON jobs (next_run);

CREATE TABLE IF NOT EXISTS notices (
  id       TEXT PRIMARY KEY,
  at       TEXT NOT NULL,
  type     TEXT NOT NULL,
  priority TEXT NOT NULL,
  text     TEXT NOT NULL,
  reason   TEXT NOT NULL,
  status   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notices_status ON notices (status, at);

-- One row per message to the owner, for the rate limit.
CREATE TABLE IF NOT EXISTS sends (
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS state (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export type Priority = "low" | "normal" | "urgent";

export interface Job {
  id: string;
  /** "cron" repeats; "once" is a follow-up that runs one time. */
  kind: "cron" | "once";
  cron?: string;
  /** ISO time. */
  nextRun: string;
  /** What the agent does when the job runs. */
  prompt: string;
  priority: Priority;
  /** Made while untrusted content was in the context (05): the run is in guarded mode. */
  guarded: boolean;
  createdAt: string;
  lastRun?: string;
  lastStatus?: string;
  /** The gateway session key of the chat or topic where the job was made: its notices go there. Undefined = the primary channel. */
  origin?: string;
}

type JobCommon = { prompt: string; priority?: Priority; guarded?: boolean; origin?: string };

export type JobInput = ({ kind: "cron"; cron: string } & JobCommon) | ({ kind: "once"; at: Date } & JobCommon);

export interface Notice {
  id: string;
  at: string;
  /** Event type: the owner can mute it (/mute). Lowercase letters, digits and "_". */
  type: string;
  priority: Priority;
  text: string;
  /** Which event and which rule (06). */
  reason: string;
  status: "sent" | "queued" | "digested" | "dropped";
}

interface JobRow {
  id: string;
  kind: string;
  cron: string | null;
  next_run: string;
  prompt: string;
  priority: string;
  guarded: number;
  created_at: string;
  last_run: string | null;
  last_status: string | null;
  origin: string | null;
}

const toJob = (r: JobRow): Job => ({
  id: r.id,
  kind: r.kind as Job["kind"],
  cron: r.cron ?? undefined,
  nextRun: r.next_run,
  prompt: r.prompt,
  priority: r.priority as Priority,
  guarded: r.guarded === 1,
  createdAt: r.created_at,
  lastRun: r.last_run ?? undefined,
  lastStatus: r.last_status ?? undefined,
  origin: r.origin ?? undefined,
});

const DAY_MS = 24 * 60 * 60_000;

export class JobStore {
  private readonly db: Database;

  /** path ":memory:" makes a database that is not saved. Cron times are on the clock of timeZone (undefined = the system zone). */
  constructor(
    path: string,
    private readonly now = () => new Date(),
    private zone?: string,
  ) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true, strict: true });
    this.db.run("PRAGMA journal_mode = WAL");
    this.db.run("PRAGMA busy_timeout = 2000");
    const { user_version } = this.db.query<{ user_version: number }, []>("PRAGMA user_version").get()!;
    if (user_version > SCHEMA_VERSION) throw new Error(`scheduler database schema ${user_version} is newer than this Zeta (${SCHEMA_VERSION})`);
    this.db.transaction(() => {
      this.db.run(SCHEMA);
      // Version 2: jobs.origin.
      if (user_version === 1) this.db.run("ALTER TABLE jobs ADD COLUMN origin TEXT");
      this.db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    })();
  }

  get timeZone(): string | undefined {
    return this.zone;
  }

  /** The owner moved: each cron job gets its next time on the new clock. Follow-ups keep their exact time. */
  setTimeZone(tz: string | undefined) {
    this.zone = tz;
    const now = this.now();
    const q = this.db.query("UPDATE jobs SET next_run = $next WHERE id = $id");
    this.db.transaction(() => {
      for (const job of this.list()) {
        if (job.kind !== "cron") continue;
        const next = nextRun(parseCron(job.cron!), now, tz);
        if (next) q.run({ id: job.id, next: next.toISOString() });
      }
    })();
  }

  /** Throws on a bad cron expression, a time in the past, or a full schedule. */
  add(input: JobInput): Job {
    const now = this.now();
    if (this.count() >= MAX_JOBS) throw new Error(`the schedule is full (${MAX_JOBS} jobs): cancel a job first`);
    let next: Date;
    let cron: string | undefined;
    if (input.kind === "cron") {
      const c = parseCron(input.cron);
      cron = c.expr;
      next = nextRun(c, now, this.timeZone)!;
    } else {
      if (Number.isNaN(input.at.getTime())) throw new Error("the time is not valid");
      if (input.at.getTime() <= now.getTime()) throw new Error(`the time ${input.at.toISOString()} is in the past`);
      next = input.at;
    }
    const prompt = input.prompt.trim();
    if (!prompt) throw new Error("the prompt is empty");
    const job: Job = {
      id: crypto.randomUUID().slice(0, 8),
      kind: input.kind,
      cron,
      nextRun: next.toISOString(),
      prompt,
      priority: input.priority ?? "normal",
      guarded: input.guarded ?? false,
      createdAt: now.toISOString(),
      origin: input.origin,
    };
    this.db
      .query(
        `INSERT INTO jobs (id, kind, cron, next_run, prompt, priority, guarded, created_at, origin)
         VALUES ($id, $kind, $cron, $next_run, $prompt, $priority, $guarded, $created_at, $origin)`,
      )
      .run({
        id: job.id,
        kind: job.kind,
        cron: job.cron ?? null,
        next_run: job.nextRun,
        prompt: job.prompt,
        priority: job.priority,
        guarded: job.guarded ? 1 : 0,
        created_at: job.createdAt,
        origin: job.origin ?? null,
      });
    return job;
  }

  get(id: string): Job | undefined {
    const r = this.db.query<JobRow, { id: string }>("SELECT * FROM jobs WHERE id = $id").get({ id });
    return r ? toJob(r) : undefined;
  }

  /** All jobs, the next one first. */
  list(): Job[] {
    return this.db.query<JobRow, []>("SELECT * FROM jobs ORDER BY next_run, id").all().map(toJob);
  }

  count(): number {
    return this.db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM jobs").get()!.n;
  }

  remove(id: string): boolean {
    return this.db.query("DELETE FROM jobs WHERE id = $id").run({ id }).changes > 0;
  }

  /** Jobs with a run time at or before now. */
  due(now: Date): Job[] {
    return this.db
      .query<JobRow, { now: string }>("SELECT * FROM jobs WHERE next_run <= $now ORDER BY next_run, id")
      .all({ now: now.toISOString() })
      .map(toJob);
  }

  /**
   * Takes a due job before it runs, so a crash does not run it again and again.
   * A cron job moves to its next time after now: runs that the daemon missed become one run.
   * A follow-up leaves the schedule.
   */
  claim(job: Job, now: Date) {
    if (job.kind === "once") return void this.remove(job.id);
    const next = nextRun(parseCron(job.cron!), now, this.timeZone);
    if (!next) return void this.remove(job.id);
    this.db.query("UPDATE jobs SET next_run = $next WHERE id = $id").run({ id: job.id, next: next.toISOString() });
  }

  /** The result of a cron job run. No effect for a job that is not in the schedule. */
  finish(id: string, status: string, at: Date) {
    this.db.query("UPDATE jobs SET last_run = $at, last_status = $status WHERE id = $id").run({ id, status, at: at.toISOString() });
  }

  addNotice(n: Omit<Notice, "id">): Notice {
    const notice: Notice = { id: crypto.randomUUID(), ...n };
    this.db
      .query("INSERT INTO notices (id, at, type, priority, text, reason, status) VALUES ($id, $at, $type, $priority, $text, $reason, $status)")
      .run({ ...notice });
    return notice;
  }

  /** Notices that wait for the digest, oldest first. */
  queued(): Notice[] {
    return this.db.query<Notice, []>("SELECT * FROM notices WHERE status = 'queued' ORDER BY at, rowid").all();
  }

  markDigested(ids: string[]) {
    const q = this.db.query("UPDATE notices SET status = 'digested' WHERE id = $id");
    this.db.transaction(() => {
      for (const id of ids) q.run({ id });
    })();
  }

  /** One message to the owner. Rows older than one day go. */
  recordSend(at: Date) {
    this.db.transaction(() => {
      this.db.query("INSERT INTO sends (at) VALUES ($at)").run({ at: at.toISOString() });
      this.db.query("DELETE FROM sends WHERE at < $before").run({ before: new Date(at.getTime() - DAY_MS).toISOString() });
    })();
  }

  sendsSince(t: Date): number {
    return this.db.query<{ n: number }, { t: string }>("SELECT COUNT(*) AS n FROM sends WHERE at > $t").get({ t: t.toISOString() })!.n;
  }

  getState(key: string): string | undefined {
    return this.db.query<{ value: string }, { key: string }>("SELECT value FROM state WHERE key = $key").get({ key })?.value;
  }

  setState(key: string, value: string) {
    this.db.query("INSERT INTO state (key, value) VALUES ($key, $value) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run({ key, value });
  }

  close() {
    this.db.close();
  }
}
