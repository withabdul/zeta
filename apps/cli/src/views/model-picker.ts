import { emitKeypressEvents } from "node:readline";
import { safeKeys, type Key } from "../input/editor";
import { catalogId, type Catalog, type CatalogModel, type Price } from "@zeta/config";
import {
  closestEffort,
  effortKey,
  ROLE_INFO,
  ROLES,
  type Effort,
  type ModelRole,
  type Provider,
  type ProviderModel,
  type ProviderState,
} from "../providers/providers";
import { saveKey } from "@zeta/config";
import { paint, type Role } from "../ui/theme";

// Full-screen /model picker: provider | model | info. Raw stdin on the alternate screen, no TUI library (RAM, 00).

export interface Choice {
  role: ModelRole;
  provider: string;
  model: string;
  /** Undefined = the model default. */
  effort?: Effort;
}

export type Load = { kind: "loading" } | { kind: "error"; text: string } | ProviderState;

export interface ProviderRow {
  id: string;
  name: string;
  keyEnv: string;
  keyUrl: string;
}

export interface PickerState {
  providers: ProviderRow[];
  loads: Record<string, Load>;
  catalog?: Catalog;
  /** The role that Enter sets. r and Shift+Tab move to the next role. */
  role: ModelRole;
  /** The model of each role. A missing role uses the default model. */
  roles: Partial<Record<ModelRole, Current>>;
  /** The provider, model and effort of the selected role. Undefined model = the provider default. */
  current: Current & { unset?: boolean };
  /** Effort per model while the picker is open, keyed by effortKey(). Starts from the saved ones. */
  efforts: Record<string, Effort | undefined>;
  p: number;
  m: number;
  focus: "provider" | "model";
  /** The owner opened the key form with k. A provider without a key always shows it. */
  editing: boolean;
  keyText: string;
  showKey: boolean;
  keyStatus?: { kind: "checking" } | { kind: "error"; text: string };
}

export type PickerEvent =
  | { type: "key"; str?: string; key: Key }
  | { type: "loaded"; provider: string; load: Load }
  | { type: "catalog"; catalog: Catalog }
  | { type: "keyChecked"; provider: string; error?: string };

export type Effect =
  | { kind: "load"; provider: string }
  | { kind: "checkKey"; provider: string; key: string }
  | { kind: "pick"; choice: Choice }
  | { kind: "cancel" };

export interface Current {
  provider: string;
  model?: string;
  effort?: Effort;
}

/** The current model of a role; an unset role shows the default role's provider and no mark. */
function currentOf(roles: PickerState["roles"], role: ModelRole): PickerState["current"] {
  const own = roles[role];
  if (own) return own;
  return { provider: roles.default?.provider ?? "", unset: true };
}

export function initialPicker(
  providers: ProviderRow[],
  current: Current,
  efforts: PickerState["efforts"] = {},
  roles: Partial<Record<ModelRole, Current>> = {},
  role: ModelRole = "default",
): PickerState {
  const all = { ...roles, default: current };
  const now = currentOf(all, role);
  const p = Math.max(0, providers.findIndex((x) => x.id === now.provider));
  const id = providers[p]?.id ?? "";
  return { providers, loads: { [id]: { kind: "loading" } }, role, roles: all, current: now, efforts, p, m: 0, focus: "model", editing: false, keyText: "", showKey: false };
}

const row = (s: PickerState) => s.providers[s.p]!;
const load = (s: PickerState): Load | undefined => s.loads[row(s).id];
const modelsOf = (l: Load | undefined): ProviderModel[] => (l?.kind === "ready" ? l.models : []);
const isCurrent = (s: PickerState, provider: string, m: ProviderModel) =>
  !s.current.unset &&
  provider === s.current.provider &&
  (s.current.model === undefined ? m.value === "default" : m.value === s.current.model || m.id === s.current.model);

/** The effort the model will run with: the saved one moved to a level the model supports. */
export function effortOf(s: PickerState, m: ProviderModel): Effort | undefined {
  const wanted = s.efforts[effortKey(row(s).id, m.value)];
  return wanted && closestEffort(wanted, m.effort ?? []);
}

const pick = (s: PickerState, m: ProviderModel): Effect => ({
  kind: "pick",
  choice: { role: s.role, provider: row(s).id, model: m.value, effort: effortOf(s, m) },
});

