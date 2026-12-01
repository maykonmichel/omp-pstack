---
name: setup-pstack
description: Configure which models pstack uses per role and at what reasoning budget. Detects your available models and writes one agent definition per role into your OMP profile, which overrides the inherited default. Use for /skill:setup-pstack, "configure pstack models", "pstack budget", or changing pstack's model choices.
---

# Setup pstack

Write pstack's per-role agent definitions into the active profile's agents directory, `$(omp config path)/agents/`. pstack runs without them. With no setup every worker inherits the parent's model. The roles, agent names, budget ladder, and file rules live in [references/routing.md](references/routing.md). Read it first.

This skill is interactive. It writes only after the user confirms, and only through the helper, `node "$(realpath skill://setup-pstack)/scripts/configure.mjs"`. Never read or change Cursor config, provider credentials, `task.perCallModel`, or any other OMP setting.

## Steps

### 1. Detect available models

Run `omp models --json` and read each entry's `selector`, `provider`, `id`, and `thinking`. That is the dependable source. A `selector` is the exact `provider/id` you may write. If the list is empty, ask the user to sign in to a provider or add a model, and stop there. Never write a real selector you have not confirmed is available. The aliases `inherit-parent` and `auto` are always valid even though they are not detected selectors.

### 2. Load current state

Run the helper with `--current`. It reads only pstack's managed files in the agents directory and prints the recorded budget and role choices in the shape step 5 takes. Treat them as the current choices. A `"budget": null` means the budget record is gone, so ask for it again in step 3. With `"configured": false` there is no earlier setup, so start from every single role on `inherit-parent`, three `inherit-parent` seats each for `arena runners` and `interrogate reviewers`, and an empty `arena cross-judge pool`.

The upstream defaults name three models. Every single role and one panel seat run Claude Opus 5.5, and the other two panel seats run Claude Fable 5.2 and Gemini 4 Neon. Suggest one of them for its role only when a detected entry positively names that model. When none does, say the model is not available on this installation and suggest `inherit-parent`. That is a limit of the installation, not a change to the workflow. A Cursor slug is never a selector.

### 3. Budget, map, and confirm

**(a) Ask for a budget.** Prefer the `ask` tool over free text. Offer these three options with these exact labels, and name the current budget when step 2 found one. With no earlier setup, say that `large` matches the upstream defaults.

- `large — xhigh reasoning`
- `medium — high reasoning`
- `small — medium reasoning`

**(b) Apply it.** Build the working table from step 2, and on a re-run keep every role the user chose. Do not work out levels by hand. The helper turns the budget into each role's level per the Budget section of the routing reference. `large` keeps a role's default, `medium` lowers it one step, and `small` lowers it two steps, on the ladder `xhigh` > `high` > `medium` > `low`. No role runs above `xhigh`. The helper writes the highest level the model supports at or below that target and never raises one. A seat that should sit above its role's default, as upstream's Gemini seat does at `xhigh`, is written `provider/id:xhigh`, and the budget's ceiling still caps it. `inherit-parent` and `auto` do not change.

**(c) Show the roles and confirm.** Pipe the working table to the helper with no flag. It writes nothing. It prints each agent's model, level, and origin, whether its file would be created, updated, left unchanged, or retired, and each panel's vendor diversity. Show every role from that preview, and say so plainly when a panel is `single-vendor`, `same-model`, or `unknown`, since none of those is a cross-vendor panel. Ask whether to accept as-is or change specific roles, offering the detected models plus `inherit-parent` and `auto` (both mean: this role runs on the parent model) as the options. Prefer the `ask` tool over free text. For panel roles (arena runners, interrogate reviewers) the value is a list, and one subagent runs per entry, alias entries included, so the list length sets the count. `arena cross-judge pool` is also a list, but Arena runs one judge. It tries only values from a vendor other than the parent's, in list order, so order it by preference. Two models from one vendor are one vendor, and one gateway serving two vendors' models is two. An `inherit-parent` or `auto` value never judges. `swarm workers` is the default agent for every worker unless a race or comparison assigns another agent per arm.

### 4. Validate

The helper validates the whole selection before it writes anything. Every real selector must be in the detected set and at `xhigh` or below. `inherit-parent` and `auto` always pass. If it reports an error, such as a selector that is not available or a `pstack-*` file it does not own, stop and ask again. Never substitute a model, and never overwrite or delete an unmarked file to clear a collision.

### 5. Write the agents

After the user confirms the preview, pipe the same choices to the helper with `--apply`. Shape:

```json
{
  "budget": "large",
  "roles": {
    "feature": "inherit-parent",
    "bug": "inherit-parent",
    "perf": "inherit-parent",
    "hillclimb": "inherit-parent",
    "judgment": "inherit-parent",
    "swarm": "inherit-parent",
    "arena": ["inherit-parent", "inherit-parent", "inherit-parent"],
    "judge": [],
    "review": ["inherit-parent", "inherit-parent", "inherit-parent"]
  }
}
```

Each value is `inherit-parent`, `auto`, or a detected selector with an optional `:level`. The helper writes `pstack-feature`, `pstack-bug`, `pstack-perf`, `pstack-hillclimb`, `pstack-judgment`, `pstack-swarm`, and one numbered file per panel seat. It skips a file that would not change, so re-runs stay idempotent. A shorter panel retires only the managed seats past its new length, and the preview names them first.

### 6. Confirm

Tell the user which files were written and that they apply to new sessions, since a running session lists its agents once. Re-running this skill updates them. Deleting a managed file sends its role back to the inherited model.

### 7. Offer a verification skill (optional)

Check whether the project has a way to drive the real app for proof (a `verify-*` skill, or an existing harness). If not, offer once: "want a project-local verification skill, so agents can drive the app the way a user does and prove changes work? I can generate one with /skill:create-verification-skill." On yes, run the **create-verification-skill** skill (`skill://create-verification-skill`). On no, move on without pushing.

### 8. Offer a formal verification skill (optional)

Check whether the project already has a formal verification skill (a project skill that runs a model checker, a proof, or another verifier against the code). If not, offer once: "want a formal verification skill, so agents can prove a key property of your code holds in every case in scope, not only the cases tests reach? I can generate one with /skill:create-formal-verification-skill." On yes, run the **create-formal-verification-skill** skill (`skill://create-formal-verification-skill`). On no, move on without pushing.
