import { checkTool } from "@zeta/claude-agent";
import { mediaDayDir } from "@zeta/config";
import { contextLine, MEDIA_HINT, prepareInput, ZetaEngine } from "@zeta/core";
import { extractFrames, pdfText } from "@zeta/runner";
import { attachMentions } from "../input/attach";
import { liveInput, readLine } from "../input/editor";
import { parseCommand, resultLine } from "../ui/format";
import { renderMarkdown } from "../ui/markdown";
import { paint } from "../ui/theme";
import { welcomeLines } from "../ui/welcome";
import { version } from "../../package.json";
import type { App } from "./app";
import { skillsSummary } from "../skills";
import { duringTurn, runCommand } from "./commands";
import { dim } from "./screen";

export function printWelcome(app: App) {
  const { engine, models, session } = app;
  if (process.stdout.isTTY) {
    const lines = welcomeLines({
      version,
      provider: models.provider.id,
      model: engine.model,
      effort: engine.effort,
      mode: session.mode,
      cwd: session.cwd,
      columns: process.stdout.columns || 80,
    });
    console.log(lines.join("\n"));
  } else {
    // Piped output: one plain line, no screen.
    console.log(`zeta ${version} · ${engine.name} · model ${models.provider.id}/${engine.model ?? "default"} · mode ${session.mode} · ${session.cwd}`);
  }
  // Project skills come from the folder, maybe from a repository of another person: the owner sees them first.
  for (const line of skillsSummary(session.cwd)) console.log(line);
}

/** Reads lines until the owner exits. */
export async function runRepl(app: App) {
  const PROMPT = paint("❯ ", "accent");

  while (true) {
    let line: string | null;
    const auto = app.inbox.next();
    if (auto) {
      line = auto.line;
      console.log(`${PROMPT}${line} ${dim(`(${auto.from})`)}`);
    } else {
      line = await readLine(PROMPT, {
        suggest: app.hints,
        history: app.history,
        initial: app.draft,
        onCtrlO: app.screen.showTranscript,
        onPrint: app.screen.setIdle,
      });
      app.draft = "";
      if (line === null) break;
      app.remember(line);
    }

    const cmd = parseCommand(line);
    if (cmd.kind === "exit") break;
    if (cmd.kind === "empty") continue;
    if (cmd.kind === "prompt") await runTurn(app, PROMPT, cmd.text);
    else await runCommand(app, cmd);
  }
}

async function runTurn(app: App, prompt: string, text: string) {
  const { engine, screen } = app;
  const s = app.session;
  const attached = await attachMentions(text, s.cwd, (path) =>
    checkTool({ registry: app.registry, policy: app.policy, approve: screen.approve }, s, "Read", { file_path: path }),
  );
  attached.notes.forEach((n) => console.log(dim(n)));
  // Before the live input line: a video question needs the normal prompt.
  const { input, notes } = await prepareInput({ text: attached.prompt, media: attached.media }, engine.accepts, {
    ask: screen.ask,
    frames: (video) => extractFrames(video, mediaDayDir()),
    pdfText,
  });
  notes.forEach((n) => console.log(dim(n)));
  app.turnText = false;
  app.lastCall = undefined;
  const live = (screen.live = liveInput(prompt, {
    suggest: app.hints,
    history: app.history,
    onSubmit: (line) => duringTurn(app, line),
    onEof: () => {
      screen.live?.close();
      process.exit(130);
    },
    onKey: (key) => {
      if (!(key.ctrl && key.name === "o")) return false;
      void screen.showTranscript();
      return true;
    },
  }));
  app.inbox.updateStatus();
  const r = await engine.runTurn(s, input);
  // An open transcript keeps the keys until the owner closes it.
  await screen.viewing;
  app.draft = live.close();
  screen.live = undefined;
  app.totalUsd += r.costUsd;
  if (r.text && !app.turnText) console.log(renderMarkdown(r.text));
  const window = engine instanceof ZetaEngine ? engine.contextWindow : undefined;
  const context = window ? contextLine(s, window) : undefined;
  console.log(paint(resultLine(r, app.totalUsd, s.guarded, context), r.status === "done" ? "muted" : "err"));
  if (input.media?.length && engine.keepsMedia && r.status !== "stopped") console.log(dim(MEDIA_HINT));
  if (r.status === "done") app.writeMemory(text, r.text);
}
