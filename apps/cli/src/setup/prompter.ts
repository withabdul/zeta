import { emitKeypressEvents } from "node:readline";
import { safeKeys, wordBackspace, wordStart, type Key } from "../input/editor";
import { paint, type Role } from "../ui/theme";

// Questions of `zeta setup`, one at a time, in the scrollback (no alternate screen). Raw stdin, no TUI library (RAM, 00).

export interface Option<T> {
  value: T;
  label: string;
  hint?: string;
}

export interface TextOptions {
  initial?: string;
  /** Shown as bullets. */
  secret?: boolean;
  hint?: string;
  /** Error text, or undefined when the value is good. */
  validate?: (value: string) => string | undefined;
}

export type Tone = "info" | "ok" | "warn" | "err";

/** What the setup flow asks with. The terminal one is below; tests use a scripted one. */
export interface Prompter {
  select<T>(question: string, options: Option<T>[], initial?: number): Promise<T>;
  confirm(question: string, initial: boolean): Promise<boolean>;
  text(question: string, o?: TextOptions): Promise<string>;
  say(text: string, tone?: Tone): void;
}

/** The owner pressed Ctrl+C. */
export class Cancelled extends Error {
  constructor() {
    super("setup cancelled");
  }
}

const ESC = "\x1b[";
const TONES: Record<Tone, Role> = { info: "muted", ok: "ok", warn: "warn", err: "err" };

/** Cuts plain text to the room of one screen row. */
function clip(text: string, room: number): string {
  return text.length > room ? `${text.slice(0, Math.max(0, room - 1))}…` : text;
}

/** One block of rows that the next draw replaces. */
function block() {
  let rows = 0;
  return (lines: string[]) => {
    process.stdout.write(`${rows ? `${ESC}${rows}A` : ""}\r${ESC}J${lines.map((l) => `${l}\n`).join("")}`);
    rows = lines.length;
  };
}

type Step<T> = { done: T; summary: string } | undefined;

/** Runs one question: view draws it, onKey changes it and returns a result when the owner is done. */
function interact<T>(view: (room: number) => string[], onKey: (str: string | undefined, key: Key) => Step<T>): Promise<T> {
  const stdin = process.stdin;
  const out = process.stdout;
  if (!stdin.isTTY) return Promise.reject(new Error("setup needs a terminal"));
  emitKeypressEvents(stdin);

  return new Promise((resolve, reject) => {
    const draw = block();
    const room = () => Math.max(20, (out.columns || 80) - 1);
    const render = () => draw(view(room()));
    const close = () => {
      stdin.off("keypress", handler);
      out.off("resize", render);
      out.write(`${ESC}?25h`);
      // Raw mode stays on until Zeta stops (editor.ts).
      stdin.pause();
    };
    const handler = safeKeys((str: string | undefined, key: Key | undefined) => {
      const k = key ?? { sequence: str };
      if (k.ctrl && k.name === "c") {
        draw([]);
        close();
        return reject(new Cancelled());
      }
      const step = onKey(str, k);
      if (!step) return render();
      draw([step.summary]);
      close();
      resolve(step.done);
    });

    out.write(`${ESC}?25l`);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("keypress", handler);
    out.on("resize", render);
    render();
  });
}

const done = (question: string, value: string) => `${paint("✓", "ok")} ${question}  ${paint(value, "accent")}`;

/**
 * A list where the owner selects zero or more options (example: `zeta skills sync`). selected: the options
 * that start selected. A long list scrolls in the terminal height.
 */
