# Paseo Role Orchestrator

A trusted local Paseo plugin for reusable, provider-neutral agent roles. Requires Paseo 0.14.x on both the daemon and connected app.

## Paseo 0.14 compatibility

- `@getpaseo/plugin`, `@getpaseo/client`, and `@getpaseo/protocol` development dependencies are pinned to 0.14.0. The manifest declares only a lower bound; never an upper bound.
- The client uses supported settings screens, contextual workspace panels, and a global Command Center action. There are no legacy `addSurface`, `addSidebarItem`, or composer registrations to migrate. `PluginSurfaceProps` remains the documented settings-screen contract in 0.11.2.
- Modal forms use host-provided `TextInput` for native sheet keyboard handling and a single scroll owner (`Modal.Content`). Panel lists use the host-provided `ScrollView`.
- Role catalog, failure evidence, and delegation credentials retain their existing storage paths and formats. No settings migration or reset is performed.
- Reload only this installation with `paseo plugin reload paseo-role-orchestrator`; do not remove it or restart the daemon.

Validation on 0.14.0 SDK (2026-10-31): typecheck and all 71 tests passed; live reload is checked after the desktop upgrade.

Validation on 0.11.2: typecheck and all 63 tests passed. Live reload reported `running` with no current load error, and logs recorded `Plugin ready`. Read-only RPC checks returned all four existing roles and configured gate settings; an invalid role launch was correctly rejected without creating an agent. Client contract tests exercise settings navigation and wide/compact role-editor rendering with host primitives, but are not a real-device visual test. Completion tests use mocked providers; no live judge model turn was started during migration.

`npm audit` reports 22 development-tree advisories (5 moderate, 16 high, 1 critical), mainly in the pinned React Native tooling. These dependencies are not shipped as plugin runtime modules: Paseo supplies the UI runtime. Upgrading the host UI stack is outside this plugin migration.

## Included

- Persisted daemon-local role catalog.
- Role settings: provider, model, reasoning level, optional provider mode, a parent-facing delegation description, and system prompt.
- Per-role delegation policy: `Can invoke other roles`, an allowed-child-role checklist, and a mutually exclusive child-context policy: none, the complete unedited parent timeline, or a summary that the parent session writes itself. Parent roles receive an appended delegation appendix containing only their allowed child names/descriptions and the relevant built-in Paseo child-management tools.
- Root-role launcher in the workspace `Roles` panel.
- Child-role launcher in an agent's `Child roles` panel, restricted to that parent role's checklist.
- Real Paseo parent/child relationships and role labels.
- A live workspace role-agent hierarchy that opens the regular Paseo agent chat on selection.
- In the local development checkout, completion checking is opt-in and requires the Juke plugin. The standalone package deployed on sakura does not contain this integration. A role's **Check completion of the whole ask** setting (`delegation.completionGateEnabled`, stored unchanged) is published to Juke's public profile file, `plugin-data/juke-profiles.json`, as `{"labels": {"paseo-role-orchestrator.role-id": {"<roleId>": "strict"}}}`, or `{"profile": "strict", "judge": {...}}` when a completion judge is set. It is rewritten whenever roles or the judge change and at plugin load, so agents launched before a role was switched on are covered too. Juke judges those agents exactly like any other agent plus a whole-ask check; see Juke's reference. The **Completion judge** settings page (provider, model, reasoning) chooses the model; by default each agent is judged by its own model. It is stored in the former gate's settings file, `plugin-data/role-orchestrator-completion-gate.json`, so an existing gate judge choice carries over; that file's old `modeId` and `prompt` fields are ignored.

Run client compatibility, extraction, summarization, and lifecycle integration tests with `npm test` on Node with TypeScript stripping and `registerHooks` support (Node 22.18+). Integration tests cover missing model-window metadata, all verdict dispositions, overflow recovery, stale results, failed parent turns, prose-wrapped verdict extraction, the constrained malformed-verdict retry, and the fail-closed continuation with preserved raw judge output. Provider responses are mocked; these tests do not replace a live model smoke test.

The task text entered when launching an agent is separate from the role's persistent system prompt. Full-context delegation attaches every canonical timeline entry without truncation; if that exceeds the child model's context window, the provider error is preserved. Summary delegation uses no other agent: `launch_role` with a summary context and no `contextSummary` launches nothing and tells the parent to write the summary from its own session and call `launch_role` again with the same arguments plus `contextSummary`, which is attached to the child's prompt. A launch from the Child roles panel has no parent in a tool call, so it attaches the placeholder `<no summary - initial turn, launched manually from the Child roles panel>` instead of failing. The parent already holds its whole session, so nothing else reads the timeline and no extra permissions or tokens are involved.

