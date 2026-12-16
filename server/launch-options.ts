import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { MODEL_LABEL, ROLE_LABEL, type Role } from "../shared/roles";
import { getRoles } from "./roles";

/** Providers whose launch command is Pi, which reads PI_CACHE_RETENTION and its settings directory. */
const PI_PROVIDERS = new Set(["pi", "pi-worker"]);

export type CacheRetention = "short" | "long";

/** Coordinators run long, so their cache is worth keeping; everything else defaults to the short lifetime. */
export function effectiveCacheRetention(role: Pick<Role, "promptCacheRetention" | "delegation">): CacheRetention {
  return role.promptCacheRetention ?? (role.delegation.enabled ? "long" : "short");
}

/**
 * Environment that gives a launch the role's prompt-cache lifetime. Pi maps `long` to one hour on
 * Anthropic and 24 hours on OpenAI. Other providers expose no such switch: codex has no setting for
 * it, so the option does nothing there.
 */
export function cacheEnv(provider: string, retention: CacheRetention): Record<string, string> {
  return PI_PROVIDERS.has(provider) && retention === "long" ? { PI_CACHE_RETENTION: "long" } : {};
}

/** Tokens Pi keeps free before it compacts: the window minus the trigger. Null when normal compaction applies. */
export function compactionReserve(windowTokens: number | null, triggerTokens: number | null): number | null {
  if (!windowTokens || !triggerTokens || triggerTokens >= windowTokens) return null;
  return windowTokens - triggerTokens;
}

const piHome = () => process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");

/** Context windows known to Pi, including custom models. Custom definitions override the catalog. */
async function piContextWindows(): Promise<Map<string, number>> {
  const windows = new Map<string, number>();
  const collect = (provider: string, models: unknown) => {
    if (!Array.isArray(models)) return;
    for (const entry of models) {
      if (entry && typeof entry.id === "string" && Number.isSafeInteger(entry.contextWindow) && entry.contextWindow > 0) {
        windows.set(`${provider}/${entry.id}`, entry.contextWindow);
      }
    }
  };
  try {
    const store = JSON.parse(await readFile(join(piHome(), "models-store.json"), "utf8")) as Record<string, { models?: unknown }>;
    for (const [provider, value] of Object.entries(store)) collect(provider, value?.models);
  } catch { /* no catalog */ }
  try {
    const custom = JSON.parse(await readFile(join(piHome(), "models.json"), "utf8")) as { providers?: Record<string, { models?: unknown }> };
    for (const [provider, value] of Object.entries(custom.providers ?? {})) collect(provider, value?.models);
  } catch { /* no custom models */ }
  return windows;
}

export async function piContextWindow(model: string): Promise<number | null> {
  const windows = await piContextWindows();
  if (model.includes("/")) return windows.get(model) ?? null;
  return [...windows].find(([key]) => key.slice(key.indexOf("/") + 1) === model)?.[1] ?? null;
}

const piAgentDirRoot = () => join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "role-orchestrator-pi-agent");

/**
 * The generated directories hold a copy of the user's Pi settings, so only the user may read them:
 * directories 0700 and `settings.json` 0600, whatever the umask was when an older copy was made.
 * Runs at plugin load; a directory that does not exist yet is created private by `piAgentDirWithReserve`.
 */
export async function securePiAgentDirs(): Promise<void> {
  const root = piAgentDirRoot();
  let names: string[];
  try { names = await readdir(root); } catch { return; }
  await chmod(root, 0o700).catch(() => undefined);
  for (const name of names) {
    const dir = join(root, name);
    await chmod(dir, 0o700).catch(() => undefined);
    await chmod(join(dir, "settings.json"), 0o600).catch(() => undefined);
  }
}

/**
 * Pi has no per-session switch for compaction, only settings files, so a launch with a trigger gets
 * its own agent directory: every entry of the user's Pi directory linked in (credentials, sessions,
 * packages stay shared) except `settings.json`, which is the user's file plus a per-model reserve.
 * The directory is keyed by its content, so agents with the same setting share one.
 */
export async function piAgentDirWithReserve(model: string, reserveTokens: number, reserves: ReadonlyMap<string, number> = new Map([[model, reserveTokens]])): Promise<string> {
  const base = piHome();
  const key = createHash("sha256").update(`${base}\n${model}\n${reserveTokens}\n${JSON.stringify([...reserves].sort(([a], [b]) => a.localeCompare(b)))}`).digest("hex").slice(0, 16);
  const dir = join(piAgentDirRoot(), key);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(piAgentDirRoot(), 0o700);
  await chmod(dir, 0o700);
  let settings: Record<string, any> = {};
  try { settings = JSON.parse(await readFile(join(base, "settings.json"), "utf8")); } catch { /* no user settings */ }
  const compaction = { ...(settings.compaction ?? {}) };
  compaction.modelOverrides = { ...(compaction.modelOverrides ?? {}) };
  for (const [key, reserve] of reserves) {
    compaction.modelOverrides[key] = { ...(compaction.modelOverrides[key] ?? {}), reserveTokens: reserve };
  }
  // Written private and swapped in whole, so a copy an older version made with looser permissions is replaced too.
  const target = join(dir, "settings.json");
  const temporary = `${target}.tmp-${process.pid}-${randomUUID()}`;
  await writeFile(temporary, `${JSON.stringify({ ...settings, compaction }, null, 2)}\n`, { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, target);
  const existing = new Set(await readdir(dir));
  for (const name of await readdir(base)) {
    if (name === "settings.json" || existing.has(name) || /\.(tmp|bak.*)$/.test(name)) continue;
    await symlink(join(base, name), join(dir, name)).catch(() => undefined);
  }
  return dir;
}

/** Environment a role adds to its agent's launch: cache lifetime and, on Pi, the compaction trigger. */
export async function roleLaunchEnv(role: Role, provider: string, launchedModel: string): Promise<Record<string, string>> {
  const env = cacheEnv(provider, effectiveCacheRetention(role));
  if (!PI_PROVIDERS.has(provider)) return env;
  const trigger = role.compaction.triggerTokens;
  if (!trigger) return env;
  const windows = await piContextWindows();
  // The saved window belongs to the role's configured model, not a launch-time override.
  if (!windows.has(role.model) && role.compaction.contextWindowTokens) windows.set(role.model, role.compaction.contextWindowTokens);
  // Preserve the existing launch-override behavior when its window is not in Pi's catalog.
  if (!windows.has(launchedModel) && role.compaction.contextWindowTokens) windows.set(launchedModel, role.compaction.contextWindowTokens);
  const reserves = new Map<string, number>();
  for (const [model, window] of windows) {
    const reserve = compactionReserve(window, trigger);
    if (reserve !== null) reserves.set(model, reserve);
  }
  if (reserves.size) {
    const first = reserves.entries().next().value!;
    env.PI_CODING_AGENT_DIR = await piAgentDirWithReserve(launchedModel, first[1], reserves);
  }
  return env;
}

/** Applies the role's options to a session open. Agents without a role label are untouched. */
export async function applyRoleLaunchOptions<R extends { provider: string; labels: Readonly<Record<string, string>>; env: Record<string, string> }>(request: R): Promise<R> {
  const roleId = request.labels[ROLE_LABEL];
  if (!roleId) return request;
  const role = (await getRoles()).roles.find((candidate) => candidate.id === roleId);
  if (!role) return request;
  const env = await roleLaunchEnv(role, request.provider, request.labels[MODEL_LABEL] ?? role.model);
  return Object.keys(env).length ? { ...request, env: { ...request.env, ...env } } : request;
}
