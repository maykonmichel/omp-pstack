# Set up pstack

In this page you install the plugin, pick which models pstack uses, and run your first task. Setup is one command plus a short conversation.

## Install the plugin

In a terminal, run:

```text
omp plugin install github:maykonmichel/omp-pstack
```

OMP confirms the plugin is installed. To work from a checkout of the repository instead, run `omp plugin link /absolute/path/to/omp-pstack`.

Each pstack skill runs as a `/skill:` command, such as `/skill:setup-pstack`. Every skill except `setup-pstack` stays out of the model's skill list, so it runs only when you type it or a pstack skill opens it.

## Pick your models

This step is optional. With no setup, every pstack worker runs on your session's model. To give roles their own models, run:

```text
/skill:setup-pstack
```

[`/skill:setup-pstack`](../../skills/setup-pstack/SKILL.md) lists the models from `omp models --json`, asks for a reasoning budget, shows you each role (code delegates, judgment, the review panels), and asks what you want. Answer the questions. It previews the agent files it would write, and only after you confirm writes them to your active profile's agents directory, `$(omp config path)/agents/`. They are ordinary agent definitions named `pstack-feature`, `pstack-bug`, `pstack-perf`, `pstack-hillclimb`, `pstack-judgment`, `pstack-swarm`, and the numbered panel seats `pstack-arena-N`, `pstack-judge-N`, and `pstack-review-N`. [Model routing](../../skills/setup-pstack/references/routing.md) says which skill or playbook reads each one.

The budget sets each role's reasoning level. `large` runs code, prose, and judgment at `xhigh`, and the review panels and swarm workers at `high`. No role runs above `xhigh`. `medium` lowers each role one level and `small` lowers it two, and both spend fewer tokens. A model gets the highest level it supports at or below that target.

Upstream pstack fills each review panel with three seats from more than one vendor, and takes the cross-judge from a vendor other than your session model's. That holds when your OMP model list has such models. A panel you leave unconfigured runs three attempts on your session's model, and the report labels it same-model.

You only override what you care about. A role with no agent file runs on `poteto-agent` with your session's model. To send a role back there, delete its file. A rerun of `/skill:setup-pstack` with the same choices changes nothing. Setup changes or retires only the files it marked as its own, and it never overwrites an agent file you wrote at a `pstack-*` name.

You might be wondering what happens if you don't want a model for a role. Set it to `inherit-parent` or `auto` and setup writes that role's agent with no model, so it runs on your session's model. Both values mean the same thing, and neither is a model selector. For a panel role the value is a list, and setup writes one seat per entry, so the list length sets the panel size. Setup also configures `swarm workers`, the default for every `/skill:swarm` worker unless a race names an agent for each arm.

## Accept the verification offers, or don't

At the end of setup, `/skill:setup-pstack` looks for a way to prove app behavior in your project, either a `verify-*` skill or an existing harness. If it finds neither, it offers once to generate one with [`/skill:create-verification-skill`](../../skills/create-verification-skill/SKILL.md).

Say yes and it writes `.omp/skills/verify-<app>/`, a project-local skill that teaches agents to drive your app the way a user does. It proves the skill works once before handing it over. Say no and setup moves on. You can run `/skill:create-verification-skill` yourself any time. [Verify and ship](./06-verify-and-ship.md#create-a-project-verification-skill) covers it in depth.

If you're new to pstack, say yes. An agent that can check its own work keeps going until the check passes. An agent that can't hands every result back to you to check by hand. Of everything in this guide, the verification skill pays off the most.

Then setup offers once to generate a formal verification skill with [`/skill:create-formal-verification-skill`](../../skills/create-formal-verification-skill/SKILL.md), unless the project already has one. Tests check the cases someone thought to write. A formal verification skill checks one key property of your code, such as "a job never runs twice at once", in every case within a stated scope. Say yes when your code has concurrency, retries, a state machine, or a parser, where a bug is costly and tests rarely reach the case that breaks. Otherwise say no, and run it later if that changes. [Verify and ship](./06-verify-and-ship.md#prove-a-property-with-a-formal-verification-skill) covers it.

After setup, start a new session. New sessions list the new agents.

## Keep the cost in check

pstack spends extra tokens on subagents and review panels. That's the price of the rigor. To spend fewer:

- Rerun `/skill:setup-pstack` and pick a smaller reasoning budget or cheaper models. A strong model in the main chat with cheaper, faster models in the code roles is a good split.
- Set a role to `auto` or `inherit-parent` so it runs on the chat's own model.
- Shorten a panel list. Each entry runs one subagent.
- Save `/skill:poteto-mode` for work that needs rigor. A small, obvious edit doesn't.

## Run your first task

Pick something real but small, and describe it the way you'd describe it to a colleague:

```text
/skill:poteto-mode add a --json flag to this command. text output stays byte-identical. verify both.
```

Watch the todo list. Its first items are the matched playbook's steps copied in, the Feature playbook for this prompt.

From here you can type normal follow-ups. `/skill:poteto-mode` attaches the skill to one message, and it fades as the chat moves on. OMP has no equivalent of Cursor's Custom Modes. To keep poteto-mode on for every task, add a line such as `Read skill://poteto-mode at the start of every task.` to your own `RULES.md`, either `$(omp config path)/RULES.md` for all your projects or `.omp/RULES.md` in one project. OMP keeps `RULES.md` in context on every turn. The package writes no rules for you.

Next: [Route work through `/skill:poteto-mode`](./02-poteto-mode.md).
