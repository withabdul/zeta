import { HELP } from "../input/complete";
import { loadCatalog } from "../providers/models-dev";
import { isEffort } from "../providers/providers";
import { parseCommand, type Command } from "../ui/format";
import { paint } from "../ui/theme";
import { openModelPicker } from "../views/model-picker";
import type { App } from "./app";
import { dim, err, info } from "./screen";

const costLine = (app: App) => `${dim("session cost:")} ${paint(`$${app.totalUsd.toFixed(4)}`, "price")}`;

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
    case "new":
      app.session = app.newSession(app.session.mode);
      app.totalUsd = 0;
      app.tools.clear();
      return console.log(info("session", "new"));
    case "mode":
      if (cmd.error) console.log(err(cmd.error));
      else if (cmd.mode) app.session.mode = cmd.mode;
      return console.log(info("mode", app.session.mode));
    case "model": {
      if (cmd.model) {
        models.set(cmd.model);
        engine.effort = await models.restoreEffort();
        return models.show();
      }
      const choice = await openModelPicker({
        providers: models.providers,
        current: { provider: models.provider.id, model: engine.model, effort: engine.effort },
        efforts: models.efforts,
        catalog: loadCatalog(),
      });
      if (choice) {
        models.set(choice.model, choice.provider);
        models.saveEffort(choice.effort);
      }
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
