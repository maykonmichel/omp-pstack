# pstack model routing

One reference for every pstack skill that starts a worker. The **poteto-mode** router, the panel skills (**arena**, **swarm**, **interrogate**), `/skill:setup-pstack`, and the guide all read this file.

## No setup

pstack runs with no setup. Spawn `poteto-agent` through the `task` tool and pass no model. The agent names no model of its own, so it runs on what the operator's OMP policy gives it, which is the parent's model unless the operator overrides it.

## Roles

`/skill:setup-pstack` can give a role its own model. On confirmation it writes one agent definition per role or panel seat into the active profile's agents directory, `$(omp config path)/agents/`. The package ships only `poteto-agent` and `comment-sicko`.

| Role | Agent | Read by |
|---|---|---|
| `feature, refactoring` | `pstack-feature` | the Feature and Refactoring playbooks |
| `bug-fix` | `pstack-bug` | the Bug fix playbook |
| `perf-issue` | `pstack-perf` | the Perf issue playbook |
| `hillclimb` | `pstack-hillclimb` | the Hillclimb playbook |
| `judgment and prose` | `pstack-judgment` | prose and judgment work |
| `swarm workers` | `pstack-swarm` | **swarm** workers, verification, and trivial mechanical edits |
| `arena runners` | `pstack-arena-1` … `pstack-arena-N` | **arena** Phase B, one runner per seat |
| `arena cross-judge pool` | `pstack-judge-1` … `pstack-judge-N` | **arena** Phase C, one judge, tried in seat order |
| `interrogate reviewers` | `pstack-review-1` … `pstack-review-N` | **interrogate**, one adversary per seat |

The `task` tool lists every agent you can spawn. A role is configured when its agent is in that list. Each `pstack-*` description names the seat's model, level, and origin, so read them there. Do not open the operator's config to find them.

Resolve a role this way.

1. Its agent is listed. Spawn that agent.
2. Its agent is not listed. Spawn `poteto-agent` and say the role ran on the inherited model.

Panel seats sort by number, so `pstack-arena-10` follows `pstack-arena-9`. A panel's seats run from 1 upward and stop at the first missing number. Spawn one worker per listed seat, inherited seats included, so the seat count sets the fan-out. A panel with no listed seat runs three independent `poteto-agent` attempts on the inherited model. Label that panel `same-model` in the report. It earns no cross-vendor claim.

## Spawning

- Pass `agent` and nothing about the model. The task item has no `model` field unless the operator turned on per-call models, and pstack never needs it. Never pass a Cursor model slug.
- Leave out the per-item `effort` hint for a `pstack-*` agent. Its level came from the budget, and the hint would replace it. For `poteto-agent`, use `effort` only when the `task` schema advertises it, with `med` for judgment and `lo` for routine work, and leave it out for the hardest or subtlest work. Never pass `hi`. It asks for the model's top level, which can sit above `xhigh`.
- The operator's own overrides, such as `task.agentModelOverrides`, win over every role. Do not read or change them.
- A session model tag such as `m1` exists only when the user tagged a model in this session. Use one only when the user asked for that model, and never invent one. A tagged agent runs the bundled general template, so its kickoff still opens with the `worker.md` line.
- When the host refuses a single role's agent, fall back to `poteto-agent` on the inherited model and say so. A refused panel seat is dropped and reported. Never retry on a guessed model or a remote provider nobody chose.

## Vendor diversity

A model's origin is the company that trained it, not the gateway that serves it. Two vendors' models behind one gateway are two origins. Two models from one vendor are one origin, whatever they are called.

- A panel is cross-vendor only when its seats name at least two known origins. Say `single-vendor` when they name one, and `same-model` when every seat inherits. An origin you cannot establish counts for nothing. The helper prints `unknown` for a panel that mixes one known origin with inherited or unidentified seats, and that earns no cross-vendor claim either.
- The cross-judge must come from an origin other than the parent's. Take the first `pstack-judge-*` seat, in seat order, whose origin is known and differs from the parent's known origin. An inherited seat never judges. Run `node "$(realpath skill://setup-pstack)/scripts/configure.mjs" --judge <parent provider/id>` to get that seat or the reason there is none.
- With no eligible seat, skip the judge and report the missing check. Do not grade a same-origin judge as a cross-vendor check, and do not enable a provider to make the check pass.

## Budget

The budget sets each role's level on the ladder `xhigh` > `high` > `medium` > `low`. No configured role runs above `xhigh`.

| Budget | Ceiling | Single roles | `swarm workers` and panel seats |
|---|---|---|---|
| `large` | `xhigh` | `xhigh` | `high` |
| `medium` | `high` | `high` | `medium` |
| `small` | `medium` | `medium` | `low` |

A seat written as `provider/id:level` asks for that level, capped at the budget's ceiling. The helper writes the highest level the model supports at or below the target. It never raises a level. A model with no level control gets none.

## Managed files

Every file setup writes carries `<!-- omp-pstack:managed v1 -->`. `pstack-feature` also records the budget. Setup changes and retires only files with that marker, never overwrites an unmarked file at a `pstack-*` name, and never touches Cursor config, provider credentials, `task.perCallModel`, or any other OMP setting. Run `/skill:setup-pstack` again to change a role. Delete a managed file to send its role back to `poteto-agent`.
