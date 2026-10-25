import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline";
import { applySuggestion, type Suggestions } from "./complete";
import { paint, stripAnsi } from "./theme";

// Line editor with a live suggestion list under the input. Raw stdin, no TUI library (RAM, 00).

export interface Key {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  sequence?: string;
}

export interface EditorState {
  buffer: string;
  cursor: number;
  list?: Suggestions;
  sel: number;
  history: string[];
  /** Index into history while the owner browses it; history.length = the new line. */
  hist: number;
}

export type Done = { kind: "submit"; line: string } | { kind: "eof" };
export type Suggest = (buffer: string, cursor: number) => Suggestions | undefined;

export function initialState(history: string[] = []): EditorState {
  return { buffer: "", cursor: 0, sel: 0, history, hist: history.length };
}

function edited(s: EditorState, buffer: string, cursor: number, suggest?: Suggest): EditorState {
  return { ...s, buffer, cursor, list: suggest?.(buffer, cursor), sel: 0 };
}

function accept(s: EditorState, suggest?: Suggest): EditorState {
  const item = s.list?.items[s.sel];
  if (!s.list || !item) return s;
  const r = applySuggestion(s.buffer, s.list, item);
  return edited(s, r.buffer, r.cursor, item.partial ? suggest : undefined);
}

export function reduce(s: EditorState, str: string | undefined, key: Key, suggest?: Suggest): { state: EditorState; done?: Done } {
  const { buffer, cursor } = s;
  const open = s.list !== undefined && s.list.items.length > 0;

  if (key.ctrl && key.name === "c") {
    return buffer ? { state: edited(s, "", 0) } : { state: s, done: { kind: "eof" } };
  }
  if (key.ctrl && key.name === "d") {
    if (!buffer) return { state: s, done: { kind: "eof" } };
    return { state: edited(s, buffer.slice(0, cursor) + buffer.slice(cursor + 1), cursor, suggest) };
  }

  switch (key.name) {
    case "return":
    case "enter": {
      if (open) {
        const item = s.list!.items[s.sel]!;
        // The full command is typed already ("/model"): run it without its argument.
        if (s.list!.kind === "command" && item.partial && buffer.trim() === item.value.trim()) {
          return { state: { ...s, list: undefined }, done: { kind: "submit", line: buffer } };
        }
        const next = accept(s, suggest);
        // A command without arguments runs at once, like a menu.
        if (s.list!.kind === "command" && !item.partial && next.buffer.trim().startsWith("/")) {
          return { state: { ...next, list: undefined }, done: { kind: "submit", line: next.buffer } };
        }
        return { state: next };
      }
      return { state: { ...s, list: undefined }, done: { kind: "submit", line: buffer } };
    }
    case "tab":
      return { state: open ? accept(s, suggest) : s };
    case "escape":
      return { state: { ...s, list: undefined } };
    case "up":
    case "down": {
      const step = key.name === "up" ? -1 : 1;
      if (open) {
        const n = s.list!.items.length;
        return { state: { ...s, sel: (s.sel + step + n) % n } };
      }
      const hist = Math.min(s.history.length, Math.max(0, s.hist + step));
      if (hist === s.hist) return { state: s };
      const line = s.history[hist] ?? "";
      return { state: { ...s, buffer: line, cursor: line.length, hist, list: undefined } };
    }
    case "left":
      return { state: edited(s, buffer, Math.max(0, cursor - 1), suggest) };
    case "right":
      return { state: edited(s, buffer, Math.min(buffer.length, cursor + 1), suggest) };
    case "home":
      return { state: edited(s, buffer, 0, suggest) };
    case "end":
      return { state: edited(s, buffer, buffer.length, suggest) };
    case "backspace":
      if (cursor === 0) return { state: s };
      return { state: edited(s, buffer.slice(0, cursor - 1) + buffer.slice(cursor), cursor - 1, suggest) };
    case "delete":
      return { state: edited(s, buffer.slice(0, cursor) + buffer.slice(cursor + 1), cursor, suggest) };
  }

  if (key.ctrl) {
    if (key.name === "a") return { state: edited(s, buffer, 0, suggest) };
    if (key.name === "e") return { state: edited(s, buffer, buffer.length, suggest) };
    if (key.name === "u") return { state: edited(s, buffer.slice(cursor), 0, suggest) };
    if (key.name === "w") {
      const start = buffer.slice(0, cursor).search(/\S*\s*$/);
      return { state: edited(s, buffer.slice(0, start) + buffer.slice(cursor), start, suggest) };
    }
    return { state: s };
  }

  // Printable text (also a paste without new lines).
  if (str && !key.meta && !/[\x00-\x1f\x7f]/.test(str)) {
    return { state: edited(s, buffer.slice(0, cursor) + str + buffer.slice(cursor), cursor + str.length, suggest) };
  }
  return { state: s };
}

