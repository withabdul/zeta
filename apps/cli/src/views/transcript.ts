import { safeKeys } from "../input/editor";
import { short } from "../ui/format";
import { paint, stripAnsi } from "../ui/theme";
import { resultSummary, toolName, toolSummary, type ToolCall, type ToolLog } from "./tool-log";

// Ctrl+O: every tool call of the session with its full output, full screen. Keys and mouse, no TUI library (RAM, 00).

export interface TranscriptState {
  sel: number;
  /** Ids of the calls that show their input and output. */
  open: Set<string>;
  /** First body row on screen. */
  top: number;
  /** Stay at the bottom while new calls come in. */
  follow: boolean;
}

export type Input =
  | { kind: "key"; name: "up" | "down" | "pageup" | "pagedown" | "home" | "end" | "toggle" | "close" }
  | { kind: "click"; row: number }
  | { kind: "wheel"; step: number };

interface Row {
  text: string;
  call: number;
  head: boolean;
}

/** Plain text that is safe to print: no escape codes, no control characters except new lines. */
export function clean(text: string): string {
  return stripAnsi(text)
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/[\x00-\x09\x0b-\x1f\x7f]/g, "");
}

const wrap = (text: string, width: number) => Bun.wrapAnsi(text, Math.max(1, width), { hard: true, trim: false }).split("\n");

function inputLines(call: ToolCall): string[] {
  const input = call.input as Record<string, unknown> | undefined;
  if (call.name === "Bash" && typeof input?.command === "string") return clean(`$ ${input.command}`).split("\n");
  if (!input || typeof input !== "object") return [];
  return Object.entries(input).map(([k, v]) => `${k}: ${short(typeof v === "string" ? clean(v) : v, 300)}`);
}

function headText(call: ToolCall, selected: boolean, width: number): string {
  const mark = selected ? "▸ " : "  ";
  const dot = paint("●", call.output === undefined ? "warn" : call.error ? "err" : "ok");
  const name = toolName(call.name);
  const status = call.output === undefined ? "running…" : resultSummary(call);
  const room = Math.max(10, width - mark.length - name.length - status.length - 8);
  const line = `${paint(mark, "accent")}${dot} ${paint(name, selected ? "selDim" : "bold")}  ${toolSummary(call.name, call.input, room)}`;
  return `${line}  ${paint(`· ${status}`, call.error ? "err" : "muted")}`;
}

/** The body: a head row per call, and the input and output of the open calls. */
export function bodyRows(calls: ToolCall[], s: TranscriptState, cols: number): Row[] {
  const rows: Row[] = [];
  const width = Math.max(20, cols);
  const inner = width - 4;
  calls.forEach((call, i) => {
    rows.push({ text: headText(call, i === s.sel, width), call: i, head: true });
    if (!s.open.has(call.id)) return;
    const body = (lines: string[], role?: "muted" | "err") =>
      lines.flatMap((l) => wrap(l, inner)).forEach((l) => rows.push({ text: `    ${paint(l, role)}`, call: i, head: false }));
    body(inputLines(call), "muted");
    if (call.output === undefined) body(["running…"], "muted");
    else body(call.output ? clean(call.output).replace(/\n$/, "").split("\n") : ["(no output)"], call.error ? "err" : undefined);
    rows.push({ text: "", call: i, head: false });
  });
  return rows;
}

const bodyHeight = (rows: number) => Math.max(1, rows - 2);

/** Opens with the last call open and its head at the top of the screen. */
export function initialTranscript(calls: ToolCall[], cols: number, rows: number): TranscriptState {
  const last = calls.at(-1);
  const s: TranscriptState = { sel: Math.max(0, calls.length - 1), open: new Set(last ? [last.id] : []), top: 0, follow: false };
  const body = bodyRows(calls, s, cols);
  const head = body.findIndex((r) => r.head && r.call === s.sel);
  return clamp(s, body.length, rows, Math.max(0, head));
}

function clamp(s: TranscriptState, total: number, rows: number, top = s.top): TranscriptState {
  const max = Math.max(0, total - bodyHeight(rows));
  const t = Math.min(max, Math.max(0, top));
  return { ...s, top: t, follow: t === max };
}

export function reduceTranscript(prev: TranscriptState, input: Input, calls: ToolCall[], cols: number, rows: number): { state: TranscriptState; close?: boolean } {
  const H = bodyHeight(rows);
  // While it follows, the screen shows the bottom: start from there.
  const s = prev.follow ? clamp(prev, bodyRows(calls, prev, cols).length, rows, Infinity) : prev;
  const total = () => bodyRows(calls, s, cols).length;
  const toggle = (state: TranscriptState, i: number) => {
    const id = calls[i]?.id;
    if (!id) return state;
    const open = new Set(state.open);
    if (open.has(id)) open.delete(id);
    else open.add(id);
    return { ...state, sel: i, open };
  };
  /** Moves the screen so the head of the selected call shows. */
  const reveal = (state: TranscriptState) => {
    const body = bodyRows(calls, state, cols);
    const head = body.findIndex((r) => r.head && r.call === state.sel);
    const top = head < state.top ? head : head >= state.top + H ? head - H + 1 : state.top;
    return clamp(state, body.length, rows, top);
  };

  if (input.kind === "wheel") return { state: clamp(s, total(), rows, s.top + input.step * 3) };
  if (input.kind === "click") {
    const row = bodyRows(calls, s, cols)[s.top + input.row];
    if (!row) return { state: s };
    const next = toggle(s, row.call);
    return { state: clamp(next, bodyRows(calls, next, cols).length, rows) };
  }
  const n = calls.length;
  switch (input.name) {
    case "close":
      return { state: s, close: true };
    case "up":
    case "down":
      if (!n) return { state: s };
      return { state: reveal({ ...s, sel: Math.min(n - 1, Math.max(0, s.sel + (input.name === "up" ? -1 : 1))) }) };
    case "pageup":
    case "pagedown":
      return { state: clamp(s, total(), rows, s.top + (input.name === "pageup" ? -H : H)) };
    case "home":
      return { state: reveal({ ...s, sel: 0, top: 0 }) };
    case "end":
      return { state: clamp({ ...s, sel: Math.max(0, n - 1) }, total(), rows, Infinity) };
    case "toggle":
      return { state: reveal(toggle(s, s.sel)) };
  }
}

