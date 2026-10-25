import { writeSync } from "node:fs";
import { format } from "node:util";

// Bun on Windows: process.stdout.write is async and console.log is not, so their text can reach the
// terminal out of order. The cursor then stays on the prompt and typed text shows only after Enter.
// On a terminal, all output goes straight to the file descriptor, in order.

function writeAll(fd: number, data: string | Uint8Array) {
  const buf = typeof data === "string" ? Buffer.from(data) : data;
  for (let at = 0; at < buf.length; ) at += writeSync(fd, buf, at);
}

function syncStream(stream: NodeJS.WriteStream, fd: number) {
  stream.write = ((data: string | Uint8Array, enc?: unknown, cb?: unknown) => {
    writeAll(fd, data);
    const done = typeof enc === "function" ? enc : cb;
    if (typeof done === "function") done();
    return true;
  }) as typeof stream.write;
}

/** Makes stdout, stderr and console output synchronous when they go to a terminal. */
export function syncTerminalOutput() {
  if (process.stdout.isTTY) {
    syncStream(process.stdout, 1);
    console.log = (...args: unknown[]) => writeAll(1, `${format(...args)}\n`);
  }
  if (process.stderr.isTTY) {
    syncStream(process.stderr, 2);
    console.error = (...args: unknown[]) => writeAll(2, `${format(...args)}\n`);
  }
}
