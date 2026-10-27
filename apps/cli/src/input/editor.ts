import { emitKeypressEvents } from "node:readline";
import { createInterface } from "node:readline";
import { applySuggestion, type Suggestions } from "./complete";
import { paint, stripAnsi } from "../ui/theme";

// Line editor with a live suggestion list under the input. Raw stdin, no TUI library (RAM, 00).

export interface Key {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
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

/**
 * Backspace that deletes a word: Alt+Backspace (ESC DEL) and Ctrl+Backspace. Terminals send Ctrl+Backspace as
 * BS ("\b", Windows Terminal, many others) while the Backspace key sends DEL; readline gives both the name "backspace".
 */
export const wordBackspace = (key: Key) => key.name === "backspace" && Boolean(key.ctrl || key.meta || key.sequence === "\b");

/** Where the word before the cursor starts: spaces right before the cursor go with the word. */
export function wordStart(buffer: string, cursor: number): number {
  return buffer.slice(0, cursor).search(/\S*\s*$/);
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
      if (wordBackspace(key)) {
        const start = wordStart(buffer, cursor);
        return { state: edited(s, buffer.slice(0, start) + buffer.slice(cursor), start, suggest) };
      }
      return { state: edited(s, buffer.slice(0, cursor - 1) + buffer.slice(cursor), cursor - 1, suggest) };
    case "delete":
      return { state: edited(s, buffer.slice(0, cursor) + buffer.slice(cursor + 1), cursor, suggest) };
  }