## Permission behavior

This plugin does not modify provider modes, permission prompts, approval policies, or Paseo's permission handling.

## Delegation

The [suggested Supervisor prompt](prompts/supervisor.md) requires a Coder child for substantive agentic coding, keeps implementation and related tests with one owner, and uses additional children for independent work or risk-appropriate review. It discourages per-step approval gates and duplicate verification. This is prompt guidance, not a new runtime restriction or an automatically installed default for user-owned roles.

Role edits apply to subsequent launches. Existing agents retain their captured system prompt unless explicitly updated; saving a role does not restart agents or rewrite their sessions.

Every role launch runs through one server-side path. By default, the child receives the role's operating contract as its system prompt, its configured provider/model/reasoning/mode, the role label, the Paseo parent/child link, placement in the parent's own workspace and working tree, and any configured inherited parent context.

Parent roles delegate with the plugin's own `launch_role` tool. It is served over MCP from the plugin process and attached per agent, so only agents this plugin launched can see it; the credential in that agent's configuration identifies the calling parent, which is how the allowed-role checklist is enforced in code rather than in prose. `list_roles` returns the permitted catalog with IDs, provider/model, settings and inherited-context defaults. The tools are always loaded; exact tool preapproval is applied on providers that support it. A child that may itself delegate is issued its own credential during the launch.

`launch_role` and the `roles.launch` plugin RPC accept optional `model` and `thinkingOptionId` overrides for that launch only. `model` is the model ID within the role's existing provider, including any model namespace (for example `openai/gpt-6.1-terra` for Pi); it does not change the provider. `thinkingOptionId` is a reasoning option ID such as `high`; pass `null` to use the provider default. Omitted fields retain the role defaults independently, so when changing models choose a compatible reasoning level too. Use Paseo's `list_models` for available IDs and options. The launch result from `launch_role` reports the requested effective provider/model and reasoning setting. The saved role, its mode, permissions, context rules and instructions are not changed. Providers handle model and reasoning compatibility; an accepted launch does not independently prove that a provider honored those settings.

Paseo's built-in `create_agent` has no `roleId` or `systemPrompt` argument, so it cannot perform that launch. The appended parent prompt therefore leads with `launch_role`, and retains the exact role-equivalent `create_agent` recipe—role ID, provider, settings, required label, operating contract, and the parent's own `workspaceId`—only as a fallback for sessions where the tool is unavailable.

The remaining gap is honest: a parent can still call generic `create_agent` directly. Preventing that needs a per-agent tool policy. Paseo's `ProviderPaseoToolsPolicy` (`enabled`, `disabledTools`) resolves per provider and daemon-wide, so disabling `create_agent` for one Supervisor would disable it for every agent on that provider. The plugin does not pretend otherwise, and does not race to archive an already-started unauthorized child.

## Restricting subagent communication

The role setting **Subagents can only message this agent** (`delegation.restrictChildCommunication`, Delegation section of the role editor) makes every subagent of an agent launched from that role a *worker*: it must run on the `pi-worker` provider, has no Paseo tools, and has exactly one way to reach another agent, a `message_parent` tool that sends a message to its parent. The setting is stamped on the agent as the label `paseo-role-orchestrator.child-policy=parent-only` when the role launches, like the captured system prompt: editing the role later does not change agents already running. Agents that do not carry the label, including every agent from a role with the setting off, are never touched.

### Daemon provider (one-time setup)

Add a provider that extends `pi` with Paseo tools turned off. It inherits `pi`'s launch command, so the `agent-scope.sh` and chrome-bridge guard wrapper apply unchanged; only the model list is copied, because a derived provider without `models` shows every model Pi discovers instead of the curated list. With `jq`:

```bash
jq '.agents.providers["pi-worker"] = {extends: "pi", label: "Pi worker", paseoTools: {enabled: false}, models: .agents.providers.pi.models}' ~/.paseo/config.json > /var/tmp/config.json && mv /var/tmp/config.json ~/.paseo/config.json && paseo reload
```