/** Selects the next role; the cursor goes to that role's model. */
function nextRole(s: PickerState): { state: PickerState; effect?: Effect } {
  const role = ROLES[(ROLES.indexOf(s.role) + 1) % ROLES.length]!;
  const current = currentOf(s.roles, role);
  const p = s.providers.findIndex((x) => x.id === current.provider);
  const next = { ...s, role, current };
  return p < 0 || p === s.p ? { state: placeModel(next) } : selectProvider(next, p);
}

/** One step through default and the model's levels, stopping at the ends. */
function stepEffort(s: PickerState, m: ProviderModel, step: number): PickerState {
  const options: (Effort | undefined)[] = [undefined, ...(m.effort ?? [])];
  const i = Math.min(options.length - 1, Math.max(0, options.indexOf(effortOf(s, m)) + step));
  return { ...s, efforts: { ...s.efforts, [effortKey(row(s).id, m.value)]: options[i] } };
}

export const formOpen = (s: PickerState) => s.focus === "model" && (s.editing || load(s)?.kind === "no-key");

/** Cursor on the current model of the selected provider, else the first one. */
function placeModel(s: PickerState): PickerState {
  const id = row(s).id;
  return { ...s, m: Math.max(0, modelsOf(load(s)).findIndex((m) => isCurrent(s, id, m))) };
}

const clearForm = (s: PickerState): PickerState => ({ ...s, editing: false, keyText: "", showKey: false, keyStatus: undefined });

function selectProvider(s: PickerState, p: number): { state: PickerState; effect?: Effect } {
  const next = clearForm({ ...s, p });
  const id = row(next).id;
  if (next.loads[id]) return { state: placeModel(next) };
  return { state: { ...next, m: 0, loads: { ...next.loads, [id]: { kind: "loading" } } }, effect: { kind: "load", provider: id } };
}

export function reducePicker(s: PickerState, ev: PickerEvent): { state: PickerState; effect?: Effect } {
  switch (ev.type) {
    case "catalog":
      return { state: { ...s, catalog: ev.catalog } };
    case "loaded": {
      const next = { ...s, loads: { ...s.loads, [ev.provider]: ev.load } };
      return { state: ev.provider === row(s).id ? placeModel(next) : next };
    }
    case "keyChecked":
      if (ev.error) return { state: { ...s, keyStatus: { kind: "error", text: ev.error } } };
      return {
        state: { ...clearForm(s), loads: { ...s.loads, [ev.provider]: { kind: "loading" } } },
        effect: { kind: "load", provider: ev.provider },
      };
    case "key":
      return onKey(s, ev.str, ev.key);
  }
}

function onKey(s: PickerState, str: string | undefined, key: Key): { state: PickerState; effect?: Effect } {
  if (key.ctrl && key.name === "c") return { state: s, effect: { kind: "cancel" } };
  const n = s.providers.length;

  if (formOpen(s)) {
    if (key.name === "escape") return { state: s.editing ? clearForm(s) : { ...clearForm(s), focus: "provider" } };
    if (s.keyStatus?.kind === "checking") return { state: s };
    const text = s.keyText;
    if (key.name === "return" || key.name === "enter") {
      const k = text.trim();
      return k ? { state: { ...s, keyStatus: { kind: "checking" } }, effect: { kind: "checkKey", provider: row(s).id, key: k } } : { state: s };
    }
    if (key.name === "left" && !text) return { state: { ...clearForm(s), focus: "provider" } };
    if (key.name === "backspace") return { state: { ...s, keyText: text.slice(0, -1), keyStatus: undefined } };
    if (key.ctrl && key.name === "u") return { state: { ...s, keyText: "", keyStatus: undefined } };
    if (key.ctrl && key.name === "r") return { state: { ...s, showKey: !s.showKey } };
    if (str && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/.test(str)) return { state: { ...s, keyText: text + str.trim(), keyStatus: undefined } };
    return { state: s };
  }

  if (key.name === "escape" || key.name === "q") return { state: s, effect: { kind: "cancel" } };
  if (key.name === "k") return { state: { ...s, focus: "model", editing: true } };
  if (key.name === "r" || (key.name === "tab" && key.shift)) return nextRole(s);

  if (key.name === "tab") return { state: { ...s, focus: s.focus === "provider" ? "model" : "provider" } };

  if (s.focus === "provider") {
    switch (key.name) {
      case "up":
        return selectProvider(s, (s.p - 1 + n) % n);
      case "down":
        return selectProvider(s, (s.p + 1) % n);
      case "right":
      case "return":
      case "enter":
        return { state: { ...s, focus: "model" } };
    }
    return { state: s };
  }

  const l = load(s);
  const models = modelsOf(l);
  const cur = models[s.m];
  switch (key.name) {
    case "left":
    case "right":
      // Left/right change the effort; without effort levels, left goes back.
      if (cur?.effort?.length) return { state: stepEffort(s, cur, key.name === "left" ? -1 : 1) };
      return { state: key.name === "left" ? { ...s, focus: "provider" } : s };
    case "up":
    case "down": {
      if (!models.length) return { state: s };
      const step = key.name === "up" ? -1 : 1;
      return { state: { ...s, m: (s.m + step + models.length) % models.length } };
    }
    case "return":
    case "enter": {
      if (l?.kind === "error") return { state: { ...s, loads: { ...s.loads, [row(s).id]: { kind: "loading" } } }, effect: { kind: "load", provider: row(s).id } };
      return cur ? { state: s, effect: pick(s, cur) } : { state: s };
    }
  }
  // A number key picks that row.
  const digit = Number(key.sequence);
  if (Number.isInteger(digit) && digit >= 1 && digit <= Math.min(9, models.length)) {
    return { state: { ...s, m: digit - 1 }, effect: pick(s, models[digit - 1]!) };
  }
  return { state: s };
}

