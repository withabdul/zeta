#!/usr/bin/env bun
import { loadConfig, loadKeys } from "@zeta/config";
import { Daemon } from "./daemon";

const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);

let daemon: Daemon;
try {
  daemon = new Daemon({ config: loadConfig(), keys: loadKeys(), log });
} catch (e) {
  console.error(`zeta daemon: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  log("stopping");
  await daemon.stop();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await daemon.start();
