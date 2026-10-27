import { PALETTE, gradient, paint } from "./theme";

// Start screen: logo, then the setup the session runs with.

const LOGO = ["╺━┓┏━╸╺┳╸┏━┓", "┏━┛┣╸  ┃ ┣━┫", "┗━╸┗━╸ ╹ ╹ ╹"];

export interface WelcomeInfo {
  version: string;
  provider: string;
  model?: string;
  effort?: string;
  mode: string;
  cwd: string;
  columns: number;
}

/** Cuts the middle out of a long path, so the start and the folder name stay. */
export function middle(text: string, max: number): string {
  if (text.length <= max) return text;
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  return `${text.slice(0, head)}…${text.slice(text.length - (keep - head))}`;
}

export function welcomeLines(o: WelcomeInfo): string[] {
  const rows: [string, string, Parameters<typeof paint>[1]][] = [
    ["model", `${o.provider} / ${o.model ?? "default"}${o.effort ? ` · effort ${o.effort}` : ""}`, "accent"],
    ["mode", o.mode, "section"],
    ["cwd", o.cwd, undefined],
  ];
  const label = 7;
  const want = Math.max(...rows.map(([, v]) => v.length)) + label + 4;
  const width = Math.max(30, Math.min(o.columns - 3, want, 72));
  const room = width - label - 4;
  const b = (t: string) => paint(t, "border");

  return [
    "",
    ...LOGO.map((l, i) => `  ${gradient(l, PALETTE.violet, PALETTE.teal)}${i === LOGO.length - 1 ? paint(`   v${o.version}`, "muted") : ""}`),
    "",
    b(`╭${"─".repeat(width - 2)}╮`),
    ...rows.map(([k, v, s]) => {
      const value = middle(v, room);
      return `${b("│")} ${paint(k.padEnd(label), "muted")}${paint(value, s)}${" ".repeat(room - value.length)} ${b("│")}`;
    }),
    b(`╰${"─".repeat(width - 2)}╯`),
    `  ${paint("/model".padEnd(8), "accent")}${paint("select a model", "muted")}`,
    `  ${paint("/".padEnd(8), "accent")}${paint("commands   ", "muted")}${paint("@", "accent")}${paint("  attach a file, image or video", "muted")}`,
    "",
  ];
}
