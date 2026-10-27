import { loadConfig, loadKeys, saveConfig, saveKey } from "@zeta/config";
import type { App } from "../app/app";
import { runSetup, type SetupMode, type SetupSection } from "./flow";
import { Cancelled, terminalPrompter, type Prompter } from "./prompter";
import { checkTelegram } from "./telegram";

/** Full or minimal. "skip" only when skip is allowed (the first launch). */
export async function chooseMode(ask: Prompter, canSkip: boolean): Promise<SetupMode | "skip"> {
  return ask.select<SetupMode | "skip">("How much do you want to set up?", [
    { value: "full", label: "Full setup", hint: "sign-in, models and roles, memory, steer, Telegram, scheduler" },
    { value: "minimal", label: "Minimal setup", hint: "sign-in, default model, memory writer" },
    ...(canSkip ? [{ value: "skip" as const, label: "Skip for now", hint: "run `zeta setup` any time" }] : []),
  ]);
}

/**
 * `zeta setup`, and the first launch. Returns false when the owner skipped or cancelled.
 * The settings are in ~/.zeta after it; the running App takes them.
 */
export async function setupCommand(app: App, o: { mode?: SetupMode; sections?: readonly SetupSection[]; firstRun?: boolean } = {}): Promise<boolean> {
  const ask = terminalPrompter();
  try {
    if (o.firstRun) ask.say("Welcome to Zeta. Nothing is set up yet.", "info");
    const mode = o.sections ?? o.mode ?? (await chooseMode(ask, Boolean(o.firstRun)));
    if (mode === "skip") {
      saveConfig({}); // The file exists now, so the next launch does not ask again.
      ask.say("Skipped. Run `zeta setup` when you want to set up.");
      return false;
    }

    const lines = await runSetup(mode, {
      ask,
      provider: app.models.provider,
      providers: app.models.providers,
      config: loadConfig(),
      keys: loadKeys(),
      setRole: (role, value, provider, effort) => app.models.setRole(role, value, provider, effort),
      clearRole: (role) => app.models.clearRole(role),
      saveConfig,
      saveKey,
      checkTelegram: (token) => checkTelegram(token),
    });
    const config = loadConfig();
    app.applyConfig(config);
    app.inbox.useSteer(config.steer ?? true);

    ask.say("");
    ask.say("Setup done:", "ok");
    for (const line of lines) ask.say(`  ${line}`);
    if (config.telegram && loadKeys().telegram) ask.say("  start the daemon with `zeta daemon`");
    ask.say("");
    return true;
  } catch (e) {
    if (e instanceof Cancelled) {
      ask.say("Setup cancelled. What you saved before stays. Run `zeta setup` to go on.", "warn");
      return false;
    }
    throw e;
  }
}
