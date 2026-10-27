import type { Media, MediaSupport, UserInput } from "./types";

// Media of the owner before a turn: keep what the model reads, convert video to frames
// only after a "yes", and tell the model about each file that it does not get.

/** Image formats that models read. Other image formats (example: HEIC) do not go to the model. */
export const IMAGE_MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** The most frames that Zeta takes from one video. */
export const VIDEO_FRAMES_MAX = 8;

const EXT_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
};

/** The media kind of a MIME type, or undefined for other files. */
export function mediaKind(mime: string): Media["kind"] | undefined {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  return undefined;
}

/** The MIME type for the file extension of a path, or undefined when it is not an image or a video. */
export function mimeOfPath(path: string): string | undefined {
  const ext = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase();
  return ext ? EXT_MIME[ext] : undefined;
}

/** A file extension for a MIME type. */
export function extOf(mime: string): string {
  const found = Object.entries(EXT_MIME).find(([, m]) => m === mime);
  return found ? found[0] : (mime.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "bin");
}

/** One frame of a video: the image and its time in the video. */
export interface VideoFrame {
  media: Media;
  /** Seconds from the start. */
  at: number;
}

export interface PrepareDeps {
  /** Asks the sender a yes/no question. False on no or timeout. */
  ask(question: string): Promise<boolean>;
  /** Extracts frames of a video (ffmpeg). Throws when it cannot. */
  frames(video: Media): Promise<VideoFrame[]>;
}

export interface Prepared {
  input: UserInput;
  /** One line per file that changed or did not go to the model. Also in input.text. */
  notes: string[];
}

/**
 * After a turn that sent images, on an engine with keepsMedia: the engine session keeps them (the Agent
 * SDK history), so each next message sends them again and costs tokens. Only a new session removes them.
 */
export const MEDIA_HINT = "The images stay in this session and go to the model again with each next message. Send /new when you are done with them.";

export const VIDEO_QUESTION =`This model cannot read video. Extract up to ${VIDEO_FRAMES_MAX} frames from each video with ffmpeg? The audio is not read.`;

const label = (m: Media) => m.name ?? m.path.split(/[/\\]/).pop() ?? m.path;

/**
 * The input for an engine that reads `accepts`. A video that the model cannot read becomes frames
 * only after the sender says yes: ffmpeg never runs without an answer.
 */
export async function prepareInput(input: UserInput, accepts: MediaSupport, deps: PrepareDeps): Promise<Prepared> {
  const media: Media[] = [];
  const notes: string[] = [];
  const image = (m: Media) => accepts.image && IMAGE_MIMES.includes(m.mime);

  const videos = (input.media ?? []).filter((m) => m.kind === "video" && !accepts.video);
  // One question for all videos of the message.
  let convert: boolean | undefined;
  if (videos.length && accepts.image) convert = await deps.ask(VIDEO_QUESTION).catch(() => false);

  for (const m of input.media ?? []) {
    if (m.kind === "image") {
      if (image(m)) media.push(m);
      else notes.push(`[image ${label(m)} was not read: ${accepts.image ? `the format ${m.mime} is not supported` : "this model cannot read images"}]`);
      continue;
    }
    if (accepts.video) {
      media.push(m);
      continue;
    }
    if (!accepts.image) {
      notes.push(`[video ${label(m)} was not read: this model cannot read video or images]`);
      continue;
    }
    if (!convert) {
      notes.push(`[video ${label(m)} was not read: the sender did not allow frame extraction]`);
      continue;
    }
    try {
      const frames = await deps.frames(m);
      if (!frames.length) throw new Error("no frames");
      media.push(...frames.map((f) => f.media));
      notes.push(`[video ${label(m)}: ${frames.length} frames at ${frames.map((f) => `${f.at.toFixed(1)}s`).join(", ")}; the audio is not read]`);
    } catch (e) {
      notes.push(`[video ${label(m)} was not read: ${e instanceof Error ? e.message : String(e)}]`);
    }
  }

  const text = [input.text, ...notes].filter(Boolean).join("\n\n");
  return { input: media.length ? { text, media } : { text }, notes };
}
