import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

// Memory store (04). One SQLite file for all agents; each agent has its own namespace (09).

export type FactKind = "profile" | "preference" | "entity" | "note";
export type FactSource = "owner_said" | "inferred" | "imported" | "tool";

export interface Fact {
  id: string;
  ns: string;
  kind: FactKind;
  /** Canonical key, for example "pref.reply_language". */
  subject: string;
  value: string;
  source: FactSource;
  confidence: number;
  validFrom: string;
  /** Undefined = currently valid. */
  validTo?: string;
  supersededBy?: string;
  lastUsed?: string;
  useCount: number;
}

export interface Episode {
  id: string;
  ns: string;
  sessionId?: string;
  at: string;
  /** One structured line. */
  summary: string;
  tags?: string;
  outcome?: string;
}

export interface Suggestion {
  id: string;
  ns: string;
  subject: string;
  value: string;
  source: FactSource;
  at: string;
  status: "pending" | "accepted" | "rejected";
}

export interface FactInput {
  subject: string;
  value: string;
  source: FactSource;
  /** Default: from the subject prefix (profile., pref.), else "note". */
  kind?: FactKind;
  /** Default: 1 for owner_said, 0.4 for the other sources (low, so decay can close them). */
  confidence?: number;
  ns?: string;
}

/**
 * - added: no current fact for the subject.
 * - same: the current fact has this value; it is marked as used.
 * - replaced: the owner said a new value; the old fact is closed.
 * - conflict: a source that is not the owner gave a different value; the old fact stays.
 */
export type WriteResult = { status: "added" | "same" | "replaced"; fact: Fact } | { status: "conflict"; fact: Fact; proposed: string };

