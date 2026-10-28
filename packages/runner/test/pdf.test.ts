import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { pdfText } from "../src/pdf";

const fixture = (name: string) => join(import.meta.dir, "fixtures", name);

describe("pdfText", () => {
  test("text of all pages and the page count", async () => {
    expect(await pdfText(fixture("two-pages.pdf"))).toEqual({ text: "Hello Zeta\nPage two", pages: 2 });
  });

  test("a file that is not a PDF throws", async () => {
    await expect(pdfText(join(import.meta.dir, "pdf.test.ts"))).rejects.toThrow();
  });
});
