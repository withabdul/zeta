import type { ApprovalRequest } from "@zeta/core";
import { readLine, type LiveInput } from "../input/editor";
import { approvalText } from "../ui/format";
import { paint } from "../ui/theme";
import type { ToolLog } from "../views/tool-log";
import { closeTranscript, openTranscript, say, transcriptOpen } from "../views/transcript";

export const dim = (t: string) => paint(t, "muted");
export const err = (t: string) => paint(t, "err");
/** "label: value" with the value in the accent color. */
export const info = (label: string, value: string) => `${dim(`${label}:`)} ${paint(value, "accent")}`;

/** Owns the terminal while the REPL runs: the live input line, the Ctrl+O transcript and approval prompts. */
export class Screen {
  /** The input line while a turn runs; undefined between turns. */
  live: LiveInput | undefined;
  /** Resolves when the Ctrl+O transcript closes; undefined while it is not open. */
  viewing: Promise<void> | undefined;
  private readonly tools: ToolLog;

  constructor(tools: ToolLog) {
    this.tools = tools;
  }

  /** Prints above the prompt while it waits for the owner (background work such as the memory writer). */
  idle: ((text: string) => void) | undefined;

  /** Prints above the input line while a turn runs, or above the waiting prompt. */
  show = (text: string) => {
    if (transcriptOpen()) return say(text);
    if (this.live) return this.live.print(text);
    if (this.idle) return this.idle(text);
    say(text);
  };

  setIdle = (print: ((text: string) => void) | undefined) => {
    this.idle = print;
  };

  showTranscript = () => {
    if (this.viewing) return this.viewing;
    // The transcript reads the keys itself; the input line comes back when it closes.
    const input = this.live;
    input?.pause();
    return (this.viewing = openTranscript(this.tools).finally(() => {
      this.viewing = undefined;
      input?.resume();
    }));
  };

  approve = async (r: ApprovalRequest): Promise<boolean> => {
    // The prompt needs the normal screen and its own keys.
    closeTranscript();
    const input = this.live;
    input?.pause();
    const [head, ...rest] = approvalText(r).split("\n");
    console.log([paint(`⚠ ${head}`, "warn"), ...rest].join("\n"));
    const answer = await readLine(paint("allow? [y/N] ", "warn"));
    input?.resume();
    return /^y(es)?$/i.test(answer?.trim() ?? "");
  };

  /** A yes/no question to the owner (example: frames of a video). Same prompt as an approval. */
  ask = async (question: string): Promise<boolean> => {
    closeTranscript();
    const input = this.live;
    input?.pause();
    console.log(paint(`? ${question}`, "warn"));
    const answer = await readLine(paint("yes? [y/N] ", "warn"));
    input?.resume();
    return /^y(es)?$/i.test(answer?.trim() ?? "");
  };
}