export const DEFAULT_NS = "main";
const SUBJECT = /^[a-z]+(\.[a-z0-9_]+)+$/;
const SCHEMA_VERSION = 2;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Decay (04): a weak fact that is not the owner's word and has no use in this time is closed. */
export const DECAY_DAYS = 90;
const DECAY_CONFIDENCE = 0.5;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS facts (
  id            TEXT PRIMARY KEY,
  ns            TEXT NOT NULL DEFAULT 'main',
  kind          TEXT NOT NULL,
  subject       TEXT NOT NULL,
  value         TEXT NOT NULL,
  source        TEXT NOT NULL,
  confidence    REAL NOT NULL,
  valid_from    TEXT NOT NULL,
  valid_to      TEXT,
  superseded_by TEXT,
  last_used     TEXT,
  use_count     INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS facts_current ON facts(ns, subject) WHERE valid_to IS NULL;

CREATE TABLE IF NOT EXISTS episodes (
  id         TEXT PRIMARY KEY,
  ns         TEXT NOT NULL DEFAULT 'main',
  session_id TEXT,
  at         TEXT NOT NULL,
  summary    TEXT NOT NULL,
  tags       TEXT,
  outcome    TEXT
);
CREATE VIRTUAL TABLE IF NOT EXISTS episodes_fts USING fts5(summary, tags, content='episodes');

-- An external-content FTS table does not follow its table by itself.
CREATE TRIGGER IF NOT EXISTS episodes_ai AFTER INSERT ON episodes BEGIN
  INSERT INTO episodes_fts(rowid, summary, tags) VALUES (new.rowid, new.summary, new.tags);
END;
CREATE TRIGGER IF NOT EXISTS episodes_ad AFTER DELETE ON episodes BEGIN
  INSERT INTO episodes_fts(episodes_fts, rowid, summary, tags) VALUES ('delete', old.rowid, old.summary, old.tags);
END;
CREATE TRIGGER IF NOT EXISTS episodes_au AFTER UPDATE ON episodes BEGIN
  INSERT INTO episodes_fts(episodes_fts, rowid, summary, tags) VALUES ('delete', old.rowid, old.summary, old.tags);
  INSERT INTO episodes_fts(rowid, summary, tags) VALUES (new.rowid, new.summary, new.tags);
END;

-- Version 2: values that differ from a current fact and are not the owner's word. The owner accepts or rejects them.
CREATE TABLE IF NOT EXISTS suggestions (
  id      TEXT PRIMARY KEY,
  ns      TEXT NOT NULL DEFAULT 'main',
  subject TEXT NOT NULL,
  value   TEXT NOT NULL,
  source  TEXT NOT NULL,
  at      TEXT NOT NULL,
  status  TEXT NOT NULL DEFAULT 'pending'
);
`;

interface FactRow {
  id: string;
  ns: string;
  kind: FactKind;
  subject: string;
  value: string;
  source: FactSource;
  confidence: number;
  valid_from: string;
  valid_to: string | null;
  superseded_by: string | null;
  last_used: string | null;
  use_count: number;
}

interface EpisodeRow {
  id: string;
  ns: string;
  session_id: string | null;
  at: string;
  summary: string;
  tags: string | null;
  outcome: string | null;
}

const toFact = (r: FactRow): Fact => ({
  id: r.id,
  ns: r.ns,
  kind: r.kind,
  subject: r.subject,
  value: r.value,
  source: r.source,
  confidence: r.confidence,
  validFrom: r.valid_from,
  validTo: r.valid_to ?? undefined,
  supersededBy: r.superseded_by ?? undefined,
  lastUsed: r.last_used ?? undefined,
  useCount: r.use_count,
});

const toEpisode = (r: EpisodeRow): Episode => ({
  id: r.id,
  ns: r.ns,
  sessionId: r.session_id ?? undefined,
  at: r.at,
  summary: r.summary,
  tags: r.tags ?? undefined,
  outcome: r.outcome ?? undefined,
});

/** Throws when the subject is not a canonical key such as "pref.reply_language". */
export function checkSubject(subject: string): void {
  if (!SUBJECT.test(subject)) {
    throw new Error(`invalid subject "${subject}": use lowercase dotted keys, such as profile.timezone or pref.reply_language`);
  }
}

export function kindOf(subject: string): FactKind {
  if (subject.startsWith("profile.")) return "profile";
  if (subject.startsWith("pref.")) return "preference";
  return "note";
}

/** Common words (English, Indonesian) that match too much to help a search. */
const STOP_WORDS = new Set(
  "the and for you are was but not with this that from have what when where how can will your about into them they then than our out yes ini itu yang dan atau untuk dengan dari ada apa aku gue saya kamu bisa tidak juga sudah akan".split(" "),
);

/** Search words of a text, lowercase: three letters or more, no common words, no repeats. */
export function words(text: string): string[] {
  const all = text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  return [...new Set(all.filter((w) => w.length >= 3 && !STOP_WORDS.has(w)))];
}

export class MemoryStore {
  private readonly db: Database;

  /** path ":memory:" makes a database that is not saved. */
  constructor(path: string, private readonly now = () => new Date()) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true, strict: true });
    // WAL lets the CLI and a later daemon use the file at the same time.
    this.db.run("PRAGMA journal_mode = WAL");
    this.db.run("PRAGMA busy_timeout = 2000");
    this.migrate();
  }

  private migrate() {
    const { user_version } = this.db.query<{ user_version: number }, []>("PRAGMA user_version").get()!;
    if (user_version > SCHEMA_VERSION) throw new Error(`memory database schema ${user_version} is newer than this Zeta (${SCHEMA_VERSION})`);
    this.db.transaction(() => {
      this.db.run(SCHEMA);
      this.db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    })();
  }

  /** Currently valid facts, sorted by subject. */
  current(ns = DEFAULT_NS, kind?: FactKind): Fact[] {
    const rows = this.db
      .query<FactRow, { ns: string; kind: string | null }>(
        "SELECT * FROM facts WHERE ns = $ns AND valid_to IS NULL AND ($kind IS NULL OR kind = $kind) ORDER BY subject",
      )
      .all({ ns, kind: kind ?? null });
    return rows.map(toFact);
  }

  /** The current fact for a subject. */
  get(subject: string, ns = DEFAULT_NS): Fact | undefined {
    const row = this.db
      .query<FactRow, { ns: string; subject: string }>("SELECT * FROM facts WHERE ns = $ns AND subject = $subject AND valid_to IS NULL")
      .get({ ns, subject });
    return row ? toFact(row) : undefined;
  }

  /** All values of a subject, oldest first. */
  history(subject: string, ns = DEFAULT_NS): Fact[] {
    return this.db
      .query<FactRow, { ns: string; subject: string }>("SELECT * FROM facts WHERE ns = $ns AND subject = $subject ORDER BY valid_from, rowid")
      .all({ ns, subject })
      .map(toFact);
  }

  /** The write rule of 04: one current value per subject, and only the owner replaces a value. */
  write(input: FactInput): WriteResult {
    checkSubject(input.subject);
    const ns = input.ns ?? DEFAULT_NS;
    const value = input.value.trim();
    if (!value) throw new Error("empty value: use invalidate to forget a fact");
    return this.db.transaction((): WriteResult => {
      const at = this.now().toISOString();
      const old = this.get(input.subject, ns);
      if (old && old.value === value) {
        this.db
          .query("UPDATE facts SET last_used = $at, use_count = use_count + 1 WHERE id = $id")
          .run({ at, id: old.id });
        return { status: "same", fact: this.get(input.subject, ns)! };
      }
      if (old && input.source !== "owner_said") return { status: "conflict", fact: old, proposed: value };

      const id = crypto.randomUUID();
      if (old) {
        this.db
          .query("UPDATE facts SET valid_to = $at, superseded_by = $id WHERE id = $old")
          .run({ at, id, old: old.id });
      }
      this.db
        .query(
          `INSERT INTO facts (id, ns, kind, subject, value, source, confidence, valid_from)
           VALUES ($id, $ns, $kind, $subject, $value, $source, $confidence, $at)`,
        )
        .run({
          id,
          ns,
          kind: input.kind ?? kindOf(input.subject),
          subject: input.subject,
          value,
          source: input.source,
          confidence: input.confidence ?? (input.source === "owner_said" ? 1 : 0.4),
          at,
        });
      return { status: old ? "replaced" : "added", fact: this.get(input.subject, ns)! };
    })();
  }

  /** Closes the current fact. Old values stay in the history. False when there is no current fact. */
  invalidate(subject: string, ns = DEFAULT_NS): boolean {
    const r = this.db
      .query("UPDATE facts SET valid_to = $at WHERE ns = $ns AND subject = $subject AND valid_to IS NULL")
      .run({ at: this.now().toISOString(), ns, subject });
    return r.changes > 0;
  }

  addEpisode(e: Omit<Episode, "id" | "ns" | "at"> & { ns?: string; at?: string }): Episode {
    const episode: Episode = { ...e, id: crypto.randomUUID(), ns: e.ns ?? DEFAULT_NS, at: e.at ?? this.now().toISOString() };
    this.db
      .query(
        `INSERT INTO episodes (id, ns, session_id, at, summary, tags, outcome)
         VALUES ($id, $ns, $sessionId, $at, $summary, $tags, $outcome)`,
      )
      .run({
        id: episode.id,
        ns: episode.ns,
        sessionId: episode.sessionId ?? null,
        at: episode.at,
        summary: episode.summary,
        tags: episode.tags ?? null,
        outcome: episode.outcome ?? null,
      });
    return episode;
  }

  /**
   * Current facts that contain a word of the text (subject or value), most words first,
   * and episodes that match a word (FTS5), best match first.
   */
  search(text: string, ns = DEFAULT_NS, limit = 5): { facts: Fact[]; episodes: Episode[] } {
    const terms = words(text);
    if (!terms.length) return { facts: [], episodes: [] };

    const facts = this.current(ns)
      .map((f) => {
        const hay = `${f.subject} ${f.value}`.toLowerCase();
        return { f, score: terms.filter((t) => hay.includes(t)).length };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.f);

    // Each word is quoted, so FTS5 syntax in the text has no effect.
    const match = terms.map((t) => `"${t}"`).join(" OR ");
    const episodes = this.db
      .query<EpisodeRow, { match: string; ns: string; limit: number }>(
        `SELECT e.* FROM episodes_fts JOIN episodes e ON e.rowid = episodes_fts.rowid
         WHERE episodes_fts MATCH $match AND e.ns = $ns ORDER BY bm25(episodes_fts) LIMIT $limit`,
      )
      .all({ match, ns, limit })
      .map(toEpisode);

    return { facts, episodes };
  }

  /** Stores a value for the owner to review. Undefined when the same value waits already. */
  suggest(s: { subject: string; value: string; source: FactSource; ns?: string }): Suggestion | undefined {
    checkSubject(s.subject);
    const ns = s.ns ?? DEFAULT_NS;
    const value = s.value.trim();
    const waiting = this.db
      .query<{ id: string }, { ns: string; subject: string; value: string }>(
        "SELECT id FROM suggestions WHERE ns = $ns AND subject = $subject AND value = $value AND status = 'pending'",
      )
      .get({ ns, subject: s.subject, value });
    if (waiting) return undefined;
    const suggestion: Suggestion = { id: crypto.randomUUID(), ns, subject: s.subject, value, source: s.source, at: this.now().toISOString(), status: "pending" };
    this.db
      .query("INSERT INTO suggestions (id, ns, subject, value, source, at, status) VALUES ($id, $ns, $subject, $value, $source, $at, $status)")
      .run({ ...suggestion });
    return suggestion;
  }

  /** Suggestions that wait for the owner, oldest first. */
  pending(ns = DEFAULT_NS): Suggestion[] {
    return this.db
      .query<Suggestion, { ns: string }>("SELECT * FROM suggestions WHERE ns = $ns AND status = 'pending' ORDER BY at, rowid")
      .all({ ns });
  }

  /** The owner accepts: the value becomes the owner's word and replaces the current value. */
  accept(id: string): WriteResult {
    const s = this.suggestion(id);
    return this.db.transaction(() => {
      this.db.query("UPDATE suggestions SET status = 'accepted' WHERE id = $id").run({ id });
      return this.write({ subject: s.subject, value: s.value, source: "owner_said", ns: s.ns });
    })();
  }

  reject(id: string): void {
    this.suggestion(id);
    this.db.query("UPDATE suggestions SET status = 'rejected' WHERE id = $id").run({ id });
  }

  private suggestion(id: string): Suggestion {
    const s = this.db.query<Suggestion, { id: string }>("SELECT * FROM suggestions WHERE id = $id AND status = 'pending'").get({ id });
    if (!s) throw new Error(`no pending suggestion ${id}`);
    return s;
  }

  /** Closes weak facts that are not the owner's word and have no use in DECAY_DAYS. Returns how many. */
  decay(): number {
    const now = this.now();
    const before = new Date(now.getTime() - DECAY_DAYS * DAY_MS).toISOString();
    const r = this.db
      .query(
        `UPDATE facts SET valid_to = $at
         WHERE valid_to IS NULL AND source != 'owner_said' AND confidence < $confidence
           AND COALESCE(last_used, valid_from) < $before`,
      )
      .run({ at: now.toISOString(), confidence: DECAY_CONFIDENCE, before });
    return r.changes;
  }

  close() {
    this.db.close();
  }
}
