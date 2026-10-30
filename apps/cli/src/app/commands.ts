import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { applyDiff, diffViews, emptyDiff, renderView, VIEWS, type Fact, type View } from "@zeta/memory";
import { loadCatalog, MEMORY_PATH } from "@zeta/config";
import { compactReply, ZetaEngine } from "@zeta/core";
import { HELP } from "../input/complete";
import { readLine } from "../input/editor";
import { isEffort } from "../providers/providers";
import { MEMORY_USAGE, parseCommand, type Command } from "../ui/format";
import { paint } from "../ui/theme";
import { skillsLines } from "../skills";
import { openModelPicker } from "../views/model-picker";
import type { App } from "./app";
import { dim, err, info } from "./screen";

const costLine = (app: App) => `${dim("session cost:")} ${paint(`$${app.totalUsd.toFixed(4)}`, "price")}`;

const factLine = (f: Fact) => {
  const until = f.validTo ? ` until ${f.validTo.slice(0, 10)}` : "";
  return `  ${paint(f.subject, "accent")} = ${f.value} ${dim(`(${f.source}, ${f.validFrom.slice(0, 10)}${until})`)}`;
};

/** /memory export writes the views; /memory import shows the owner's edits and applies them after a yes. */
async function viewsCommand(app: App, action: "export" | "import") {
  const dir = dirname(MEMORY_PATH);
  if (action === "export") {
    mkdirSync(dir, { recursive: true });
    for (const v of VIEWS) writeFileSync(join(dir, v.file), renderView(app.memory, v));
    return console.log(info("memory", `wrote ${VIEWS.map((v) => join(dir, v.file)).join(", ")}`));
  }
  const texts: Partial<Record<View["file"], string>> = {};
  for (const v of VIEWS) {
    const path = join(dir, v.file);
    if (existsSync(path)) texts[v.file] = readFileSync(path, "utf8");
  }
  if (!Object.keys(texts).length) return console.log(err(`no ${VIEWS.map((v) => v.file).join(" or ")} in ${dir}: run /memory export first`));
  const d = diffViews(app.memory, texts);
  if (emptyDiff(d)) return console.log(dim("no changes"));
  for (const a of d.added) console.log(`  ${paint("+", "ok")} ${a.subject} = ${a.value}`);
  for (const c of d.changed) console.log(`  ${paint("~", "warn")} ${c.subject} = ${c.value} ${dim(`(was ${c.from})`)}`);
  for (const r of d.removed) console.log(`  ${paint("-", "err")} ${r.subject} ${dim(`(was ${r.from})`)}`);
  const answer = await readLine(paint("apply? [y/N] ", "warn"));
  if (!/^y(es)?$/i.test(answer?.trim() ?? "")) return console.log(dim("not applied"));
  applyDiff(app.memory, d);
  app.refreshPrefs();
  console.log(info("memory", `+${d.added.length} ~${d.changed.length} -${d.removed.length}`));
}

/** /memory: the owner reads and changes memory directly. A change here is the owner's word. */
async function memoryCommand(app: App, cmd: Extract<Command, { kind: "memory" }>) {
  const { memory } = app;
  try {
    switch (cmd.action) {
      case undefined: {
        if (cmd.error) return console.log(err(cmd.error));
        const facts = memory.current();
        const waiting = memory.pending().length;
        console.log(facts.length ? facts.map(factLine).join("\n") : dim("memory is empty"));
        console.log(dim(`writer ${app.memoryAuto ? "on" : "off"}${waiting ? ` · ${waiting} suggestions (/memory review)` : ""} · /memory help`));
        return;
      }
      case "set": {
        const r = memory.write({ subject: cmd.subject, value: cmd.value, source: "owner_said" });
        app.refreshPrefs();
        return console.log(info("memory", `${r.status}: ${r.fact.subject}`));
      }
      case "forget":
        if (!memory.invalidate(cmd.subject)) return console.log(err(`no current fact for ${cmd.subject}`));
        app.refreshPrefs();
        return console.log(info("memory", `forgot: ${cmd.subject}`));
      case "history": {
        const facts = memory.history(cmd.subject);
        if (!facts.length) return console.log(err(`no fact for ${cmd.subject}`));
        return console.log(facts.map(factLine).join("\n"));
      }
      case "auto": {
        if (cmd.on !== undefined) app.setMemoryAuto(cmd.on);
        console.log(info("memory writer", app.memoryAuto ? "on" : "off"));
        if (app.memoryAuto) console.log(dim(`one ${app.models.role("smol").model ?? "default"} call after each turn · set the smol model in /model (r)`));
        return;
      }
      case "review": {
        const list = memory.pending();
        if (!list.length) return console.log(dim("no suggestions"));
        list.forEach((s, i) => {
          const now = memory.get(s.subject, s.ns)?.value;
          console.log(`  ${paint(`${i + 1}.`, "accent")} ${s.subject} = ${s.value} ${dim(`(${s.source}; now: ${now ?? "none"})`)}`);
        });
        return console.log(dim("/memory accept <n> · /memory reject <n>"));
      }
      case "accept":
      case "reject": {
        const s = memory.pending()[cmd.n - 1];
        if (!s) return console.log(err(`no suggestion ${cmd.n}: see /memory review`));
        if (cmd.action === "reject") {
          memory.reject(s.id);
          return console.log(info("memory", `rejected: ${s.subject} = ${s.value}`));
        }
        const r = memory.accept(s.id);
        app.refreshPrefs();
        return console.log(info("memory", `${r.status}: ${s.subject} = ${s.value}`));
      }
      case "help":
        return console.log(dim(MEMORY_USAGE));
      case "export":
      case "import":
        return await viewsCommand(app, cmd.action);
    }
  } catch (e) {
    console.log(err(e instanceof Error ? e.message : String(e)));
  }
}

