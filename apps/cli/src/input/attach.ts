import { cutText, isBinary, mediaKind, mimeOfPath, TEXT_LIMITS, type Media } from "@zeta/core";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";

// "@path" in a prompt attaches the file content, after a policy check (05).
// An image, a video or a PDF becomes media of the turn; the engine decides what the model gets.

export const ATTACH_LIMITS = { ...TEXT_LIMITS, maxMediaBytes: 20 * 1024 * 1024 };

export interface AttachResult {
  prompt: string;
  /** Images, videos and PDF files of the prompt. */
  media: Media[];
  /** One line per mention that Zeta attached or did not attach. */
  notes: string[];
}

export type ReadCheck = (absPath: string) => Promise<{ allow: boolean; reason?: string }>;

export function mentions(text: string): string[] {
  return [...new Set([...text.matchAll(/(?:^|\s)@(\S+)/g)].map((m) => m[1]!))];
}

function absolute(path: string, cwd: string): string {
  return path.startsWith("~") ? resolve(homedir(), path.slice(1).replace(/^[/\\]/, "")) : resolve(cwd, path);
}

function cut(text: string): { body: string; note?: string } {
  const { body, note } = cutText(text);
  return note ? { body, note: `${note}; use Read with offset to see the rest` } : { body };
}

export async function attachMentions(text: string, cwd: string, check: ReadCheck): Promise<AttachResult> {
  const blocks: string[] = [];
  const media: Media[] = [];
  const notes: string[] = [];

  for (const mention of mentions(text)) {
    const path = absolute(mention, cwd);
    let stat;
    try {
      stat = statSync(path);
    } catch {
      continue; // Not a path (for example an @name). Keep it as text.
    }
    if (!stat.isFile()) continue; // Directories stay as text; the model can list them.

    const decision = await check(path);
    if (!decision.allow) {
      notes.push(`not attached: ${mention} (${decision.reason ?? "denied"})`);
      continue;
    }
    const mime = mimeOfPath(path);
    const kind = mime && mediaKind(mime);
    if (mime && kind) {
      if (stat.size > ATTACH_LIMITS.maxMediaBytes) {
        notes.push(`not attached: ${mention} (${kind} is larger than 20 MB)`);
        continue;
      }
      media.push({ kind, path, mime, name: basename(path) });
      notes.push(`attached ${kind}: ${mention}`);
      continue;
    }
    const raw = readFileSync(path);
    if (isBinary(raw)) {
      notes.push(`not attached: ${mention} (binary file)`);
      continue;
    }
    const { body, note } = cut(raw.toString("utf8"));
    blocks.push(`<file path="${mention}"${note ? ` note="${note}"` : ""}>\n${body}\n</file>`);
    notes.push(`attached: ${mention}${note ? ` (${note})` : ""}`);
  }

  return { prompt: blocks.length ? `${text}\n\n${blocks.join("\n\n")}` : text, media, notes };
}