// ── Render ──────────────────────────────────────────────────────────────

interface Seg {
  t: string;
  s?: Role;
}

/** One row of a panel: text, an optional tail in its own color (a mark or a value), and the selection bar. Parts replace both. */
interface Cell {
  t: string;
  s?: Role;
  tail?: Seg;
  parts?: Seg[];
  bar?: boolean;
}

function paintCell(c: Cell | undefined, w: number): string {
  if (w <= 0) return "";
  let segs: Seg[] = c?.parts ? [{ t: " " }, ...c.parts] : [{ t: ` ${c?.t ?? ""}`, s: c?.s }, ...(c?.tail ? [c.tail] : [])];
  const length = (xs: Seg[]) => xs.reduce((n, x) => n + x.t.length, 0);
  if (length(segs) > w) {
    // Keep a short tail (a mark or a value) whole; cut the text before it.
    const tail = !c?.parts && c?.tail && c.tail.t.length < w ? segs.pop() : undefined;
    let room = w - (tail?.t.length ?? 0);
    const cut: Seg[] = [];
    for (const x of segs) {
      if (room <= 0) break;
      cut.push(x.t.length > room ? { ...x, t: `${x.t.slice(0, room - 1)}…` } : x);
      room -= x.t.length;
    }
    segs = tail ? [...cut, tail] : cut;
  }
  const base = c?.bar ? "bar" : undefined;
  const pad = " ".repeat(Math.max(0, w - length(segs)));
  return segs.map((x) => paint(x.t, base, x.s)).join("") + (pad ? paint(pad, base) : "");
}

/** "◂ default low [high] max ▸" with the selected level on a bar. */
function effortCell(selected: Effort | undefined, levels: Effort[]): Cell {
  const parts: Seg[] = [{ t: "◂", s: "muted" }];
  for (const e of [undefined, ...levels]) parts.push(e === selected ? { t: ` ${e ?? "default"} `, s: "bar" } : { t: ` ${e ?? "default"} `, s: "muted" });
  parts.push({ t: "▸", s: "muted" });
  return { t: "", parts };
}

export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

