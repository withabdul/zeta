import { formatMinute, parseOwnerTime, type Mode, type ToolSpec } from "@zeta/core";
import * as z from "zod";
import type { Job, JobStore } from "./store";

// Scheduler tools (06). The agent makes follow-ups and cron jobs when the owner asks for them.
// Like agent creation (D4), a new job needs no approval: the owner sees it in the reply and in /jobs.
// A job made in guarded mode runs in guarded mode (05), so injected text cannot act freely later.

const MODES: Mode[] = ["assistant", "coding-discovery", "coding-edit", "background"];
const MAX_MINUTES = 366 * 24 * 60;

const scheduleArgs = z.object({
  prompt: z.string().min(1).describe("What to do when the task runs, complete enough to do without this conversation. Example: \"Check if the deploy of zeta-web finished and report the status.\""),
  in_minutes: z.number().int().min(1).max(MAX_MINUTES).optional().describe("One run, this many minutes from now."),
  at: z.string().optional().describe('One run at this time on the owner\'s clock (the date in <context>), "YYYY-MM-DDTHH:MM". An offset like "+07:00" is optional.'),
  cron: z.string().optional().describe('Repeating runs: a 5-field cron expression on the owner\'s clock (minute hour day-of-month month day-of-week). Example: "0 8 * * 1-5" = 08:00 on weekdays.'),
  priority: z.enum(["low", "normal", "urgent"]).optional().describe("low: the result can wait for a digest. urgent: the owner gets it also in quiet hours; use it only when the owner asks. Default normal."),
});
const idArgs = z.object({ id: z.string().min(1).describe("Job ID from list_scheduled.") });

/** One line per job. Times on the clock of tz (undefined = the system zone). */
export function jobLine(j: Job, tz?: string): string {
  const next = formatMinute(new Date(j.nextRun), tz);
  const when = j.kind === "cron" ? `cron "${j.cron}", next ${next}` : `once at ${next}`;
  const prompt = j.prompt.length > 80 ? `${j.prompt.slice(0, 80)}…` : j.prompt;
  const last = j.lastStatus ? `, last run ${j.lastStatus}` : "";
  return `${j.id} · ${when} · ${j.priority}${j.guarded ? " · guarded" : ""}${last} · ${prompt}`;
}

export function schedulerTools(store: JobStore, now = () => new Date()): ToolSpec[] {
  const schedule: ToolSpec<z.infer<typeof scheduleArgs>> = {
    name: "schedule_task",
    description:
      "Schedule a task for later: a follow-up (in_minutes or at) or a repeating task (cron). When it runs, you do the prompt in a background session and the result goes to the owner as a notice. Give exactly one of in_minutes, at, cron.",
    args: scheduleArgs,
    risk: "write-local",
    modes: MODES,
    output: { maxLines: 5, keep: "head" },
    async run(a, ctx) {
      const given = [a.in_minutes !== undefined, a.at !== undefined, a.cron !== undefined].filter(Boolean).length;
      if (given !== 1) return { text: "Give exactly one of in_minutes, at, cron.", isError: true };
      // The notices go back to the chat or topic where the owner asked.
      const common = { prompt: a.prompt, priority: a.priority, guarded: ctx.guarded, origin: ctx.origin };
      const tz = store.timeZone;
      let at: Date | undefined;
      if (a.at !== undefined) {
        at = parseOwnerTime(a.at, tz);
        if (!at) return { text: `at "${a.at}": use "YYYY-MM-DDTHH:MM", for example "2026-10-28T08:00".`, isError: true };
      } else if (a.in_minutes !== undefined) {
        at = new Date(now().getTime() + a.in_minutes * 60_000);
      }
      try {
        const job = at ? store.add({ kind: "once", at, ...common }) : store.add({ kind: "cron", cron: a.cron!, ...common });
        return { text: `scheduled: ${jobLine(job, tz)}` };
      } catch (e) {
        return { text: e instanceof Error ? e.message : String(e), isError: true };
      }
    },
  };

  const list: ToolSpec<Record<string, never>> = {
    name: "list_scheduled",
    description: "List the scheduled tasks: ID, when, priority, last result and prompt.",
    args: z.object({}),
    risk: "read",
    modes: MODES,
    output: { maxLines: 60, keep: "head" },
    async run() {
      const jobs = store.list();
      return { text: jobs.length ? jobs.map((j) => jobLine(j, store.timeZone)).join("\n") : "No scheduled tasks" };
    },
  };

  const cancel: ToolSpec<z.infer<typeof idArgs>> = {
    name: "cancel_scheduled",
    description: "Cancel a scheduled task, when the owner asks for it.",
    args: idArgs,
    risk: "write-local",
    modes: MODES,
    output: { maxLines: 5, keep: "head" },
    async run(a) {
      return store.remove(a.id) ? { text: `cancelled: ${a.id}` } : { text: `No scheduled task ${a.id}`, isError: true };
    },
  };

  return [schedule, list, cancel];
}
