import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Session, type Mode, type Trust } from "@zeta/core";

// Gateway sessions in SQLite (06), so a chat continues after a daemon restart.
// History is not stored: the Agent SDK keeps it and resumes by engine session ID.

const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  key            TEXT PRIMARY KEY,
  id             TEXT NOT NULL,
  mode           TEXT NOT NULL,
  cwd            TEXT NOT NULL,
  trust          TEXT NOT NULL,
  guarded        INTEGER NOT NULL DEFAULT 0,
  engine_session TEXT,
  engine_cost    REAL NOT NULL DEFAULT 0,
  updated_at     TEXT NOT NULL
);
`;

interface SessionRow {
  key: string;
  id: string;
  mode: string;
  cwd: string;
  trust: string;
  guarded: number;
  engine_session: string | null;
  engine_cost: number;
  updated_at: string;
}

export class SessionStore {
  private readonly db: Database;

  /** path ":memory:" makes a database that is not saved. */
  constructor(path: string, private readonly now = () => new Date()) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true, strict: true });
    this.db.run("PRAGMA journal_mode = WAL");
    this.db.run("PRAGMA busy_timeout = 2000");
    const { user_version } = this.db.query<{ user_version: number }, []>("PRAGMA user_version").get()!;
    if (user_version > SCHEMA_VERSION) throw new Error(`gateway database schema ${user_version} is newer than this Zeta (${SCHEMA_VERSION})`);
    this.db.transaction(() => {
      this.db.run(SCHEMA);
      this.db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    })();
  }

  /** The saved session for a key. prefs are not stored; the caller gives the current ones. */
  load(key: string, prefs?: Map<string, string>): Session | undefined {
    const row = this.db.query<SessionRow, { key: string }>("SELECT * FROM sessions WHERE key = $key").get({ key });
    if (!row) return undefined;
    const s = new Session(row.id, row.mode as Mode, row.cwd, prefs);
    s.trust = row.trust as Trust;
    s.guarded = row.guarded === 1;
    s.engine = { sessionId: row.engine_session ?? undefined, costUsd: row.engine_cost };
    return s;
  }

  save(key: string, s: Session) {
    this.db
      .query(
        `INSERT INTO sessions (key, id, mode, cwd, trust, guarded, engine_session, engine_cost, updated_at)
         VALUES ($key, $id, $mode, $cwd, $trust, $guarded, $engine_session, $engine_cost, $updated_at)
         ON CONFLICT (key) DO UPDATE SET id = excluded.id, mode = excluded.mode, cwd = excluded.cwd, trust = excluded.trust,
           guarded = excluded.guarded, engine_session = excluded.engine_session, engine_cost = excluded.engine_cost,
           updated_at = excluded.updated_at`,
      )
      .run({
        key,
        id: s.id,
        mode: s.mode,
        cwd: s.cwd,
        trust: s.trust,
        guarded: s.guarded ? 1 : 0,
        engine_session: s.engine.sessionId ?? null,
        engine_cost: s.engine.costUsd,
        updated_at: this.now().toISOString(),
      });
  }

  remove(key: string) {
    this.db.query("DELETE FROM sessions WHERE key = $key").run({ key });
  }

  close() {
    this.db.close();
  }
}