const ESC = "\x1b[";

export function listLines(s: EditorState, columns: number): string[] {
  if (!s.list) return [];
  const width = Math.max(10, columns - 1);
  return s.list.items.map((item, i) => {
    const mark = i === s.sel ? "▸ " : "  ";
    const plain = `${mark}${item.label}${item.detail ? `  ${item.detail}` : ""}`.slice(0, width);
    const label = plain.slice(0, mark.length + item.label.length);
    const detail = plain.slice(label.length);
    return `${paint(label, i === s.sel ? "selDim" : undefined)}${paint(detail, "muted")}`;
  });
}

let keypressReady = false;
let pipedLines: AsyncIterator<string> | undefined;

/** Reads one line. Resolves null on Ctrl+D, or Ctrl+C on an empty line. */
export function readLine(
  prompt: string,
  opts: { suggest?: Suggest; history?: string[]; /** Ctrl+O; the line comes back when it resolves. */ onCtrlO?: () => Promise<void> } = {},
): Promise<string | null> {
  const stdin = process.stdin;
  const out = process.stdout;

  if (!stdin.isTTY) {
    // Piped input: an iterator buffers lines that arrive before the next read.
    pipedLines ??= createInterface({ input: stdin })[Symbol.asyncIterator]();
    out.write(prompt);
    return pipedLines.next().then((r) => (r.done ? null : r.value));
  }

  if (!keypressReady) {
    emitKeypressEvents(stdin);
    keypressReady = true;
  }

  return new Promise((done) => {
    let state = initialState(opts.history);
    let cursorRow = 0;
    const promptWidth = stripAnsi(prompt).length;

    const render = (final = false) => {
      const cols = out.columns || 80;
      const lines = final ? [] : listLines(state, cols);
      let w = `${ESC}?25l\r`;
      if (cursorRow > 0) w += `${ESC}${cursorRow}A`;
      w += `${ESC}J${prompt}${state.buffer}`;
      const endRow = Math.floor((promptWidth + state.buffer.length) / cols);
      for (const l of lines) w += `\n${l}`;
      const target = promptWidth + (final ? state.buffer.length : state.cursor);
      const targetRow = Math.floor(target / cols);
      const up = endRow + lines.length - targetRow;
      if (up > 0) w += `${ESC}${up}A`;
      w += `${ESC}${(target % cols) + 1}G${ESC}?25h`;
      cursorRow = targetRow;
      out.write(w);
    };

    const finish = (result: string | null) => {
      render(true);
      out.write("\n");
      stdin.off("keypress", onKey);
      stdin.setRawMode(false);
      stdin.pause();
      done(result);
    };

    const onKey = (str: string | undefined, key: Key | undefined) => {
      if (key?.ctrl && key.name === "o" && opts.onCtrlO) {
        stdin.off("keypress", onKey);
        void opts.onCtrlO().then(() => {
          stdin.setRawMode(true);
          stdin.resume();
          stdin.on("keypress", onKey);
          render();
        });
        return;
      }
      const r = reduce(state, str, key ?? { sequence: str }, opts.suggest);
      state = r.state;
      if (r.done) return finish(r.done.kind === "submit" ? r.done.line : null);
      render();
    };

    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("keypress", onKey);
    render();
  });
}

/** Keys while the agent works (raw stdin, nothing echoed). Returns the function that stops listening. */
export function listenKeys(onKey: (key: Key) => void): () => void {
  const stdin = process.stdin;
  if (!stdin.isTTY) return () => {};
  if (!keypressReady) {
    emitKeypressEvents(stdin);
    keypressReady = true;
  }
  const handler = (_str: string | undefined, key: Key | undefined) => key && onKey(key);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.on("keypress", handler);
  return () => {
    stdin.off("keypress", handler);
    stdin.setRawMode(false);
    stdin.pause();
  };
}