/** A line the owner sends while the agent works. */
export function duringTurn(app: App, line: string) {
  const { show } = app.screen;
  app.remember(line);
  const cmd = parseCommand(line);
  switch (cmd.kind) {
    case "empty":
      return;
    case "exit":
      app.screen.live?.close();
      process.exit(0);
    case "prompt":
      return app.inbox.add(cmd.text);
    case "queue":
      return app.inbox.queue(cmd.text);
    case "steer":
      return app.inbox.setSteer(cmd.on, cmd.error);
    case "help":
      return show(HELP);
    case "cost":
      return show(costLine(app));
    case "unknown":
      return show(err(`unknown command: /${cmd.name}`));
    default:
      show(err(`/${cmd.kind} waits until the agent stops. Use /queue /${cmd.kind} to run it then.`));
  }
}

/** A slash command between turns. Prompts, empty lines and exit are the REPL's work. */
export async function runCommand(app: App, cmd: Exclude<Command, { kind: "prompt" | "empty" | "exit" }>) {
  const { engine, models } = app;
  switch (cmd.kind) {
    case "queue":
      // Nothing runs now, so a queued line runs at once.
      return app.inbox.queue(cmd.text);
    case "steer":
      return app.inbox.setSteer(cmd.on, cmd.error);
    case "help":
      return console.log(HELP);
    case "unknown":
      return console.log(err(`unknown command: /${cmd.name}`));
    case "cost":
      return console.log(costLine(app));
    case "memory":
      return memoryCommand(app, cmd);
    case "skills":
      return console.log(skillsLines(app.session.cwd).join("\n"));
    case "new":
      app.session = app.newSession(app.session.mode);
      app.totalUsd = 0;
      app.tools.clear();
      return console.log(info("session", "new"));
    case "compact": {
      if (!(engine instanceof ZetaEngine)) return console.log(dim("The Claude Agent SDK compacts this session by itself."));
      try {
        return console.log(info("session", compactReply(await engine.compact(app.session))));
      } catch (e) {
        return console.log(err(`compaction failed: ${e instanceof Error ? e.message : String(e)}; the history stays`));
      }
    }
    case "mode":
      if (cmd.error) console.log(err(cmd.error));
      else if (cmd.mode) app.session.mode = cmd.mode;
      return console.log(info("mode", app.session.mode));
    case "model": {
      if (cmd.model) {
        models.set(cmd.model);
        models.engine.effort = await models.restoreEffort();
        return models.show();
      }
      const choice = await openModelPicker({
        providers: models.providers,
        current: { provider: models.provider.id, model: engine.model, effort: models.effort() },
        efforts: models.efforts,
        roles: models.pickerRoles(),
        // The Netra list loads with the catalog, so the picker has its prices and windows.
        catalog: Promise.all([loadCatalog(), app.netraModels.load().catch(() => [])]).then(([c]) => app.withNetra(c)),
      });
      if (choice) models.setRole(choice.role, choice.model, choice.provider, choice.effort);
      models.show();
      return models.resetHints();
    }
    case "effort": {
      const m = models.find(await models.load());
      const levels = m?.effort ?? [];
      const supported = levels.length ? `default, ${levels.join(", ")}` : undefined;
      if (cmd.effort === undefined) {
        console.log(info("effort", engine.effort ?? "default"));
        if (m) console.log(dim(supported ? `levels: ${supported}` : `${models.name()} has no effort levels`));
        return;
      }
      if (cmd.effort === "default") models.saveEffort(undefined);
      else if (!isEffort(cmd.effort) || (m && !levels.includes(cmd.effort))) {
        return console.log(err(supported ? `${models.name()} supports: ${supported}` : m ? `${models.name()} has no effort levels` : `unknown effort: ${cmd.effort}`));
      } else models.saveEffort(cmd.effort);
      return models.show();
    }
  }
}
