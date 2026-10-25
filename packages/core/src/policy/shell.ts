const SUBSHELL = /\$\(([^()]*)\)|`([^`]*)`/g;

/**
 * Splits a command line into simple commands, so every part is checked (05).
 * Separators: ; & | and newline. Subshell contents are added as extra parts.
 * Conservative: an odd split gives more parts to check, never fewer.
 */
export function splitShell(command: string): string[] {
  const parts: string[] = [];
  for (const m of command.matchAll(SUBSHELL)) parts.push(...splitShell(m[1] ?? m[2] ?? ""));

  let cur = "";
  let quote: string | null = null;
  const push = () => {
    const t = cur.trim();
    if (t) parts.push(t);
    cur = "";
  };
  for (const c of command) {
    if (quote) {
      if (c === quote) quote = null;
      cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      cur += c;
    } else if (c === ";" || c === "&" || c === "|" || c === "\n") {
      push();
    } else {
      cur += c;
    }
  }
  push();
  return parts;
}

/** Splits one simple command into words. Quotes are removed. */
export function tokenize(part: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let quoted = false;
  for (const c of part) {
    if (quote) {
      if (c === quote) quote = null;
      else cur += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      quoted = true;
    } else if (/\s/.test(c)) {
      if (cur || quoted) out.push(cur);
      cur = "";
      quoted = false;
    } else {
      cur += c;
    }
  }
  if (cur || quoted) out.push(cur);
  return out;
}

/** Drops `sudo` and `VAR=value` prefixes. */
export function commandWords(part: string): string[] {
  const words = tokenize(part);
  while (words.length && (words[0] === "sudo" || /^\w+=/.test(words[0]!))) words.shift();
  return words;
}
