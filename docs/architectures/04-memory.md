# 04 — Memory

## Problems to solve

1. The agent must remember the owner across weeks and months.
2. Old facts must not override new facts. Agents often reuse invalid memories. (P19)
3. The agent can recall a preference but not apply it in an action ("know vs act" gap). (P18)
4. Memory in the prompt is noise when it is not relevant. (P16)

## Memory tiers

| Tier | Content | Storage | Enters context how |
| :--- | :--- | :--- | :--- |
| Persona | Agent tone and boundaries (`SOUL.md`, distilled) | File | Cached prefix, frozen per session |
| Profile | Stable owner facts: name, timezone, language, work | `facts` table | Small dynamic block every turn (max ~150 tokens) |
| Preferences | Behavior rules: "reply in Indonesian", "no meetings before 10:00" | `facts` table, kind = preference | Bound to tool defaults + retrieved when relevant |
| Episodic | What happened: tasks, results, decisions | `episodes` table + FTS5 | Retrieved by query |
| Procedural | How to do a task (learned skills) | Skill files (07) | Index in prefix, body on demand |
| Working | Current session | History + summary | Always (03) |

`USER.md` and `MEMORY.md` from OpenClaw become **views** that Zeta generates from the store. The owner can read and edit them. Zeta imports the edit back to the store. The files are not injected into the prompt as raw text.

## Store schema (SQLite)

Storage uses `bun:sqlite`. Bun's bundled SQLite has FTS5 enabled.

```sql
CREATE TABLE facts (
  id          TEXT PRIMARY KEY,
  ns          TEXT NOT NULL DEFAULT 'main', -- memory namespace per agent (09)
  kind        TEXT NOT NULL,        -- profile | preference | entity | note
  subject     TEXT NOT NULL,        -- canonical key, e.g. "pref.reply_language"
  value       TEXT NOT NULL,
  source      TEXT NOT NULL,        -- owner_said | inferred | imported | tool
  confidence  REAL NOT NULL,
  valid_from  TEXT NOT NULL,
  valid_to    TEXT,                 -- NULL = currently valid
  superseded_by TEXT,
  last_used   TEXT,
  use_count   INTEGER DEFAULT 0
);
CREATE UNIQUE INDEX facts_current ON facts(ns, subject) WHERE valid_to IS NULL;

CREATE TABLE episodes (
  id TEXT PRIMARY KEY, ns TEXT NOT NULL DEFAULT 'main', session_id TEXT, at TEXT,
  summary TEXT NOT NULL,            -- one structured line
  tags TEXT, outcome TEXT
);
CREATE VIRTUAL TABLE episodes_fts USING fts5(summary, tags, content='episodes');
```

Triggers keep `episodes_fts` in sync with `episodes` (an external-content FTS5 table does not sync by itself). The file is `~/.zeta/memory.db`, one for all projects, in WAL mode.

The unique index on `(ns, subject)` WHERE `valid_to IS NULL` enforces **one current value per subject** in each namespace. A new value for the same subject must close the old one. This is the invalidation rule from P19, enforced in the database, not in the prompt.

Vector search is optional. Start with FTS5 + subject keys. Add embeddings only if the eval shows a retrieval gap.

## Write path

After each turn, a memory writer runs (cheap model, structured output):

1. Extract candidate facts from the turn (owner messages have priority).
2. Map each candidate to a canonical `subject`.
3. If a current fact exists for the subject:
   - Same value: update `last_used`.
   - Different value and `source = owner_said`: close the old fact, insert the new fact.
   - Different value and `source = inferred`: keep the old fact, store the candidate with low confidence, ask the owner at a good time.
4. Write one episode line for the turn.

Facts from untrusted content (05) are never written with `source = owner_said`. They cannot override owner facts.

The model can also call the memory tools directly when the owner says "remember", "this changed", or "forget":

| Tool | Does | Policy |
| :--- | :--- | :--- |
| `memory_write` | Adds a new fact. It never changes a fact that exists. | allow |
| `memory_replace` | Changes the value of a fact that exists. | risk `destructive`: the owner approves |
| `memory_invalidate` | Closes a fact. The history keeps it. | risk `destructive`: the owner approves |

Reason: the model decides when it calls these tools, not the owner. A wrong guess of the model must not replace an owner fact silently. So only an owner-approved call changes or removes a fact.

`memory_write` writes `source = owner_said` in a normal session and `source = inferred` in a guarded session (05). The profile block marks inferred facts with `(inferred)`, and inferred preferences do not bind tool defaults. The `/memory` CLI command writes `owner_said`.

## Read path (intent tiers, from P7)

The context assembler picks a retrieval tier from a cheap classification of the event:

| Tier | When | Budget |
| :--- | :--- | :--- |
| None | Small talk, simple command | Profile block only |
| Lookup | Question about a known fact or preference | Profile + top 5 facts by subject match |
| Targeted | Task that refers to past work | + top 5 episodes (FTS5) |
| Deep | Explicit "what did we decide about..." or planning | Subagent searches memory and returns a summary |

Only **currently valid** facts are returned, unless the query asks for history.

## Preference binding

P18 shows the problem (agents know a preference but do not act on it). P18 does not propose this fix. Preference binding is our design choice. Experiment 6 in 08 tests it.

Preferences that map to tool arguments become **defaults** in code:

```ts
send_message.defaults = (ctx) => ({ language: ctx.prefs.get("pref.reply_language") });
schedule_task.defaults = (ctx) => ({
  timezone: ctx.profile.get("profile.timezone"),
  notBefore: ctx.prefs.get("pref.earliest_meeting"),
});
```

The policy engine can also **check** an action against a preference (example: warn before a meeting at 08:00 if the preference says "no meetings before 10:00").

The model can override a default, but the trace records the override. The eval measures how often the agent acts against a known preference.

## Forgetting and decay

- Facts with `confidence < 0.5` and no use in 90 days: archive.
- Episodes older than 180 days: merge into monthly summaries.
- The owner can list, edit, and delete all memory through a CLI command and a `memory` channel command.
