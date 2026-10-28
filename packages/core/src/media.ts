import { readFile, writeFile } from "node:fs/promises";
import type { Media, MediaSupport, UserInput } from "./types";

// Media of a sender before a turn: keep what the model reads, convert video to frames
// only after a "yes", put documents in the text, and tell the model about each file that it does not get.

/** Image formats that models read. Other image formats (example: HEIC) do not go to the model. */
export const IMAGE_MIMES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** The most frames that Zeta takes from one video. */
export const VIDEO_FRAMES_MAX = 8;

export const PDF_MIME = "application/pdf";

/**
 * The most pages of a PDF that goes to the model as a PDF. Claude reads 100 pages per request
 * when the context window is under 1M tokens. A longer PDF goes as its text.
 */
export const PDF_PAGES_MAX = 100;

/** The text of a file or a document in a prompt: the first lines only. */
export const TEXT_LIMITS = { maxLines: 500, maxChars: 100_000 };

const EXT_MIME: Record<string, string> = {
  pdf: PDF_MIME,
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
  if (mime === PDF_MIME) return "document";
  return undefined;
}

/** The MIME type for the file extension of a path, or undefined when it is not an image, a video or a PDF. */
export function mimeOfPath(path: string): string | undefined {
  const ext = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase();
  return ext ? EXT_MIME[ext] : undefined;
}

/** A file extension for a MIME type. */
export function extOf(mime: string): string {
  const found = Object.entries(EXT_MIME).find(([, m]) => m === mime);
  return found ? found[0] : (mime.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "bin");
}

/** True when the start of a file has a NUL byte: not a text file. */
export function isBinary(data: Uint8Array): boolean {
  return data.subarray(0, 8000).includes(0);
}

/** The first TEXT_LIMITS lines of a text. note tells where the cut is, when there is one. */
export function cutText(text: string): { body: string; note?: string } {
  const lines = text.split("\n");
  let body = lines.slice(0, TEXT_LIMITS.maxLines).join("\n");
  if (body.length > TEXT_LIMITS.maxChars) body = body.slice(0, TEXT_LIMITS.maxChars);
  if (body.length === text.length) return { body };
  return { body, note: `truncated at line ${body.split("\n").length} of ${lines.length}` };
}

/** The text of a PDF and its page count. */
export interface PdfText {
  text: string;
  pages: number;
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
  /** The text of a PDF (unpdf). Throws when it cannot read the file. */
  pdfText(path: string): Promise<PdfText>;
}

export interface PrepareOptions {
  /**
   * The sender is not the owner: documents are external content (05). Their text goes in
   * <untrusted> blocks and never as a PDF, and the session must enter guarded mode.
   */
  untrusted?: boolean;
}

export interface Prepared {
  input: UserInput;
  /** One line per file that changed or did not go to the model. Also in input.text. */
  notes: string[];
  /** The input has untrusted content: the caller puts the session in guarded mode. */
  untrusted?: boolean;
}

/**
 * After a turn that sent images, on an engine with keepsMedia: the engine session keeps them (the Agent
 * SDK history), so each next message sends them again and costs tokens. Only a new session removes them.
 */
export const MEDIA_HINT = "The images and PDF files stay in this session and go to the model again with each next message. Send /new when you are done with them.";

export const VIDEO_QUESTION =`This model cannot read video. Extract up to ${VIDEO_FRAMES_MAX} frames from each video with ffmpeg? The audio is not read.`;

const label = (m: Media) => m.name ?? m.path.split(/[/\\]/).pop() ?? m.path;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

type DocumentResult = { media: Media } | { block: string } | { note: string };

/**
 * A document as the model gets it: a PDF file (the model reads PDF and the sender is the owner),
 * or its text in a <file> block. A cut text names the file with the full text, for Read.
 */
async function prepareDocument(m: Media, accepts: MediaSupport, deps: PrepareDeps, untrusted: boolean): Promise<DocumentResult> {
  const name = label(m).replace(/"/g, "'");
  const raw = await readFile(m.path);
  const pdf = new TextDecoder().decode(raw.subarray(0, 5)) === "%PDF-";
  if (!pdf && isBinary(raw)) return { note: `[document ${name} was not read: the format ${m.mime} is not supported]` };

  let text = new TextDecoder().decode(raw);
  let full = m.path;
  const attrs = [`name="${name}"`];
  if (pdf) {
    const r = await deps.pdfText(m.path);
    if (accepts.pdf && !untrusted && r.pages <= PDF_PAGES_MAX) return { media: { ...m, mime: PDF_MIME } };
    if (!r.text.trim()) return { note: `[document ${name} was not read: the PDF has no text (a scan?)]` };
    text = r.text;
    full = `${m.path}.txt`;
    attrs.push(`pages="${r.pages}"`);
    if (accepts.pdf && !untrusted) attrs.push(`note="more than ${PDF_PAGES_MAX} pages: text only"`);
  }

  const { body, note } = cutText(text);
  if (note && !untrusted) {
    if (pdf) await writeFile(full, text);
    attrs.push(`truncated="${note}; the full text is in ${full}: use Read with offset to see the rest"`);
  } else if (note) attrs.push(`truncated="${note}"`);
  if (!untrusted) return { block: `<file ${attrs.join(" ")}>\n${body}\n</file>` };
  // The text cannot close the block itself.
  const safe = body.replace(/<\/(untrusted|file)/gi, "<\\/$1");
  return { block: `<untrusted source="document ${name}">\n<file ${attrs.join(" ")}>\n${safe}\n</file>\n</untrusted>` };
}

/**
 * The input for an engine that reads `accepts`. A video that the model cannot read becomes frames
 * only after the sender says yes: ffmpeg never runs without an answer. A document goes into the text,
 * or as a PDF file when the model reads PDF.
 */
export async function prepareInput(input: UserInput, accepts: MediaSupport, deps: PrepareDeps, o: PrepareOptions = {}): Promise<Prepared> {
  const media: Media[] = [];
  const notes: string[] = [];
  const blocks: string[] = [];
  const image = (m: Media) => accepts.image && IMAGE_MIMES.includes(m.mime);

  const videos = (input.media ?? []).filter((m) => m.kind === "video" && !accepts.video);
  // One question for all videos of the message.
  let convert: boolean | undefined;
  if (videos.length && accepts.image) convert = await deps.ask(VIDEO_QUESTION).catch(() => false);

  for (const m of input.media ?? []) {
    if (m.kind === "document") {
      try {
        const r = await prepareDocument(m, accepts, deps, Boolean(o.untrusted));
        if ("media" in r) media.push(r.media);
        else if ("block" in r) blocks.push(r.block);
        else notes.push(r.note);
      } catch (e) {
        notes.push(`[document ${label(m)} was not read: ${errorText(e)}]`);
      }
      continue;
    }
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
      notes.push(`[video ${label(m)} was not read: ${errorText(e)}]`);
    }
  }

  const text = [input.text, ...blocks, ...notes].filter(Boolean).join("\n\n");
  const untrusted = Boolean(o.untrusted && blocks.length);
  return { input: media.length ? { text, media } : { text }, notes, ...(untrusted ? { untrusted } : {}) };
}