export function transcriptLines(s: TranscriptState, calls: ToolCall[], cols: number, rows: number): string[] {
  const width = Math.max(20, cols);
  const body = bodyRows(calls, s, cols);
  const H = bodyHeight(rows);
  const top = s.follow ? Math.max(0, body.length - H) : s.top;
  const shown = body.slice(top, top + H).map((r) => Bun.sliceAnsi(r.text, 0, width - 1));
  const running = calls.filter((c) => c.output === undefined).length;
  const title = `${paint("transcript", "title")} ${paint(`· ${calls.length} tool call${calls.length === 1 ? "" : "s"}${running ? ` · ${running} running` : ""}`, "muted")}`;
  const empty = calls.length ? [] : [paint("  No tool calls yet.", "muted")];
  const below = Math.max(0, body.length - top - H);
  const foot = `↑↓ select · enter/click open · pgup/pgdn/wheel scroll · esc close${below ? ` · ${below} more ↓` : ""}`;
  return [title, ...empty, ...shown, ...Array.from({ length: H - shown.length - empty.length }, () => ""), paint(Bun.sliceAnsi(foot, 0, width - 1), "muted")];
}

type KeyName = (Input & { kind: "key" })["name"];
const KEYS: Record<string, KeyName> = {};
const keys = (name: KeyName, ...seqs: string[]) => seqs.forEach((q) => (KEYS[q] = name));
keys("up", "\x1b[A", "\x1bOA", "k");
keys("down", "\x1b[B", "\x1bOB", "j");
keys("pageup", "\x1b[5~");
keys("pagedown", "\x1b[6~");
keys("home", "\x1b[H", "\x1bOH", "\x1b[1~", "g");
keys("end", "\x1b[F", "\x1bOF", "\x1b[4~", "G");
keys("toggle", "\r", "\n", " ");
keys("close", "\x1b", "\x0f", "\x03", "q");

/** Splits raw terminal input into keys and mouse events (SGR mouse mode 1006). */
export function parseInput(data: string): Input[] {
  const out: Input[] = [];
  for (const [tok] of data.matchAll(/\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[[0-9;]*[A-Za-z~]|\x1bO[A-Za-z]|\x1b|[\s\S]/g)) {
    const m = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(tok);
    if (m) {
      const [b, y, press] = [Number(m[1]), Number(m[3]), m[4] === "M"];
      if (b === 64 || b === 65) out.push({ kind: "wheel", step: b === 64 ? -1 : 1 });
      // Left button press; screen row 1 is the title.
      else if (b === 0 && press && y >= 2) out.push({ kind: "click", row: y - 2 });
      continue;
    }
    const name = KEYS[tok];
    if (name) out.push({ kind: "key", name });
  }
  return out;
}

// ── Terminal ────────────────────────────────────────────────────────────

const ESC = "\x1b[";
const MOUSE_ON = `${ESC}?1000h${ESC}?1006h`;
const MOUSE_OFF = `${ESC}?1000l${ESC}?1006l`;

/** Lines printed while the transcript is open wait here, so they do not draw over it. */
let held: string[] | undefined;
let closeOpen: (() => void) | undefined;

/** console.log, or hold the text until the transcript closes. */
export function say(text: string) {
  if (held) held.push(text);
  else console.log(text);
}

export const transcriptOpen = () => held !== undefined;

/** Closes the transcript if it is open, for example before an approval prompt. */
export function closeTranscript() {
  closeOpen?.();
}

/** Opens the transcript full screen. Resolves when it closes. */
export function openTranscript(log: ToolLog): Promise<void> {
  const stdin = process.stdin;
  const out = process.stdout;
  if (!stdin.isTTY || held) return Promise.resolve();

  return new Promise((done) => {
    const size = () => [out.columns || 80, out.rows || 24] as const;
    let state = initialTranscript(log.calls, ...size());
    const wasRaw = stdin.isRaw;
    held = [];

    const render = () => out.write(`${ESC}H${ESC}2J${transcriptLines(state, log.calls, ...size()).join("\r\n")}`);
    const finish = () => {
      closeOpen = undefined;
      stdin.off("data", onData);
      out.off("resize", render);
      unsubscribe();
      out.write(`${MOUSE_OFF}${ESC}?25h${ESC}?1049l`);
      stdin.setRawMode(wasRaw);
      if (!wasRaw) stdin.pause();
      const lines = held ?? [];
      held = undefined;
      lines.forEach((l) => console.log(l));
      done();
    };
    const onData = safeKeys((data: Buffer | string) => {
      for (const input of parseInput(data.toString())) {
        const r = reduceTranscript(state, input, log.calls, ...size());
        state = r.state;
        if (r.close) return finish();
      }
      render();
    });
    const unsubscribe = log.subscribe(render);
    closeOpen = finish;

    out.write(`${ESC}?1049h${ESC}?25l${MOUSE_ON}`);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
    out.on("resize", render);
    render();
  });
}
