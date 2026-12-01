<div align="center">

![Paseo Role Orchestrator — illustrated project cover](docs/media/hero.png)

# Paseo Role Orchestrator

![Paseo compatibility](https://img.shields.io/badge/Paseo-0.14%E2%80%930.16-22c55e?style=flat-square)
![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?style=flat-square&logo=typescript&logoColor=white)
![Platform](https://img.shields.io/badge/Platform-Desktop,%20web%20%26%20mobile-64748b?style=flat-square)

[Features](#features) · [Getting started](#getting-started) · [Compatibility](#compatibility) · [Reference](docs/REFERENCE.md)

</div>

🧑‍✈️ Build your own agent team. Define a **Coder**, a **Reviewer** and a **Supervisor** once, each with its own model, reasoning level and standing instructions. Then launch them from any workspace.

🤝 Roles can delegate to other roles, but only the ones you allow, and you choose how much of the parent's session each child sees. 🌳 Every child is a normal Paseo agent nested under its parent, so you can watch the whole tree work.

## Features

| Feature | What you get |
| --- | --- |
| 🧩 Reusable roles | Name, prompt, provider, model, reasoning level and mode, saved once |
| 🤝 Controlled delegation | Each role lists exactly which roles it may launch |
| 📦 Context per child | No parent context, the full session, or a summary |
| 🚀 Native launch panels | A **Roles** panel per workspace and a **Child roles** panel per agent |
| 🛠️ Role-aware tools | `list_roles` and `launch_role` only offer what the caller is allowed |
| 🌳 Visible hierarchy | Parents, children and helper agents show up in the normal workspace |
| 🔒 Parent-only subagents | Optional per-role setting: subagents must be `pi-worker` and can only message their parent |
| 🧊 Prompt cache + compaction | Per-role prompt-cache lifetime (short or long) and a compaction trigger in tokens, applied through the provider launch environment (Pi providers) |
| 🔁 Re-read after compaction | Optional per-role setting: after a context compaction the agent is sent its role contract again |
| ⏰ Periodic prompt | Optional per-role setting: send a prompt to every live agent of the role every N minutes, queued while it is busy |
| ⏸️ Pause the loop | `pause_loop` / `resume_loop` agent tools (any real prompt wakes the agent) and `/roles-pause-agent-loop` / `/roles-resume-agent-loop` for a pause only you can lift |
| ✅ Completion checking | Opt a role into Juke’s same-session whole-ask check (requires Juke 0.6 or later) |

## How it fits

![How role settings work together: the parts of a role, a Supervisor launching Coder, Reviewer and General Purpose children, and the three child context options](docs/media/role-settings.png)

## Getting started

Requires Paseo 0.14 through 0.16 (run on 0.14, typechecked against 0.16.0) (daemon and app):

```bash
git clone https://github.com/papag00se/paseo-role-orchestrator.git
cd paseo-role-orchestrator
npm ci --legacy-peer-deps
npm run typecheck
paseo plugin install "$PWD"
```

Open **Settings → Plugins → Role Orchestrator → Roles and delegation**, create your roles, then launch them from the workspace **Roles** panel. Each role runs as a normal Paseo agent using its configured provider.

<p align="center"><img src="docs/media/role-setup.png" width="520" alt="Editing the Supervisor role in Paseo: name, delegation description, provider, model, reasoning level, mode, role prompt, and allowed child roles with their context"></p>

Enable **Check completion of the whole ask** on a role to have [Juke](https://github.com/papag00se/paseo-juke-plugin) ask that agent for a visible verdict in its existing session. An enabled finding gets a cancellable nudge, not a second judge agent. Requires Juke 0.6 or later installed and enabled on the same host. Existing role opt-ins are preserved; other roles remain unchanged.

## Compatibility

Targets Paseo **0.14.x**, with all three Paseo development SDKs pinned to **0.14.0**. Settings screens, workspace/agent panels, Command Center navigation, and lifecycle hooks use the current runtime contracts. This plugin does not register legacy surfaces, sidebar items, or composer contributions.

Role editing and launch dialogs use the host's scrolling modal body and sheet-aware text inputs, so compact clients retain keyboard and gesture handling. Existing role data, delegation settings, and completion-gate settings keep their storage paths and formats; reload does not reset them. A gate-enabled role that ends a turn with unfinished work is still sent back to continue. Earlier Paseo implementations remain in Git history.

Provider-native `create_agent` remains outside the role policy: the plugin cannot enforce a per-agent ban through Paseo's provider-wide tool settings. See the reference for the exact delegation boundary.

## Development

```bash
npm run typecheck
npm test
```

[Role settings, delegation, completion evidence, and known limits →](docs/REFERENCE.md)
