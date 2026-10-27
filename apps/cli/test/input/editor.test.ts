import { describe, expect, spyOn, test } from "bun:test";
import { emitKeypressEvents } from "node:readline";
import { PassThrough } from "node:stream";
import { initialState, reduce, safeKeys, type Key } from "../../src/input/editor";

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
