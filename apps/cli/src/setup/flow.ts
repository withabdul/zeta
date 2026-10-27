import type { CliConfig } from "@zeta/config";
import { effortKey, isEffort, ROLE_INFO, type Effort, type ModelRole, type Provider, type ProviderModel, type ProviderState } from "../providers/providers";
import type { Option, Prompter } from "./prompter";

// The questions of `zeta setup`. Minimal: sign-in, default model, memory writer. Full adds model roles, steer, Telegram and the scheduler.

export type SetupMode = "minimal" | "full";

export type TelegramCheck = { username: string } | { error: string };

export interface SetupDeps {
  ask: Prompter;
  /** The provider of the default model now. The provider step can choose another one of providers. */
  provider: Provider;
  providers?: Provider[];
  /** The settings now, for the first choice of each question. */
  config: CliConfig;
  keys: Record<string, string>;
  setRole(role: ModelRole, value: string, provider: string, effort: Effort | undefined): void;
  clearRole(role: Exclude<ModelRole, "default">): void;
  saveConfig(change: CliConfig): void;
  saveKey(provider: string, key: string | undefined): void;
  checkTelegram(token: string): Promise<TelegramCheck>;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const time = (v: string) => (TIME.test(v) ? undefined : "use HH:MM, for example 22:00");
const whole = (min: number) => (v: string) => (/^\d+$/.test(v) && Number(v) >= min ? undefined : `a whole number, ${min} or more`);
const userId = (v: string) => (/^[1-9]\d*$/.test(v) ? undefined : "a Telegram user ID is a number, for example 123456789");
const parseIds = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);
const idList = (v: string) => (parseIds(v).every((s) => userId(s) === undefined) ? undefined : "IDs are numbers, separated by commas");
const groupList = (v: string) => (parseIds(v).every((s) => /^-[1-9]\d*$/.test(s)) ? undefined : "group chat IDs are negative numbers, for example -1001234567890, separated by commas");

/** The parts of the setup, in the order they run. `zeta setup <section>` runs one. */
export const SECTIONS = ["provider", "model", "roles", "memory", "steer", "gateway", "scheduler"] as const;
export type SetupSection = (typeof SECTIONS)[number];

export const SECTION_INFO: Record<SetupSection, string> = {
  provider: "sign-in: API key or login",
  model: "default model and its effort",
  roles: "model of the smol role",
  memory: "memory writer on or off",
  steer: "steer or queue while the agent works",
  gateway: "Telegram channel of the daemon",
  scheduler: "quiet hours, message limit, digest, heartbeat",
};

export const MODE_SECTIONS: Record<SetupMode, readonly SetupSection[]> = {
  minimal: ["provider", "model", "memory"],
  full: SECTIONS,
};

/** Other names that the CLI takes for a section. */
export const SECTION_ALIASES: Record<string, SetupSection> = { telegram: "gateway" };

/** Runs a mode or some sections, always in the order of SECTIONS. Returns the lines for the summary. */
export async function runSetup(what: SetupMode | readonly SetupSection[], deps: SetupDeps): Promise<string[]> {
  // The provider step can change d.provider for the next steps.
  const d = { ...deps };
  const wanted = new Set(typeof what === "string" ? MODE_SECTIONS[what] : what);
  const out: string[] = [];
  let models: ProviderModel[] | undefined;
  /** The model list: from the provider step when it ran, else a quiet load. */
  const modelList = async () => (models ??= await d.provider.load().then((s) => (s.kind === "ready" ? s.models : []), () => []));

  for (const section of SECTIONS.filter((s) => wanted.has(s))) {
    switch (section) {
      case "provider":
        models = await stepProvider(d, out);
        break;
      case "model":
        await stepModel(d, await modelList(), out);
        break;
      case "roles":
        await stepRoles(d, await modelList(), out);
        break;
      case "memory":
        await stepMemory(d, out);
        break;
      case "steer":
        await stepSteer(d, out);
        break;
      case "gateway":
        await stepTelegram(d, out);
        break;
      case "scheduler":
        await stepScheduler(d, out);
        break;
    }
  }
  return out;
}

