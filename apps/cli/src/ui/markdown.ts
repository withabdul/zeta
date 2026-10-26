import { colorOn } from "./theme";

// Markdown for the terminal with Bun's built-in renderer (Bun.markdown.ansi). No extra package (RAM, 00).

/** The text as ANSI markdown. Plain text when color is off (piped output, NO_COLOR). */
export function renderMarkdown(text: string, columns = process.stdout.columns || 80): string {
  if (!colorOn()) return text;
  return Bun.markdown.ansi(text, { columns: Math.max(20, columns - 1), hyperlinks: true }).replace(/\n+$/, "");
}
