import { CONFIG_PATH, loadConfig, saveConfig } from "@zeta/config";
import { checkTimeZone, formatDayTime, systemTimeZone, type Mode, type ToolSpec } from "@zeta/core";
import * as z from "zod";

// Zeta's own settings (~/.zeta/config.json) for the owner to change in a chat. Only keys that are
// safe to change in a chat are here: never telegram (owner, allowed senders). The tool names the
// file in `paths`, so the policy asks the owner before each change (05, D4).

const GET_MODES: Mode[] = ["assistant", "coding-discovery", "coding-edit"];
const SET_MODES: Mode[] = ["assistant", "coding-edit"];

const setArgs = z.object({
  timezone: z
    .string()
    .optional()
    .describe('The owner\'s IANA time zone, for example "America/New_York" for New York or Manhattan. "system" = the time zone of the machine.'),
  memoryAuto: z.boolean().optional().describe("true: after each turn, a small model saves lasting facts about the owner to memory."),
});

/** The settings tools. path is for tests. */
export function settingsTools(path = CONFIG_PATH, now = () => new Date()): ToolSpec[] {
  const summary = () => {
    const c = loadConfig(path);
    const tz = c.timezone ?? systemTimeZone();
    return [
      `timezone: ${c.timezone ?? `not set, the system time zone ${tz} is used`}`,
      `owner's time now: ${formatDayTime(now(), tz)}`,
      `memoryAuto: ${c.memoryAuto ? "on" : "off"}`,
    ].join("\n");
  };

  const get: ToolSpec<Record<string, never>> = {
    name: "settings_get",
    description: "Show Zeta's settings: the owner's time zone and the memory writer.",
    args: z.object({}),
    risk: "read",
    modes: GET_MODES,
    output: { maxLines: 10, keep: "head" },
    async run() {
      return { text: summary() };
    },
  };

  const set: ToolSpec<z.infer<typeof setArgs>> = {
    name: "settings_set",
    description:
      "Change Zeta's settings. Use it when the owner says they are in another place or time zone: the time zone in <context>, cron jobs and quiet hours follow this setting. Never change the system clock for this. The owner must approve.",
    args: setArgs,
    risk: "write-local",
    modes: SET_MODES,
    output: { maxLines: 10, keep: "head" },
    paths: () => [path],
    async run(a) {
      if (a.timezone === undefined && a.memoryAuto === undefined) return { text: "Give timezone or memoryAuto.", isError: true };
      let timezone: string | undefined;
      if (a.timezone !== undefined && a.timezone !== "system") {
        try {
          timezone = checkTimeZone(a.timezone);
        } catch (e) {
          return { text: (e as Error).message, isError: true };
        }
      }
      // "system" removes the key: saveConfig drops undefined values.
      saveConfig({ ...(a.timezone !== undefined ? { timezone } : {}), ...(a.memoryAuto !== undefined ? { memoryAuto: a.memoryAuto } : {}) }, path);
      return { text: `saved. Zeta applies it in a moment.\n${summary()}` };
    },
  };

  return [get, set];
}