export function tokens(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${+(n / 1000).toFixed(1)}K`;
  return String(n);
}

export function usd(n: number): string {
  const cents = n * 100;
  return `$${Math.abs(cents - Math.round(cents)) < 1e-9 ? n.toFixed(2) : String(n)}`;
}

/** Only the rows from first that fit in height, so that sel stays visible. */
function scroll<T>(items: T[], sel: number, height: number): { first: number; shown: T[] } {
  const first = Math.min(Math.max(0, sel - height + 1), Math.max(0, items.length - height));
  return { first, shown: items.slice(first, first + height) };
}

const muted = (t: string): Cell => ({ t, s: "muted" });
const field = (name: string, value: string, s?: Role): Cell => ({ t: `  ${name.padEnd(12)}`, tail: { t: value, s } });

function providerCells(s: PickerState, height: number): Cell[] {
  const on = s.focus === "provider";
  const { first, shown } = scroll(s.providers, s.p, height);
  return shown.map((x, i) => {
    const sel = first + i === s.p;
    const l = s.loads[x.id];
    const tail: Cell["tail"] =
      x.id === s.current.provider && !s.current.unset
        ? { t: " ●", s: "ok" }
        : l?.kind === "no-key"
          ? { t: " ✗", s: "err" }
          : l?.kind === "loading"
            ? { t: " …", s: "muted" }
            : undefined;
    return { t: `${sel ? "▸" : " "} ${x.name}`, tail, bar: sel && on, s: sel && !on ? "selDim" : undefined };
  });
}

function formCells(s: PickerState, width: number): Cell[] {
  const r = row(s);
  const box = Math.max(8, width - 1);
  const inner = box - 4;
  const shown = (s.showKey ? s.keyText : "•".repeat(s.keyText.length)) + "▏";
  const status: Cell =
    s.keyStatus?.kind === "checking"
      ? { t: "checking key…", s: "accent" }
      : s.keyStatus?.kind === "error"
        ? { t: `✗ ${s.keyStatus.text}`, s: "err" }
        : muted("Enter save · Esc cancel");
  return [
    s.editing ? { t: `API key for ${r.name}`, s: "section" } : { t: `✗ No API key for ${r.name}`, s: "err" },
    { t: "" },
    { t: "API key" },
    { t: `┌${"─".repeat(box - 2)}┐`, s: "accent" },
    { t: "│ ", s: "accent", tail: { t: `${shown.slice(-inner).padEnd(inner)} │`, s: "accent" } },
    { t: `└${"─".repeat(box - 2)}┘`, s: "accent" },
    { t: "" },
    status,
  ];
}

function modelCells(s: PickerState, width: number, height: number): Cell[] {
  if (formOpen(s)) return formCells(s, width);
  const l = load(s);
  if (!l || l.kind === "loading") return [{ t: "loading models…", s: "accent" }];
  if (l.kind === "error") return [{ t: `✗ ${l.text}`, s: "err" }, { t: "" }, muted("Enter to try again")];
  if (l.kind === "no-key") return [{ t: `✗ No API key for ${row(s).name}`, s: "err" }, { t: "" }, muted("→ to add a key")];
  const on = s.focus === "model";
  const { first, shown } = scroll(l.models, s.m, height);
  return shown.map((m, i) => {
    const sel = first + i === s.m;
    const tail: Cell["tail"] = isCurrent(s, row(s).id, m) ? { t: " ✓", s: "ok" } : undefined;
    return { t: `${sel ? "▸" : " "} ${m.label}`, tail, bar: sel && on, s: sel && !on ? "selDim" : undefined };
  });
}

function priceCells(p: Price, s: Role = "price"): Cell[] {
  const line = (name: string, v?: number): Cell[] => (v === undefined ? [] : [field(name, usd(v), s)]);
  return [...line("Input", p.input), ...line("Output", p.output), ...line("Cache write", p.cacheWrite), ...line("Cache read", p.cacheRead)];
}

function infoCells(s: PickerState, width: number): Cell[] {
  const r = row(s);
  const l = load(s);
  if (formOpen(s)) {
    return [
      { t: "Get a key at:" },
      { t: r.keyUrl, s: "accent" },
      { t: "" },
      { t: "The key is stored in:" },
      { t: "~/.zeta/secrets/keys.json", s: "price" },
      { t: "" },
      ...wrap(`${r.keyEnv} in the environment wins over the stored key.`, width).map(muted),
      { t: "" },
      ...wrap("The agent cannot read this file (protected path).", width).map(muted),
    ];
  }
  const m = modelsOf(l)[s.m];
  if (s.focus === "provider" || !m) {
    const sign: Cell["tail"] =
      l?.kind === "ready"
        ? { t: l.auth, s: "ok" }
        : l?.kind === "no-key"
          ? { t: "no key", s: "err" }
          : l?.kind === "error"
            ? { t: "error", s: "err" }
            : { t: "…", s: "muted" };
    return [
      { t: r.name, s: "title" },
      { t: "" },
      { t: "Sign-in     ", tail: sign },
      ...(l?.kind === "ready" ? [{ t: "Models      ", tail: { t: String(l.models.length), s: "accent" as const } }] : []),
      { t: "Key env     ", tail: { t: r.keyEnv, s: "price" } },
      { t: "" },
      muted("k = add or change the key"),
    ];
  }

  const cells: Cell[] = [{ t: m.label, s: "title" }, muted(m.id)];
  if (m.effort?.length) cells.push({ t: "" }, { t: "Effort", s: "section", tail: { t: "  ←/→", s: "muted" } }, effortCell(effortOf(s, m), m.effort));
  if (m.description) cells.push({ t: "" }, ...wrap(m.description, width).map((t) => ({ t })));
  const data: CatalogModel | undefined = s.catalog?.[catalogId(r.id)]?.models[m.id];
  if (!s.catalog) cells.push({ t: "" }, { t: "loading models.dev data…", s: "accent" });
  else if (!data) cells.push({ t: "" }, ...wrap(`No models.dev data for ${m.id}.`, width).map(muted));
  else {
    if (data.context || data.output) {
      cells.push({ t: "" }, { t: "Context", s: "section" });
      if (data.context) cells.push(field("Window", `${tokens(data.context)} tokens`, "accent"));
      if (data.output) cells.push(field("Max output", `${tokens(data.output)} tokens`, "accent"));
    }
    if (data.cost) {
      cells.push({ t: "" }, { t: "Pricing (per 1M tokens)", s: "section" }, ...priceCells(data.cost));
      for (const t of data.tiers ?? []) cells.push(muted(`  Above ${tokens(t.above)} context:`), ...priceCells(t, "muted"));
    }
  }
  const supports: Cell[] = [];
  const yes = (v: boolean, word = "yes"): Cell["tail"] => (v ? { t: word, s: "ok" } : { t: "no", s: "muted" });
  if (m.thinking !== undefined) supports.push({ ...field("Thinking", ""), tail: yes(m.thinking, "adaptive") });
  if (m.fast !== undefined) supports.push({ ...field("Fast mode", ""), tail: yes(m.fast) });
  if (supports.length) cells.push({ t: "" }, { t: "Supports", s: "section" }, ...supports);
  return cells;
}

function footer(s: PickerState): string {
  if (formOpen(s)) return "type or paste the key · Ctrl+R show/hide · Enter save · Esc back";
  if (s.focus === "provider") return "↑/↓ move · →/Enter/Tab open · r role · k key · Esc cancel";
  return "↑/↓ model · ←/→ effort · Enter select · Tab provider · r role · k key · Esc cancel";
}

/** "Role  [default]  smol   the main agent · now: anthropic / opus" */
function roleCell(s: PickerState): Cell {
  const parts: Seg[] = [{ t: "Role ", s: "muted" }];
  for (const r of ROLES) parts.push(r === s.role ? { t: ` ${r} `, s: "bar" } : { t: ` ${r} `, s: "muted" });
  const effort = s.current.effort ? ` · effort ${s.current.effort}` : "";
  const now = s.current.unset ? "uses the default model" : `now: ${s.current.provider} / ${s.current.model ?? "default"}${effort}`;
  parts.push({ t: `  ${ROLE_INFO[s.role]} · `, s: "muted" }, { t: now, s: "accent" });
  return { t: "", parts };
}

/** One-line summary for a narrow screen. */
function summary(s: PickerState): Cell {
  const m = modelsOf(load(s))[s.m];
  const data = m && s.catalog?.[catalogId(row(s).id)]?.models[m.id];
  if (s.focus === "provider" || formOpen(s) || !m) return muted(`${row(s).name} · key env ${row(s).keyEnv}`);
  const effort = m.effort?.length ? `effort ${effortOf(s, m) ?? "default"}` : undefined;
  if (!data) return muted([m.id, effort].filter(Boolean).join(" · "));
  const parts = [effort, data.context && `${tokens(data.context)} ctx`, data.cost?.input !== undefined && `in ${usd(data.cost.input)}`, data.cost?.output !== undefined && `out ${usd(data.cost.output)}`];
  return { t: parts.filter(Boolean).join(" · "), s: "price" };
}

export const WIDE = 90;

export function pickerLines(s: PickerState, columns: number, rows: number): string[] {
  const W = Math.max(40, columns - 1);
  const b = (t: string) => paint(t, "border");
  const top = (title: string) => `${b("┌─ ")}${paint(title, "title")}${b(` ${"─".repeat(Math.max(0, W - title.length - 5))}┐`)}`;
  const line = (cells: string[]) => `${b("│")}${cells.join(b("│"))}${b("│")}`;
  const rule = (l: string, m: string, r: string, ws: number[]) => b(`${l}${ws.map((w) => "─".repeat(w)).join(m)}${r}`);
  const foot = line([paintCell(muted(footer(s)), W - 2)]);

  if (columns < WIDE) {
    const H = Math.max(3, rows - 5);
    const m = modelsOf(load(s))[s.m];
    const crumb = `${s.role} · ${s.focus === "provider" ? "Select a provider" : `${row(s).name}${m && !formOpen(s) ? ` › ${m.label}` : ""}`}`;
    const body = s.focus === "provider" ? providerCells(s, H) : modelCells(s, W - 3, H);
    return [
      top(crumb),
      ...Array.from({ length: H }, (_, i) => line([paintCell(body[i], W - 2)])),
      rule("├", "", "┤", [W - 2]),
      line([paintCell(summary(s), W - 2)]),
      foot,
      rule("└", "", "┘", [W - 2]),
    ];
  }

  const H = Math.max(3, rows - 7);
  const w1 = 20;
  const w2 = 30;
  const w3 = W - w1 - w2 - 4;
  const heads: Cell[] = [
    { t: "PROVIDER", s: s.focus === "provider" ? "head" : "headDim" },
    { t: "MODEL", s: s.focus === "model" ? "head" : "headDim" },
    { t: "INFO", s: "headDim" },
  ];
  const cols = [providerCells(s, H), modelCells(s, w2 - 2, H), infoCells(s, w3 - 2)];
  return [
    top("Select a model"),
    line([paintCell(roleCell(s), W - 2)]),
    rule("├", "┬", "┤", [w1, w2, w3]),
    line([paintCell(heads[0], w1), paintCell(heads[1], w2), paintCell(heads[2], w3)]),
    ...Array.from({ length: H }, (_, i) => line([paintCell(cols[0]![i], w1), paintCell(cols[1]![i], w2), paintCell(cols[2]![i], w3)])),
    rule("├", "┴", "┤", [w1, w2, w3]),
    foot,
    rule("└", "", "┘", [W - 2]),
  ];
}

const ESC = "\x1b[";

// ── Terminal ────────────────────────────────────────────────────────────

/** Opens the picker full screen. Resolves the choice, or null on cancel. */
export function openModelPicker(o: {
  providers: Provider[];
  current: Current;
  efforts: PickerState["efforts"];
  roles?: Partial<Record<ModelRole, Current>>;
  role?: ModelRole;
  catalog: Promise<Catalog>;
}): Promise<Choice | null> {
  const stdin = process.stdin;
  const out = process.stdout;
  if (!stdin.isTTY || o.providers.length === 0) return Promise.resolve(null);
  emitKeypressEvents(stdin);
  const byId = new Map(o.providers.map((p) => [p.id, p]));

  return new Promise((done) => {
    let state = initialPicker(o.providers, o.current, o.efforts, o.roles, o.role);
    let closed = false;

    const render = () => {
      if (closed) return;
      const lines = pickerLines(state, out.columns || 80, out.rows || 24);
      out.write(`${ESC}H${ESC}2J${lines.join("\r\n")}`);
    };
    const finish = (result: Choice | null) => {
      closed = true;
      stdin.off("keypress", onKey);
      out.off("resize", render);
      out.write(`${ESC}?25h${ESC}?1049l`);
      // Raw mode stays on until Zeta stops (editor.ts).
      stdin.pause();
      done(result);
    };
    const run = (effect: Effect | undefined) => {
      if (!effect) return;
      if (effect.kind === "pick") return finish(effect.choice);
      if (effect.kind === "cancel") return finish(null);
      const provider = byId.get(effect.provider)!;
      if (effect.kind === "load") {
        provider.load().then(
          (load) => dispatch({ type: "loaded", provider: provider.id, load }),
          (e) => dispatch({ type: "loaded", provider: provider.id, load: { kind: "error", text: e instanceof Error ? e.message : String(e) } }),
        );
        return;
      }
      void provider.checkKey(effect.key).then((error) => {
        if (!error) {
          saveKey(provider.id, effect.key);
          provider.setKey(effect.key);
        }
        dispatch({ type: "keyChecked", provider: provider.id, error });
      });
    };
    function dispatch(ev: PickerEvent) {
      if (closed) return;
      const r = reducePicker(state, ev);
      state = r.state;
      run(r.effect);
      render();
    }
    const onKey = safeKeys((str: string | undefined, key: Key | undefined) => dispatch({ type: "key", str, key: key ?? { sequence: str } }));

    out.write(`${ESC}?1049h${ESC}?25l`);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("keypress", onKey);
    out.on("resize", render);
    render();
    run({ kind: "load", provider: state.providers[state.p]!.id });
    o.catalog.then((catalog) => dispatch({ type: "catalog", catalog }));
  });
}
