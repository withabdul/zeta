// Zeta colors (24-bit). Off when NO_COLOR is set or stdout is not a terminal (no-color.org).

export interface Spec {
  fg?: string;
  bg?: string;
  bold?: boolean;
}

export const PALETTE = {
  violet: "#a78bfa",
  violetDeep: "#5b21b6",
  violetDim: "#6d5ba8",
  teal: "#2dd4bf",
  gold: "#e5c07b",
  green: "#4ade80",
  red: "#f87171",
  muted: "#8b8ba3",
  text: "#f5f3ff",
} as const;

export const ROLES = {
  accent: { fg: PALETTE.violet },
  title: { fg: PALETTE.violet, bold: true },
  border: { fg: PALETTE.violetDim },
  head: { fg: PALETTE.teal, bold: true },
  headDim: { fg: PALETTE.muted, bold: true },
  /** Selected row in the focused panel: a full-width bar. */
  bar: { fg: PALETTE.text, bg: PALETTE.violetDeep, bold: true },
  /** Selected row in a panel without focus. */
  selDim: { fg: PALETTE.violet, bold: true },
  section: { fg: PALETTE.teal, bold: true },
  price: { fg: PALETTE.gold },
  warn: { fg: PALETTE.gold, bold: true },
  ok: { fg: PALETTE.green },
  err: { fg: PALETTE.red },
  muted: { fg: PALETTE.muted },
  bold: { bold: true },
} satisfies Record<string, Spec>;

export type Role = keyof typeof ROLES;

let enabled = !process.env.NO_COLOR && Boolean(process.stdout.isTTY);

/** Test seam, and for callers that know better. */
export function setColor(on: boolean) {
  enabled = on;
}
export const colorOn = () => enabled;

function rgb(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}`;
}

/** SGR codes for the specs, later ones win. Empty when color is off. */
export function sgr(...specs: (Role | Spec | undefined)[]): string {
  if (!enabled) return "";
  const s: Spec = Object.assign({}, ...specs.map((x) => (typeof x === "string" ? ROLES[x] : x)));
  const codes: string[] = [];
  if (s.bold) codes.push("1");
  if (s.fg) codes.push(`38;2;${rgb(s.fg)}`);
  if (s.bg) codes.push(`48;2;${rgb(s.bg)}`);
  return codes.length ? `\x1b[${codes.join(";")}m` : "";
}

export const RESET = () => (enabled ? "\x1b[0m" : "");

export function paint(text: string, ...specs: (Role | Spec | undefined)[]): string {
  const open = sgr(...specs);
  return open ? `${open}${text}\x1b[0m` : text;
}

/** Each character a step from one color to the other. */
export function gradient(text: string, from: string, to: string, bold = true): string {
  if (!enabled) return text;
  const [a, b] = [from, to].map((h) => rgb(h).split(";").map(Number)) as [number[], number[]];
  const chars = [...text];
  const out = chars.map((ch, i) => {
    if (ch === " ") return ch;
    const t = chars.length > 1 ? i / (chars.length - 1) : 0;
    const c = a.map((v, k) => Math.round(v + (b[k]! - v) * t));
    return `\x1b[${bold ? "1;" : ""}38;2;${c.join(";")}m${ch}`;
  });
  return `${out.join("")}\x1b[0m`;
}

export const stripAnsi = (t: string) => t.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