The resulting entry is `"pi-worker": { "extends": "pi", "label": "Pi worker", "paseoTools": { "enabled": false }, "models": [ <same array as pi> ] }`. Keep the worker’s `models` in sync when changing the `pi` model list. On Jesse’s host, `ai-stack-upgrade --models-only` updates both lists. Roles that launch workers choose provider `pi-worker` and any `pi` model.

Why not `enabled: true` with `disabledTools`? Paseo delivers plugin-attached tools through its own MCP server, and `enabled: false` stops that server being injected at all (and filters plugin tools). So `message_parent` is served by this plugin's own MCP endpoint (`/worker-mcp`, launch-only through `agent.session_open`) rather than as an attached tool. The result is default-deny: a Paseo upgrade that adds tools cannot leak them to workers.

### Enforcement

`before("agent.session_open")` runs during creation before the provider session exists. For a child whose `paseo.parent-agent-id` parent carries the policy label:

- **create** on any provider other than `pi-worker` throws `This parent's subagents must use provider pi-worker; relaunch with that provider.` The daemon wraps it as `Plugin paseo-role-orchestrator before agent.session_open failed: ...`; it reaches the parent's `create_agent` call (or `launch_role`, which also refuses earlier, before any summary helper is made).
- **create** on `pi-worker` attaches the `parent` MCP server (credential signed per agent) and puts a `paseo` shim that refuses first on the agent's `PATH`.
- **resume, refresh, import** are not enforced: an existing child reopens as it was, and a worker has its tool and shim re-attached because session-open overrides are re-derived on every open. History-only opens are ignored.
- The plugin's own helpers under a restricted parent (completion judges) are exempt through a one-time label that is spent on first use, so copying it onto a later `create_agent` fails.

`message_parent` reads the parent from the calling agent's own `paseo.parent-agent-id` label (never from the request) and sends the text to that agent. A worker's final report still reaches its parent through Paseo's normal finish notification.

### Telling the parent

A role with the setting on gets this section appended to its system prompt at launch: every subagent must use provider `pi-worker` (for example `pi-worker/<model id>`), other providers are refused, workers have no Paseo tools and can only `message_parent`, and a listed child role can only be launched if its provider is `pi-worker`. Nothing else is needed in the role prompt. Configure the child roles of a restricted parent with provider `pi-worker` so `launch_role` works.

### Limits

- The `paseo` shim is a speed bump: a worker with a shell can still call the real CLI by absolute path or talk to the daemon directly. Real isolation would need the worker's process sandboxed from the daemon port.
- Only creation through the daemon is checked. An agent that creates children outside the `paseo.parent-agent-id` link (for example a detached create in a Paseo version that offers one) is not seen by the hook; Paseo 0.14's `create_agent` always links the caller as parent.
- Enabling the plugin's `agent.session_open` hook marks every open agent session stale once (Paseo reopens each before its next idle prompt); roles with the setting off behave as before.

### What a refused creation leaves behind

Checked on a throwaway 0.14 daemon: a refused `create_agent` over MCP leaves no agent record, no files, no workspace or worktree (an MCP `create_agent` places the child in the caller's existing workspace and has no worktree option), and starts no process, because the refusal happens before `createSession`. A refused creation from the app/CLI creation path leaves one failed creation receipt in `~/.paseo/creations/` (about 600 bytes plus a 64-byte claim file, the same ledger every creation writes, never pruned). The daemon also keeps one small in-memory entry (the agent's Paseo tool policy, set just before the hook runs) until restart; a plugin cannot clear it.

## Prompt-cache retention and compaction trigger

Two per-role settings, in the role editor under the provider/model pickers. Both are applied when an agent's provider session opens (launch, resume), so a change affects agents opened afterwards; a running agent keeps what it started with. The plugin stamps each role agent with `paseo-role-orchestrator.model` (the model actually launched, which may be a per-launch override) next to the role label, and a `agent.session_open` hook adds the environment.

**Prompt cache retention** (`promptCacheRetention`: `short`, `long`, or null for the default). Default: `long` when the role can invoke other roles, `short` otherwise. On the Pi providers (`pi`, `pi-worker`) `long` sets `PI_CACHE_RETENTION=long` in the agent's environment: Pi then asks for the extended lifetime, about an hour on Anthropic and up to 24 hours on OpenAI. `short` sets nothing. The native Codex provider does not expose a prompt-cache retention setting to this plugin, so the option does nothing there. If you set `PI_CACHE_RETENTION=long` globally in the Pi provider command, remove it: otherwise it applies to every role and `short` has no effect.