  if (key.ctrl) {
    if (key.name === "a") return { state: edited(s, buffer, 0, suggest) };
    if (key.name === "e") return { state: edited(s, buffer, buffer.length, suggest) };
    if (key.name === "u") return { state: edited(s, buffer.slice(cursor), 0, suggest) };
    if (key.name === "w") {
      const start = wordStart(buffer, cursor);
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

/**
 * A keypress listener that cannot throw. In Bun, one error in a keypress listener stops the key decoder
 * of stdin for good: no key comes after it, also not Ctrl+C.
 */
export function safeKeys<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void {
  return (...args) => {
    try {
      fn(...args);
    } catch (e) {
      console.error(paint(`key error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`, "err"));
    }
  };
}

/**
 * Once raw mode is on, it stays on until Zeta stops. On Windows, a key that comes while raw mode is off
 * starts a line read, and that read waits for Enter also after raw mode is on again: no key comes before it.
 */
function keypressEvents() {
  if (keypressReady) return;
  emitKeypressEvents(process.stdin);
  process.on("exit", () => process.stdin.isTTY && process.stdin.setRawMode(false));
  keypressReady = true;
}

/** Draws rows above the input, the prompt, the buffer and rows under them, over what it drew before. */
function inputScreen(prompt: string) {
  const out = process.stdout;
  const promptWidth = stripAnsi(prompt).length;
  /** Rows from the first drawn row to the cursor. */
  let cursorRow = 0;
  const home = () => `${ESC}?25l\r${cursorRow > 0 ? `${ESC}${cursorRow}A` : ""}${ESC}J`;

  return {
    /** final: no rows under the input, cursor at the end of the line. Rows above must fit on one screen row each. */
    draw(state: EditorState, below: (cols: number) => string[], final = false, above: string[] = []) {
      const cols = out.columns || 80;
      const lines = final ? [] : below(cols);
      let w = home();
      for (const l of above) w += `${l}\n`;
      w += `${prompt}${state.buffer}`;
      const endRow = Math.floor((promptWidth + state.buffer.length) / cols);
      for (const l of lines) w += `\n${l}`;
      const target = promptWidth + (final ? state.buffer.length : state.cursor);
      const targetRow = Math.floor(target / cols);
      const up = endRow + lines.length - targetRow;
      if (up > 0) w += `${ESC}${up}A`;
      w += `${ESC}${(target % cols) + 1}G${ESC}?25h`;
      cursorRow = above.length + targetRow;
      out.write(w);
    },
    /** Removes what it drew. The cursor stays at the start of that row. */
    erase() {
      out.write(`${home()}${ESC}?25h`);
      cursorRow = 0;
    },
  };
}

/** Reads one line. Resolves null on Ctrl+D, or Ctrl+C on an empty line. */
export function readLine(
  prompt: string,
  opts: {
    suggest?: Suggest;
    history?: string[];
    /** Text already in the buffer. */
    initial?: string;
    /** Ctrl+O; the line comes back when it resolves. */
    onCtrlO?: () => Promise<void>;
    /** Gets a function that prints above the line while it reads, and undefined when the read ends. */
    onPrint?: (print: ((text: string) => void) | undefined) => void;
  } = {},
): Promise<string | null> {
  const stdin = process.stdin;
  const out = process.stdout;

  if (!stdin.isTTY) {
    // Piped input: an iterator buffers lines that arrive before the next read.
    pipedLines ??= createInterface({ input: stdin })[Symbol.asyncIterator]();
    out.write(prompt);
    return pipedLines.next().then((r) => (r.done ? null : r.value));
  }

  keypressEvents();

  return new Promise((done) => {
    const initial = opts.initial ?? "";
    let state: EditorState = { ...initialState(opts.history), buffer: initial, cursor: initial.length };
    const screen = inputScreen(prompt);
    const render = (final = false) => screen.draw(state, (cols) => listLines(state, cols), final);

    const finish = (result: string | null) => {
      opts.onPrint?.(undefined);
      render(true);
      out.write("\n");
      stdin.off("keypress", onKey);
      // Raw mode stays on (see keypressEvents); paused, the keys wait for the next reader.
      stdin.pause();
      done(result);
    };

    const onKey = safeKeys((str: string | undefined, key: Key | undefined) => {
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
    });

    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("keypress", onKey);
    render();
    opts.onPrint?.((text) => {
      screen.erase();
      console.log(text);
      render();
    });
  });
}

/** An input line that stays at the bottom while the agent works. Output prints above it. */
export interface LiveInput {
  /** Prints text above the input line. */
  print(text: string): void;
  /** Sets the line under the input, for example "steer on · 1 queued". */
  setStatus(text: string): void;
  /** Hides the input and stops reading keys, for a prompt or a full screen. Calls nest: each pause needs a resume. */
  pause(): void;
  resume(): void;
  /** Hides the input for good. Returns the text that was typed and not sent. */
  close(): string;
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const SPINNER_MS = 100;

/** The row above the input while the agent works, at ms after the start. */
export function workingLine(ms: number): string {
  const frame = SPINNER[Math.floor(ms / SPINNER_MS) % SPINNER.length];
  return `${paint(frame!, "accent")} ${paint("working…", "accent")} ${paint(`${Math.floor(ms / 1000)}s · ctrl+o tool calls`, "muted")}`;
}

export function liveInput(
  prompt: string,
  opts: {
    suggest?: Suggest;
    history?: string[];
    onSubmit: (line: string) => void;
    /** Ctrl+D, or Ctrl+C on an empty line. */
    onEof: () => void;
    /** Sees each key first; true = handled, the editor ignores it. */
    onKey?: (key: Key) => boolean;
  },
): LiveInput {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    return { print: (text) => console.log(text), setStatus: () => {}, pause: () => {}, resume: () => {}, close: () => "" };
  }
  keypressEvents();

  let state = initialState(opts.history);
  let status = "";
  let paused = 0;
  let closed = false;
  const started = Date.now();
  const screen = inputScreen(prompt);
  const below = (cols: number) => [...(status ? [paint(Bun.sliceAnsi(status, 0, cols - 1), "muted")] : []), ...listLines(state, cols)];
  const render = () => {
    if (paused || closed) return;
    const cols = process.stdout.columns || 80;
    screen.draw(state, below, false, [Bun.sliceAnsi(workingLine(Date.now() - started), 0, cols - 1)]);
  };
  // Moves the spinner and the time.
  const timer = setInterval(render, SPINNER_MS);

  const onKeypress = safeKeys((str: string | undefined, key: Key | undefined) => {
    const k = key ?? { sequence: str };
    if (opts.onKey?.(k)) return;
    const r = reduce(state, str, k, opts.suggest);
    state = r.state;
    if (r.done?.kind === "eof") return opts.onEof();
    if (r.done) {
      // Empty first, so the owner's line does not show again while onSubmit prints.
      state = initialState(opts.history);
      opts.onSubmit(r.done.line);
      // onSubmit can add the line to history.
      state = initialState(opts.history);
    }
    render();
  });
  const listen = () => {
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("keypress", onKeypress);
  };
  /** release: stop reading (close). A pause keeps reading: the transcript or a prompt reads the keys next. */
  const stop = (release: boolean) => {
    screen.erase();
    stdin.off("keypress", onKeypress);
    if (release) stdin.pause();
  };

  listen();
  render();
  return {
    print(text) {
      if (paused || closed) return console.log(text);
      screen.erase();
      console.log(text);
      render();
    },
    setStatus(text) {
      status = text;
      render();
    },
    pause() {
      if (!closed && paused++ === 0) stop(false);
    },
    resume() {
      if (closed || paused === 0 || --paused > 0) return;
      listen();
      render();
    },
    close() {
      if (closed) return "";
      clearInterval(timer);
      if (!paused) stop(true);
      closed = true;
      return state.buffer;
    },
  };
}
