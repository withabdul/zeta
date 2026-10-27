import { describe, expect, spyOn, test } from "bun:test";
import { emitKeypressEvents } from "node:readline";
import { PassThrough } from "node:stream";
import { initialState, inputLayout, lineMove, reduce, safeKeys, type EditorState, type Key } from "../../src/input/editor";

describe("safeKeys", () => {
  test("an error in a listener does not stop the keys after it", () => {
    const stream = new PassThrough();
    emitKeypressEvents(stream);
    const seen: string[] = [];
    const error = spyOn(console, "error").mockImplementation(() => {});
    stream.on(
      "keypress",
      safeKeys((str: string) => {
        seen.push(str);
        if (str === "x") throw new Error("boom");
      }),
    );
    for (const s of ["a", "x", "b", "\x0f"]) stream.write(s);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
    expect(seen).toEqual(["a", "x", "b", "\x0f"]);
  });
});

describe("delete a word", () => {
  const at = (buffer: string, cursor = buffer.length) => ({ ...initialState(), buffer, cursor });
  const press = (s: ReturnType<typeof at>, key: Key) => reduce(s, undefined, key).state;

  test("Alt+Backspace, Ctrl+Backspace (sent as BS) and Ctrl+W delete the word before the cursor", () => {
    for (const key of [{ name: "backspace", meta: true }, { name: "backspace", sequence: "\b" }, { name: "backspace", ctrl: true }, { name: "w", ctrl: true }]) {
      const s = press(at("one two three"), key);
      expect([s.buffer, s.cursor]).toEqual(["one two ", 8]);
    }
  });

  test("spaces before the cursor go with the word, and the text after the cursor stays", () => {
    const s = press(at("one two   three", 9), { name: "backspace", meta: true });
    expect([s.buffer, s.cursor]).toEqual(["one  three", 4]);
  });

  test("a plain Backspace still deletes one character", () => {
    const s = press(at("one two"), { name: "backspace", sequence: "\x7f" });
    expect(s.buffer).toBe("one tw");
  });

  test("at the start nothing happens", () => {
    expect(press(at("abc", 0), { name: "backspace", meta: true }).buffer).toBe("abc");
  });
});

describe("multiline input", () => {
  const at = (buffer: string, cursor = buffer.length, history: string[] = []): EditorState => ({ ...initialState(history), buffer, cursor });
  const keys = (s: EditorState, ...list: [string | undefined, Key][]) => {
    let state = s;
    let done;
    for (const [str, key] of list) ({ state, done } = reduce(state, str, key));
    return { state, done };
  };

  test("Ctrl+J, Alt+Enter and Shift+Enter (CSI u) add a new line and do not send", () => {
    for (const key of [{ name: "enter", sequence: "\n" }, { name: "return", meta: true, sequence: "\x1b\r" }, { name: "undefined", sequence: "\x1b[13;2u" }]) {
      const r = reduce(at("ab", 1), undefined, key);
      expect(r.done).toBeUndefined();
      expect([r.state.buffer, r.state.cursor]).toEqual(["a\nb", 2]);
    }
  });

  test("Enter sends all lines", () => {
    expect(reduce(at("one\ntwo"), "\r", { name: "return" }).done).toEqual({ kind: "submit", line: "one\ntwo" });
  });

  test("a paste keeps its new lines (CR LF is one) and tabs, and sends nothing", () => {
    const r = keys(
      at(""),
      [undefined, { name: "paste-start" }],
      ["a", { name: "a" }],
      ["\r", { name: "return" }],
      ["\n", { name: "enter" }],
      ["\t", { name: "tab" }],
      ["b", { name: "b" }],
      ["\n", { name: "enter" }],
      ["c", { name: "c" }],
      [undefined, { name: "paste-end" }],
    );
    expect(r.done).toBeUndefined();
    expect([r.state.buffer, r.state.cursor, r.state.paste]).toEqual(["a\n  b\nc", 7, undefined]);
  });

  test("hints come once, at the end of the paste", () => {
    let calls = 0;
    const suggest = () => (calls++, undefined);
    let s = reduce(at(""), undefined, { name: "paste-start" }, suggest).state;
    for (const ch of "@src") s = reduce(s, ch, { name: ch }, suggest).state;
    expect(calls).toBe(0);
    reduce(s, undefined, { name: "paste-end" }, suggest);
    expect(calls).toBe(1);
  });

  test("Up and Down move between lines and keep the column; history only at the first and the last line", () => {
    expect(lineMove("abcd\nxy\nlong line", 3, 1)).toBe(7);
    expect(lineMove("abcd\nxy\nlong line", 7, 1)).toBe(10);
    expect(lineMove("abcd\nxy", 6, -1)).toBe(1);
    expect(lineMove("abcd\nxy", 2, -1)).toBeUndefined();
    expect(lineMove("abcd\nxy", 6, 1)).toBeUndefined();

    const s = at("one\ntwo", 7, ["old"]);
    const up = reduce(s, undefined, { name: "up" }).state;
    expect([up.buffer, up.cursor]).toEqual(["one\ntwo", 3]);
    expect(reduce(up, undefined, { name: "up" }).state.buffer).toBe("old");
  });

  test("Home, End, Ctrl+A, Ctrl+E and Ctrl+U work on the line of the cursor", () => {
    const s = at("one\ntwo three", 8);
    expect(reduce(s, undefined, { name: "home" }).state.cursor).toBe(4);
    expect(reduce(s, undefined, { name: "a", ctrl: true }).state.cursor).toBe(4);
    expect(reduce(at("one\ntwo\nx", 5), undefined, { name: "end" }).state.cursor).toBe(7);
    expect(reduce(at("one\ntwo\nx", 5), undefined, { name: "e", ctrl: true }).state.cursor).toBe(7);
    const u = reduce(s, undefined, { name: "u", ctrl: true }).state;
    expect([u.buffer, u.cursor]).toEqual(["one\nthree", 4]);
  });
});

describe("inputLayout", () => {
  test("each line takes its own rows after the prompt width", () => {
    // Prompt 2 columns, 10 columns: "abc" = 1 row, 12 characters = 14 columns = 2 rows.
    const l = inputLayout(2, "abc\n123456789012", 9, 10);
    expect(l.rows).toBe(3);
    expect([l.cursorRow, l.cursorCol]).toEqual([1, 7]);
  });

  test("a line that fills its last row exactly gets an empty row for the cursor", () => {
    const l = inputLayout(2, "12345678", 8, 10);
    expect(l.rows).toBe(2);
    expect([l.cursorRow, l.cursorCol]).toEqual([1, 0]);
  });

  test("the cursor at the end of a line stays on that line", () => {
    const l = inputLayout(2, "ab\ncd", 2, 80);
    expect([l.rows, l.cursorRow, l.cursorCol]).toEqual([2, 0, 4]);
  });
});
