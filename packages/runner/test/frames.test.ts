import { afterAll, describe, expect, test } from "bun:test";
import type { Media } from "@zeta/core";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractFrames, frameArgs, frameTimes, run } from "../src";

const dir = mkdtempSync(join(tmpdir(), "zeta-frames-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("frameTimes", () => {
  test("one frame per second, at most max, evenly spread", () => {
    expect(frameTimes(3)).toEqual([0.5, 1.5, 2.5]);
    expect(frameTimes(80)).toEqual([5, 15, 25, 35, 45, 55, 65, 75]);
    expect(frameTimes(0.4)).toEqual([0.2]);
    expect(frameTimes(Number.NaN)).toEqual([0]);
    expect(frameTimes(10, 2)).toEqual([2.5, 7.5]);
  });
});

describe("extractFrames", () => {
  const video: Media = { kind: "video", path: "/in/clip.mp4", mime: "video/mp4", name: "clip.mp4" };

  test("probes the duration, then one ffmpeg call per frame, with no shell", async () => {
    const calls: string[][] = [];
    const frames = await extractFrames(video, dir, {
      exec: async (args) => (calls.push(args), args[0] === "ffprobe" ? "2.000000\n" : ""),
    });
    expect(calls[0]).toEqual(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", "/in/clip.mp4"]);
    expect(calls.slice(1)).toEqual([frameArgs("/in/clip.mp4", 0.5, join(dir, "clip-frame1.jpg")), frameArgs("/in/clip.mp4", 1.5, join(dir, "clip-frame2.jpg"))]);
    expect(frames).toEqual([
      { at: 0.5, media: { kind: "image", path: join(dir, "clip-frame1.jpg"), mime: "image/jpeg", name: "clip.mp4 frame 1" } },
      { at: 1.5, media: { kind: "image", path: join(dir, "clip-frame2.jpg"), mime: "image/jpeg", name: "clip.mp4 frame 2" } },
    ]);
  });

  test("an ffmpeg error stops it", async () => {
    await expect(extractFrames(video, dir, { exec: async () => Promise.reject(new Error("ffprobe failed")) })).rejects.toThrow("ffprobe failed");
  });
});

describe("run", () => {
  test("a missing program: a clear error", async () => {
    await expect(run(["zeta-no-such-program-x"], 5_000)).rejects.toThrow("zeta-no-such-program-x is not installed");
  });

  // Only where ffmpeg is installed: a real 2 s test video.
  const ffmpeg = Bun.which("ffmpeg") && Bun.which("ffprobe");
  test.skipIf(!ffmpeg)("real ffmpeg: frames of a test video", async () => {
    const path = join(dir, "test.mp4");
    await run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=duration=2:size=320x240:rate=10", path], 30_000);
    const frames = await extractFrames({ kind: "video", path, mime: "video/mp4" }, join(dir, "out"));
    expect(frames.map((f) => f.at)).toEqual([0.5, 1.5]);
    for (const f of frames) expect(existsSync(f.media.path)).toBe(true);
  });
});
