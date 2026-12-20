import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import type { PaseoApi } from "@getpaseo/client";
import { ROLE_LABEL } from "../shared/roles";
import { createExclusive } from "./exclusive";
import { forget, readPauses } from "./loop-pause";
import { getRoles } from "./roles";

const file = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "role-orchestrator-periodic.json");
const boardFile = "/run/media/jesse/Files/Daz/state/board.sqlite";
const alerts = "/run/media/jesse/Files/Daz/bin/alerts";
const exec = promisify(execFile);

function registeredRoles(): Map<string, string> {
  const db = new DatabaseSync(boardFile, { readOnly: true });
  try {
    const rows = db.prepare("select role_id, agent_id from role_registry").all();
    return new Map(rows.map((row) => [String(row.role_id), String(row.agent_id)]));
  } finally {
    db.close();
  }
}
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
 * interval started. Only the registered, unarchived, non-closed agent for a role is eligible. A due idle agent gets the prompt and its interval restarts; a busy one
 * stays due (that is the single pending prompt) and is sent when it goes idle. Only the interval
 * start is persisted, so reloads lose nothing and no pass can send twice for one interval.
 */
export function runPass(paseo: PaseoApi, now = Date.now()): Promise<void> {
  return exclusive(async () => {
    const [{ roles }, firstPage, since, pauses] = await Promise.all([getRoles(), paseo.agents.list(), load(), readPauses()]);
    const entries = [...firstPage.entries];
    let cursor = firstPage.pageInfo?.nextCursor;
    while (cursor) {
      const page = await paseo.agents.list({ page: { limit: 100, cursor } });
      entries.push(...page.entries);
      cursor = page.pageInfo?.nextCursor;
    }
    // A pause belongs to an unarchived agent: archived ones (and deleted ones, when the list is complete) lose theirs.
    // "Closed" only means Paseo released the idle runtime; the agent still exists and keeps its pause and schedule.
    const listed = new Set(entries.map(({ agent }) => agent.id));
    const stale = entries.filter(({ agent }) => agent.archivedAt).map(({ agent }) => agent.id);
    stale.push(...Object.keys(pauses).filter((id) => !listed.has(id)));
    if (stale.some((id) => pauses[id])) await forget(stale);
    // An unreadable registry suppresses sends and raises the same missing-holder alerts.
    let registered: Map<string, string>;
    try { registered = registeredRoles(); }
    catch (error) { console.error("Role registry unavailable", error); registered = new Map(); }
    const missing = roles.filter((role) => role.periodicPrompt?.enabled && role.periodicPrompt.prompt.trim() &&
      !entries.some(({ agent }) => agent.id === registered.get(role.id) && agent.labels?.[ROLE_LABEL] === role.id &&
        !agent.archivedAt && ["running", "idle", "initializing"].includes(agent.status)))
      .map((role) => `No live registered holder for ${role.name}; that role's agent should run bin/board register-role '${role.name}'.`);
    await exec(alerts, ["record", "role-registry", "machine", "--no-deliver", ...((missing.length ? missing : [""]).flatMap((text) => ["--text", text]))], { timeout: 30_000 });
    const next: Since = {};
    let changed = false;
    for (const { agent } of entries) {
      const role = roles.find((candidate) => candidate.id === agent.labels?.[ROLE_LABEL]);
      const schedule = role?.periodicPrompt;
      if (!schedule?.enabled || !schedule.prompt.trim() || agent.archivedAt || agent.status === "closed" || !role || registered.get(role.id) !== agent.id) continue;
      let start = since[agent.id];
      if (start === undefined) { start = now; changed = true; }
      // A paused loop sends nothing; its interval restarts when it is resumed (restartInterval).
      if (!pauses[agent.id] && now >= start + schedule.minutes * 60_000 && agent.status === "idle") {
        try {
          await paseo.agents.ref(agent.id).send(schedule.prompt, { messageId: `${PERIODIC_MESSAGE_PREFIX}${randomUUID()}` });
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
