import { describe, expect, spyOn, test } from "bun:test";
import { emitKeypressEvents } from "node:readline";
import { PassThrough } from "node:stream";
import { safeKeys } from "../../src/input/editor";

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
