import { describe, expect, test } from "bun:test";
import { splitText } from "../src";

describe("splitText", () => {
  test("short text is one part", () => {
    expect(splitText("hello", 10)).toEqual(["hello"]);
  });

  test("empty text has no parts", () => {
    expect(splitText("  \n ", 10)).toEqual([]);
  });

  test("splits at a blank line first", () => {
    expect(splitText("aaa bbb\n\nccc", 10)).toEqual(["aaa bbb", "ccc"]);
  });

  test("splits at a line end, then at a space", () => {
    expect(splitText("aaaa\nbbbb cccc", 9)).toEqual(["aaaa", "bbbb cccc"]);
    expect(splitText("aaaa bbbb cccc", 9)).toEqual(["aaaa bbbb", "cccc"]);
  });

  test("a word longer than max is cut", () => {
    const parts = splitText("x".repeat(25), 10);
    expect(parts).toEqual(["x".repeat(10), "x".repeat(10), "x".repeat(5)]);
  });

  test("no part is longer than max", () => {
    const text = Array.from({ length: 200 }, (_, i) => `word${i}${i % 7 ? " " : "\n"}`).join("");
    for (const p of splitText(text, 50)) expect(p.length).toBeLessThanOrEqual(50);
  });
});