export function checklist<T>(question: string, options: Option<T>[], selected: boolean[] = []): Promise<T[]> {
  const on = options.map((_, i) => selected[i] ?? false);
  let at = 0;
  let top = 0;
  const view = (room: number) => {
    const height = Math.max(5, (process.stdout.rows || 24) - 4);
    top = Math.min(Math.max(top, at - height + 1), at);
    const shown = options.slice(top, top + height);
    const count = on.filter(Boolean).length;
    return [
      `${paint("?", "accent")} ${paint(clip(question, room - 2), "bold")}`,
      ...shown.map((o, j) => {
        const i = top + j;
        const box = on[i] ? paint("◉", "ok") : "○";
        const label = clip(o.label, room - 6);
        const hint = o.hint ? clip(`  ${o.hint}`, Math.max(0, room - 6 - label.length)) : "";
        return `${i === at ? paint("▸", "accent") : " "} ${box} ${i === at ? paint(label, "selDim") : label}${paint(hint, "muted")}`;
      }),
      paint(`  ${count} of ${options.length} · ↑/↓ move · Space select · a all/none · Enter done · Ctrl+C cancel`, "muted"),
    ];
  };
  return interact<T[]>(view, (_str, key) => {
    const n = options.length;
    if (key.name === "up" || key.name === "k") at = (at - 1 + n) % n;
    else if (key.name === "down" || key.name === "j") at = (at + 1) % n;
    else if (key.name === "space" || key.sequence === " ") on[at] = !on[at];
    else if (key.name === "a") on.fill(!on.every(Boolean));
    else if (key.name === "return" || key.name === "enter") {
      const chosen = options.filter((_, i) => on[i]);
      return { done: chosen.map((o) => o.value), summary: done(question, chosen.length ? chosen.map((o) => o.label).join(", ") : "(none)") };
    }
    return undefined;
  });
}

export function terminalPrompter(): Prompter {
  return {
    say(text, tone = "info") {
      console.log(paint(text, TONES[tone]));
    },

    select<T>(question: string, options: Option<T>[], initial = 0) {
      let at = Math.min(Math.max(0, initial), options.length - 1);
      const view = (room: number) => [
        `${paint("?", "accent")} ${paint(clip(question, room - 2), "bold")}`,
        ...options.map((o, i) => {
          const hint = o.hint ? clip(`  ${o.hint}`, Math.max(0, room - 4 - o.label.length)) : "";
          const label = clip(o.label, room - 4);
          return i === at ? `  ${paint(`▸ ${label}`, "selDim")}${paint(hint, "muted")}` : `    ${label}${paint(hint, "muted")}`;
        }),
        paint("  ↑/↓ move · Enter select · Ctrl+C cancel", "muted"),
      ];
      return interact<T>(view, (_str, key) => {
        const n = options.length;
        if (key.name === "up" || key.name === "k") at = (at - 1 + n) % n;
        else if (key.name === "down" || key.name === "j") at = (at + 1) % n;
        else if (key.name === "return" || key.name === "enter") return { done: options[at]!.value, summary: done(question, options[at]!.label) };
        else {
          const digit = Number(key.sequence);
          if (Number.isInteger(digit) && digit >= 1 && digit <= Math.min(9, n)) at = digit - 1;
        }
        return undefined;
      });
    },

    confirm(question, initial) {
      return this.select(question, [{ value: true, label: "Yes" }, { value: false, label: "No" }], initial ? 0 : 1);
    },

    text(question, o = {}) {
      let value = o.initial ?? "";
      let error: string | undefined;
      const shown = () => (o.secret ? "•".repeat(value.length) : value);
      const view = (room: number) => [
        `${paint("?", "accent")} ${paint(clip(question, room - 2), "bold")}${o.hint ? paint(`  ${clip(o.hint, Math.max(0, room - question.length - 4))}`, "muted") : ""}`,
        `  ${paint("❯", "accent")} ${clip(shown(), room - 6)}${paint("▏", "accent")}`,
        error ? paint(`  ✗ ${clip(error, room - 4)}`, "err") : paint("  Enter save · Ctrl+U clear · Ctrl+C cancel", "muted"),
      ];
      return interact<string>(view, (str, key) => {
        if (key.name === "return" || key.name === "enter") {
          error = o.validate?.(value.trim());
          if (error) return undefined;
          return { done: value.trim(), summary: done(question, o.secret ? (value.trim() ? "(hidden)" : "(empty)") : value.trim() || "(empty)") };
        }
        error = undefined;
        if (key.name === "backspace") value = wordBackspace(key) ? value.slice(0, wordStart(value, value.length)) : value.slice(0, -1);
        else if (key.ctrl && key.name === "w") value = value.slice(0, wordStart(value, value.length));
        else if (key.ctrl && key.name === "u") value = "";
        else if (str && !key.ctrl && !key.meta && !/[\x00-\x1f\x7f]/.test(str)) value += str.length > 1 ? str.trim() : str;
        return undefined;
      });
    },
  };
}
