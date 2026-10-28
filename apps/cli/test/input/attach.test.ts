import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachMentions } from "../../src/input/attach";

const dir = mkdtempSync(join(tmpdir(), "zeta-attach-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
writeFileSync(join(dir, "cat.PNG"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]));
writeFileSync(join(dir, "clip.mp4"), Buffer.from([0, 0, 0, 0x18]));
writeFileSync(join(dir, "notes.txt"), "hello");
writeFileSync(join(dir, "blob.bin"), Buffer.from([1, 0, 2]));

const allow = async () => ({ allow: true });

describe("attachMentions", () => {
  test("an image and a video become media; text files stay in the prompt", async () => {
    const r = await attachMentions("see @cat.PNG and @clip.mp4 with @notes.txt", dir, allow);
    expect(r.media).toEqual([
      { kind: "image", path: join(dir, "cat.PNG"), mime: "image/png", name: "cat.PNG" },
      { kind: "video", path: join(dir, "clip.mp4"), mime: "video/mp4", name: "clip.mp4" },
    ]);
    expect(r.prompt).toContain('<file path="notes.txt">\nhello\n</file>');
    expect(r.notes).toEqual(["attached image: cat.PNG", "attached video: clip.mp4", "attached: notes.txt"]);
  });

  test("the policy check applies to media too", async () => {
    const r = await attachMentions("@cat.PNG", dir, async () => ({ allow: false, reason: "outside the project" }));
    expect(r.media).toEqual([]);
    expect(r.notes).toEqual(["not attached: cat.PNG (outside the project)"]);
  });

  test("a PDF becomes a document, not a binary file", async () => {
    writeFileSync(join(dir, "report.pdf"), Buffer.from("%PDF-1.4\n\0"));
    const r = await attachMentions("sum @report.pdf", dir, allow);
    expect(r.media).toEqual([{ kind: "document", path: join(dir, "report.pdf"), mime: "application/pdf", name: "report.pdf" }]);
    expect(r.notes).toEqual(["attached document: report.pdf"]);
  });

  test("other binary files are not attached", async () => {
    const r = await attachMentions("@blob.bin", dir, allow);
    expect(r.media).toEqual([]);
    expect(r.notes).toEqual(["not attached: blob.bin (binary file)"]);
  });
});
