/**
 * Splits text into parts of at most max characters, for channel message limits.
 * Splits at a blank line, then at a line end, then at a space. A part without one of them is cut at max.
 */
export function splitText(text: string, max: number): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const head = rest.slice(0, max + 1);
    let cut = head.lastIndexOf("\n\n");
    if (cut <= 0) cut = head.lastIndexOf("\n");
    if (cut <= 0) cut = head.lastIndexOf(" ");
    if (cut <= 0) cut = max;
    parts.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}