async function stepProvider(d: SetupDeps, out: string[]): Promise<ProviderModel[]> {
  const { ask } = d;
  if (d.providers && d.providers.length > 1) {
    const options = d.providers.map((p) => ({ value: p, label: p.name }));
    d.provider = await ask.select("Model provider", options, Math.max(0, d.providers.indexOf(d.provider)));
  }
  const provider = d.provider;
  const load = (): Promise<ProviderState> => provider.load().catch((): ProviderState => ({ kind: "no-key" }));
  const modelsOf = (s: ProviderState) => (s.kind === "ready" ? s.models : []);
  const state = await load();

  if (state.kind === "ready") {
    const replace = await ask.select(`${provider.name} is ready (${state.auth})`, [
      { value: false, label: "Keep it" },
      { value: true, label: "Enter an API key instead" },
    ]);
    if (!replace) {
      out.push(`${provider.name}: ${state.auth}`);
      return state.models;
    }
  } else ask.say(`${provider.name} has no sign-in yet.`, "warn");

  ask.say(`Get a key at ${provider.keyUrl}. Zeta stores it in ~/.zeta/secrets/keys.json; the agent cannot read that file.`);
  for (;;) {
    const key = await ask.text(`${provider.name} API key`, { secret: true, hint: "empty = skip" });
    if (!key) break;
    const error = await provider.checkKey(key);
    if (error) {
      ask.say(error, "err");
      continue;
    }
    d.saveKey(provider.id, key);
    provider.setKey(key);
    out.push(`${provider.name}: stored key`);
    return modelsOf(await load());
  }
  out.push(state.kind === "ready" ? `${provider.name}: ${state.auth}` : `${provider.name}: no sign-in yet (run zeta setup again, or /model)`);
  return modelsOf(state);
}

/** The model of a role, and its effort. Undefined = "same as the default model", only when `same` is set. */
async function chooseModel(
  d: SetupDeps,
  models: ProviderModel[],
  question: string,
  current: string | undefined,
  same: boolean,
): Promise<{ model: ProviderModel; effort?: Effort } | undefined> {
  const options: Option<ProviderModel | undefined>[] = [
    ...(same ? [{ value: undefined, label: "Same as the default model" }] : []),
    ...models.map((m) => ({ value: m, label: m.label, hint: m.description })),
  ];
  const at = options.findIndex((o) => o.value && (o.value.value === (current ?? "default") || o.value.id === current));
  const model = await d.ask.select(question, options, at);
  if (!model) return undefined;
  if (!model.effort?.length) return { model };

  const saved = d.config.efforts?.[effortKey(d.provider.id, model.value)];
  const levels: Option<Effort | undefined>[] = [{ value: undefined, label: "default" }, ...model.effort.map((e) => ({ value: e, label: e }))];
  const effort = await d.ask.select(`Effort of ${model.label}`, levels, levels.findIndex((l) => l.value === (saved && isEffort(saved) ? saved : undefined)));
  return { model, effort };
}

const describe = (c: { model: ProviderModel; effort?: Effort }) => `${c.model.label}${c.effort ? ` · effort ${c.effort}` : ""}`;

async function stepModel(d: SetupDeps, models: ProviderModel[], out: string[]) {
  if (!models.length) {
    d.ask.say("No model list without a sign-in, so the model stays as it is. Run `zeta setup provider` first.", "warn");
    return;
  }
  const pick = await chooseModel(d, models, "Default model (the main agent)", d.config.model, false);
  if (!pick) return;
  d.setRole("default", pick.model.value, d.provider.id, pick.effort);
  out.push(`default model: ${describe(pick)}`);
}

async function stepRoles(d: SetupDeps, models: ProviderModel[], out: string[]) {
  if (!models.length) {
    d.ask.say("No model list without a sign-in, so the roles stay as they are. Run `zeta setup provider` first.", "warn");
    return;
  }
  for (const role of ["smol"] as const) {
    const own = d.config.roles?.[role];
    const pick = await chooseModel(d, models, `${role} model (${ROLE_INFO[role]})`, own?.model, true);
    if (pick) {
      d.setRole(role, pick.model.value, d.provider.id, pick.effort);
      out.push(`${role} model: ${describe(pick)}`);
    } else {
      if (own) d.clearRole(role);
      out.push(`${role} model: same as the default model`);
    }
  }
}