**Compaction trigger** (`compaction.triggerTokens`). The field defaults to the model's context window, which is normal compaction. Lower it to compact earlier, for example 300,000 on a 1,000,000-token model. A value at or above the window is stored as no trigger. The window comes from the provider's model metadata (`contextWindowMaxTokens`) when it reports one, otherwise from Pi's own model catalog (`models-store.json`, `models.json`), and is saved with the role (`compaction.contextWindowTokens`). With no known window the field is disabled for Pi but remains available for Codex. On Pi, the trigger becomes `compaction.modelOverrides["<model>"].reserveTokens = window - trigger` for each model in Pi's catalog and custom models file. This lets an agent switch models without relying on its original launch label. A model added after the session opens needs a reopen; an uncatalogued launch override uses the role's saved window, which may differ from that model's real window. If the trigger is at or above a model's window, its normal compaction settings apply. Pi has no per-session setting for that, so the launch gets its own Pi directory (`PI_CODING_AGENT_DIR`) under `plugin-data/role-orchestrator-pi-agent/`: the user's Pi directory with every entry symlinked (credentials, sessions, packages stay shared) except `settings.json`, which is a copy of the user's file plus the override, rewritten at each launch. Pi writes of its own settings from such an agent land in that copy. For newly launched native Codex roles, the plugin passes `model_auto_compact_token_limit` as a per-agent option. This requires a Paseo host whose Codex provider accepts that option; stock 0.21.1 rejects it. Existing agents retain their saved options, and changing a role does not change an existing Codex thread's threshold. The generated Pi settings copy is private: its directory is 0700 and `settings.json` 0600 (written to a temporary file and swapped in, so the umask cannot loosen it), and `securePiAgentDirs()` tightens copies made by earlier versions when the plugin loads.

## Re-reading the role contract after compaction

The role setting **Re-read this prompt after compaction** (`rereadAfterCompaction`, default off, shown under the system prompt in the role editor) makes the plugin re-send the role contract to an agent after its context is compacted. Paseo has no compaction event, so the plugin looks for one when a turn ends (`agent.turn_ended`).

- **Which agents:** any agent carrying the `paseo-role-orchestrator.role-id` label whose role currently has the setting on. The role is read at turn end, so the setting also applies to agents already running.
- **Detection:** the plugin fetches the agent's timeline from the tail, paging back until it reaches a row at or before the stored position (no fixed row limit), and looks for a `compaction` item with `status: "completed"`. `loading` compactions are ignored; compaction items carry no id, so rows are identified by their timeline sequence number (`seqStart`).
- **Dedupe:** per agent, the sequence number of the last compaction already answered is stored in `plugin-data/role-orchestrator-compaction.json`. Only a completed compaction with a higher sequence number triggers, and the number is stored before the message is sent, so a failed send is not retried on every later turn. The follow-up's own turn contains no compaction, so it cannot retrigger; a second compaction later triggers a second re-read. Storage survives plugin reloads.
- **Follow-up:** `Your context was just compacted. Before anything else, re-read your role contract below and the files it tells you to read at start, then continue.` followed by the role's system prompt as the plugin builds it (`systemPromptForRole`, including the delegation catalog), sent with the normal agent send. Unlike launch-time capture, the current role text is used, so role edits are picked up.
- **Limits:** Pi emits a completed compaction item even when `/compact` fails ("Nothing to compact"), which the plugin cannot tell apart, so a failed compaction also triggers a re-read; checked end to end on a throwaway agent. The check runs at the end of the turn in which the compaction happened, so a compaction that occurs while the agent is idle (for example a manual compaction outside any turn) is only noticed at the next turn end. An agent with no stored position and an old compaction in its history gets one re-read at its next turn end after the setting is switched on. A role with an empty prompt and no delegation sends nothing.

## Periodic prompt

The role setting **Send this prompt to the agent every N minutes** (`periodicPrompt: { enabled, minutes, prompt }`, default off, 30 minutes, shown under the compaction checkbox in the role editor) sends free text, such as a checklist, to every live agent of the role on a schedule. Minutes are 1 to 10080. The prompt is sent as written; no header is added.

