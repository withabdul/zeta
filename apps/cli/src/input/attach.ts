import { mediaKind, mimeOfPath, type Media } from "@zeta/core";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";

// "@path" in a prompt attaches the file content, after a policy check (05).
// An image or a video becomes media of the turn; the engine decides what the model gets.

export const ATTACH_LIMITS = { maxLines: 500, maxChars: 100_000, maxMediaBytes: 20 * 1024 * 1024 };

export interface AttachResult {
  prompt: string;
  /** Images and videos of the prompt. */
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
  const lines = text.split("\n");
  let body = lines.slice(0, ATTACH_LIMITS.maxLines).join("\n");
  if (body.length > ATTACH_LIMITS.maxChars) body = body.slice(0, ATTACH_LIMITS.maxChars);
  if (body.length === text.length) return { body };
  const shown = body.split("\n").length;
  return { body, note: `truncated at line ${shown} of ${lines.length}; use Read with offset to see the rest` };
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
    if (raw.subarray(0, 8000).includes(0)) {
      notes.push(`not attached: ${mention} (binary file)`);
      continue;
    }
    const { body, note } = cut(raw.toString("utf8"));
    blocks.push(`<file path="${mention}"${note ? ` note="${note}"` : ""}>\n${body}\n</file>`);
    notes.push(`attached: ${mention}${note ? ` (${note})` : ""}`);
  }

  return { prompt: blocks.length ? `${text}\n\n${blocks.join("\n\n")}` : text, media, notes };
}