async function stepMemory(d: SetupDeps, out: string[]) {
  const on = await d.ask.confirm("Run the memory writer after each turn? (one small model call per turn)", d.config.memoryAuto ?? false);
  d.saveConfig({ memoryAuto: on });
  out.push(`memory writer: ${on ? "on" : "off"}`);
}

async function stepSteer(d: SetupDeps, out: string[]) {
  const on = await d.ask.confirm("Steer: a message typed while the agent works goes in after its next tool call?", d.config.steer ?? true);
  d.saveConfig({ steer: on });
  out.push(`steer: ${on ? "on" : "off (Enter queues)"}`);
}

async function stepTelegram(d: SetupDeps, out: string[]) {
  const { ask } = d;
  const now = d.config.telegram;
  if (!(await ask.confirm("Set up the Telegram channel for the daemon?", Boolean(now)))) return;

  let token = d.keys.telegram;
  if (token && !(await ask.select("A bot token is stored", [{ value: false, label: "Keep it" }, { value: true, label: "Enter a new token" }]))) {
    out.push("telegram: bot token kept");
  } else {
    ask.say("Create a bot with @BotFather on Telegram and copy its token. Zeta stores it in ~/.zeta/secrets/keys.json.");
    token = undefined;
    for (;;) {
      const text = await ask.text("Bot token", { secret: true, hint: "empty = skip Telegram" });
      if (!text) return void out.push("telegram: skipped");
      const check = await d.checkTelegram(text);
      if ("error" in check) {
        ask.say(check.error, "err");
        continue;
      }
      ask.say(`bot @${check.username}`, "ok");
      token = text;
      break;
    }
    d.saveKey("telegram", token);
  }

  const owner = Number(await ask.text("Your Telegram user ID", { initial: now?.owner ? String(now.owner) : "", hint: "send /start to @userinfobot to see it", validate: userId }));
  const allow = parseIds(await ask.text("User IDs of allowed senders", { initial: now?.allow?.join(", ") ?? "", hint: "comma separated, empty = none", validate: idList })).map(Number);
  const groups = parseIds(
    await ask.text("Chat IDs of groups where Zeta answers", {
      initial: now?.groups?.join(", ") ?? "",
      hint: "comma separated, empty = private chats only. Zeta answers a mention or a reply; other members can read the replies",
      validate: groupList,
    }),
  ).map(Number);
  const cwd = await ask.text("Work folder of Telegram sessions", { initial: now?.cwd ?? "", hint: "empty = the home folder" });
  d.saveConfig({ telegram: { owner, ...(allow.length ? { allow } : {}), ...(groups.length ? { groups } : {}), ...(cwd ? { cwd } : {}) } });
  out.push(`telegram: owner ${owner} · ${allow.length} allowed senders · ${groups.length} groups${cwd ? ` · folder ${cwd}` : ""}`);
}

async function stepScheduler(d: SetupDeps, out: string[]) {
  const { ask } = d;
  const now = d.config.scheduler;
  if (!(await ask.confirm("Change the scheduler defaults? (quiet hours, message limit, digest, heartbeat)", false))) return;

  const start = await ask.text("Quiet hours start", { initial: now?.quietHours?.start ?? "22:00", hint: "HH:MM, on the owner's clock", validate: time });
  const end = await ask.text("Quiet hours end", { initial: now?.quietHours?.end ?? "07:00", hint: "HH:MM", validate: time });
  const maxPerHour = Number(await ask.text("Most messages to you per hour", { initial: String(now?.maxPerHour ?? 4), validate: whole(1) }));
  const digestMinutes = Number(await ask.text("Longest wait of a notice in the digest, in minutes", { initial: String(now?.digestMinutes ?? 60), validate: whole(1) }));
  const heartbeatMinutes = Number(await ask.text("Minutes between heartbeats", { initial: String(now?.heartbeatMinutes ?? 30), hint: "0 = no heartbeat", validate: whole(0) }));
  d.saveConfig({ scheduler: { ...now, quietHours: { start, end }, maxPerHour, digestMinutes, heartbeatMinutes } });
  out.push(`scheduler: quiet ${start}–${end} · ${maxPerHour}/hour · digest ${digestMinutes} min · heartbeat ${heartbeatMinutes ? `${heartbeatMinutes} min` : "off"}`);
}