- **Which agents:** every agent carrying the `paseo-role-orchestrator.role-id` label of a role with the setting on and a non-empty prompt. Archived agents are skipped, as are agents whose loop is paused (see below). A `closed` agent (Paseo released its idle runtime; its conversation is saved) keeps its schedule and is reopened by the prompt. The role is read on every pass, so edits and the on/off switch apply to running agents.
- **Schedule:** a pass runs every 15 seconds. Each agent has an interval start: the moment the plugin first saw it, then the moment of its last send. The agent is due once `start + minutes` has passed, so changing the minutes takes effect on running agents immediately. A newly seen agent waits a full interval before its first prompt.
- **Busy agents:** a prompt is only sent while the agent's status is `idle`; a running turn is never interrupted. A due agent that is busy simply stays due, which is the one pending prompt: however many intervals pass, it gets exactly one when it goes idle, and its interval then restarts. Nothing stacks.
- **Persistence:** the interval starts are stored in `plugin-data/role-orchestrator-periodic.json` (agents no longer live are pruned), so a plugin or daemon reload continues the schedule; a prompt that came due during the downtime is sent once at the next pass.
- **After a reload:** the daemon hands the plugin its own connection at load (`server.paseo`, present at runtime although missing from the 0.14 typings), so the timer runs straight after a plugin reload or daemon start with no agent event needed; verified live on 0.14.0. If a daemon ever omits it, the plugin falls back to the first lifecycle event or RPC (opening the role screen counts).

## Pausing the periodic loop

A periodic prompt keeps pinging an agent that has nothing to do. Two kinds of pause stop it, stored in `plugin-data/role-orchestrator-loop-pause.json` (so they survive plugin and daemon reloads):

| Kind | Set by | Ends when |
| --- | --- | --- |
| agent pause (soft) | the agent's `pause_loop` tool | the agent gets any real prompt, or calls `resume_loop`, or the user resumes it |
| user pause (hard) | the `/roles-pause-agent-loop` slash command on the agent being viewed | only `/roles-resume-agent-loop` (or the agent being archived) |

- **Agent tools:** every agent carrying the `paseo-role-orchestrator.role-id` label gets `pause_loop` and `resume_loop` from the plugin's own MCP endpoint (`/loop-mcp`, key `loop`, attached at `agent.session_open`, signed per agent like the worker credential, so they work for `pi-worker` agents too and for agents that were already running, which reopen once after a reload). On providers that cannot preapprove MCP tools the call follows the session's normal permission behavior. An agent cannot lift a user pause: `resume_loop` and `pause_loop` tell it the user holds the pause.
- **Auto-resume:** when a turn starts for an agent in an agent pause, the plugin reads the newest user message in the timeline. Periodic prompts are sent with a message ID starting `role-orchestrator-periodic:` (Paseo keeps it on the row), so a turn that starts from the plugin's own ping never resumes the loop; any other prompt (the user, another agent, Paseo's child-finished notification, a completion-gate follow-up) does. If the timeline cannot be read the turn is treated as a real prompt. A pause begun after the turn started is left alone. A resumed loop starts a fresh interval instead of pinging at once.
- **User pause ignores prompts:** real prompts, the agent's tools and Juke's follow-ups never end it.
- **Slash commands:** `/roles-pause-agent-loop` and `/roles-resume-agent-loop` call the `roles.set-agent-loop-paused` RPC (`{ agentId, paused }`) for the agent being viewed. Only agents launched from a role have a loop; others get an error toast.
- **Cleanup:** an agent's pause is dropped on `agent.archived`, and each scheduling pass drops pauses of agents that are archived or no longer listed. Closing an idle agent keeps its pause.
- **Marker:** each pause and resume appends one quiet plugin row to the agent's timeline (`loop-state`). Note that Paseo's `timeline.append` bumps the agent's `updatedAt` (measured on 0.14.0: `updatedAt` moved on every append and `status` stayed `idle`; reads, refreshes and no-op commands did not move it). The markers are therefore written only when the state changes, never on a schedule. A periodic prompt turn bumps `updatedAt` as any turn does, which is why a looping agent never looks idle to anything that archives by `updatedAt`; pausing the loop is what lets it go idle.
- **Role authors:** end the periodic prompt with `If there is nothing to do, call pause_loop.`

## Development

```bash
npm install
npm run typecheck
```

Install from GitHub:

```bash
paseo plugin add git:papag00se/paseo-role-orchestrator
```

Paseo runs the manifest preparation step (`npm ci --legacy-peer-deps`) when installing from GitHub. The development dependencies support local typechecking and tests; Paseo supplies the matching SDK and UI modules at runtime.

For a local checkout:

```bash
paseo plugin install /absolute/path/to/paseo-role-orchestrator
```
