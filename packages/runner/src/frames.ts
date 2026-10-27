import { VIDEO_FRAMES_MAX, type Media, type VideoFrame } from "@zeta/core";
import { mkdirSync } from "node:fs";
import { basename, extname, join } from "node:path";

// Frames of a video with ffmpeg, for a model that reads images but not video.
// The caller runs this only after the sender said yes (prepareInput in @zeta/core).

export interface FrameOptions {
  /** Default VIDEO_FRAMES_MAX. */
  max?: number;
  /** The largest frame width in pixels. Default 1280. */
  width?: number;
  /** Time limit of each ffmpeg or ffprobe call. Default 30 s. */
  timeoutMs?: number;
  /** Test seam: runs a program with its arguments and returns stdout. Throws on an exit code other than 0. */
  exec?: (args: string[], timeoutMs: number) => Promise<string>;
}

const WIDTH = 1280;
const TIMEOUT_MS = 30_000;

/** Times (seconds) evenly spread over the video: one frame per second of video, at most max. */
export function frameTimes(duration: number, max = VIDEO_FRAMES_MAX): number[] {
  if (!(duration > 0)) return [0];
  const n = Math.max(1, Math.min(max, Math.ceil(duration)));
  return Array.from({ length: n }, (_, i) => Math.round(((duration * (i + 0.5)) / n) * 100) / 100);
}

/** ffmpeg arguments for one JPEG frame at time t. */
export function frameArgs(video: string, t: number, out: string, width = WIDTH): string[] {
  return ["ffmpeg", "-v", "error", "-y", "-ss", String(t), "-i", video, "-frames:v", "1", "-vf", `scale='min(${width},iw)':-2`, "-q:v", "3", out];
}

/** Runs a program with no shell. Throws with the stderr text on failure. */
export async function run(args: string[], timeoutMs: number): Promise<string> {
  let proc;
  try {
    proc = Bun.spawn(args, { stdout: "pipe", stderr: "pipe", stdin: "ignore", timeout: timeoutMs });
  } catch {
    throw new Error(`${args[0]} is not installed`);
  }
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`${args[0]} failed (${proc.signalCode ?? `exit code ${code}`}): ${err.trim().split("\n").at(-1) ?? ""}`);
  return out;
}

/** Extracts frames of a video as JPEG files in outDir. Throws when ffmpeg is missing or fails. */
export async function extractFrames(video: Media, outDir: string, o: FrameOptions = {}): Promise<VideoFrame[]> {
  const exec = o.exec ?? run;
  const timeoutMs = o.timeoutMs ?? TIMEOUT_MS;
  const probe = await exec(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", video.path], timeoutMs);
  const duration = Number.parseFloat(probe.trim());
  mkdirSync(outDir, { recursive: true });
  const stem = basename(video.path, extname(video.path));
  const name = video.name ?? basename(video.path);
  const frames: VideoFrame[] = [];
  for (const [i, at] of frameTimes(duration, o.max).entries()) {
    const path = join(outDir, `${stem}-frame${i + 1}.jpg`);
    await exec(frameArgs(video.path, at, path, o.width), timeoutMs);
    frames.push({ at, media: { kind: "image", path, mime: "image/jpeg", name: `${name} frame ${i + 1}` } });
  }
  return frames;
}
