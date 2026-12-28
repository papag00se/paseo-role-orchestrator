import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { PaseoApi } from "@getpaseo/client";
import { ROLE_LABEL } from "../shared/roles";
import { createExclusive } from "./exclusive";
import { forget, readPauses } from "./loop-pause";
import { getRoles } from "./roles";

const file = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "role-orchestrator-periodic.json");
export const TICK_MS = 15_000;
/**
 * Every periodic prompt is sent with a message ID starting with this, and Paseo keeps it on the
 * user-message row of the turn it starts. That is how the plugin tells its own pings from real prompts.
 */
export const PERIODIC_MESSAGE_PREFIX = "role-orchestrator-periodic:";

/** Per agent: when the interval last started (discovery or last send), epoch ms. Due = since + minutes. */
type Since = Record<string, number>;

async function load(): Promise<Since> {
  try {
    const parsed = JSON.parse(await readFile(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

// The pass and an interval restart both read-modify-write the file; one at a time keeps both writes.
const exclusive = createExclusive();

async function save(since: Since): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${randomUUID()}`;
  await writeFile(temporary, `${JSON.stringify(since, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, file);
}

/**
 * One scheduling pass. An unarchived agent whose role has a periodic prompt is due `minutes` after its
 * interval started. A due agent that is idle, or closed (sending reopens it), gets the prompt and its interval restarts; a busy one
 * stays due (that is the single pending prompt) and is sent when it goes idle. Only the interval
 * start is persisted, so reloads lose nothing and no pass can send twice for one interval.
 */
export function runPass(paseo: PaseoApi, now = Date.now()): Promise<void> {
  return exclusive(async () => {
    const [{ roles }, { entries, pageInfo }, since, pauses] = await Promise.all([getRoles(), paseo.agents.list(), load(), readPauses()]);
    // A pause belongs to an unarchived agent: archived ones (and deleted ones, when the list is complete) lose theirs.
    // "Closed" only means Paseo released the idle runtime; the agent still exists and keeps its pause and schedule.
    const listed = new Set(entries.map(({ agent }) => agent.id));
    const stale = entries.filter(({ agent }) => agent.archivedAt).map(({ agent }) => agent.id);
    if (!pageInfo?.nextCursor) stale.push(...Object.keys(pauses).filter((id) => !listed.has(id)));
    if (stale.some((id) => pauses[id])) await forget(stale);
    const next: Since = {};
    let changed = false;
    for (const { agent } of entries) {
      const role = roles.find((candidate) => candidate.id === agent.labels?.[ROLE_LABEL]);
      const schedule = role?.periodicPrompt;
      if (!schedule?.enabled || !schedule.prompt.trim() || agent.archivedAt) continue;
      let start = since[agent.id];
      if (start === undefined) { start = now; changed = true; }
      // A paused loop sends nothing; its interval restarts when it is resumed (restartInterval).
      if (!pauses[agent.id] && now >= start + schedule.minutes * 60_000 && (agent.status === "idle" || agent.status === "closed")) {
        try {
          await paseo.agents.ref(agent.id).send(schedule.prompt, { messageId: `${PERIODIC_MESSAGE_PREFIX}${randomUUID()}`, activeTurnBehavior: "queue" });
          start = now;
          changed = true;
        } catch (error) {
          console.error("Periodic prompt failed", { agentId: agent.id, error });
        }
      }
      next[agent.id] = start;
    }
    if (changed || Object.keys(since).length !== Object.keys(next).length) await save(next);
  });
}

/** Start a fresh interval for one agent now, so a resumed loop does not ping the moment it wakes. */
export function restartInterval(agentId: string, now = Date.now()): Promise<void> {
  return exclusive(async () => {
    const since = await load();
    if (since[agentId] !== undefined) await save({ ...since, [agentId]: now });
  });
}

/** Runs a pass on a timer once any lifecycle event or RPC has handed over a daemon connection. */
export function installPeriodicPrompts() {
  let paseo: PaseoApi | undefined;
  let running = false;
  const timer = setInterval(async () => {
    if (!paseo || running) return;
    running = true;
    try { await runPass(paseo); } catch (error) { console.error("Periodic prompt pass failed", { error }); } finally { running = false; }
  }, TICK_MS);
  timer.unref?.();
  return { connect: (api: PaseoApi) => { paseo = api; }, close: () => clearInterval(timer) };
}
