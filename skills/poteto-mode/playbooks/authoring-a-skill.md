### Authoring or modifying a skill

**You own the skill's voice.**

1. Write `SKILL.md` directly with `name` and `description` frontmatter. A project skill goes in `.omp/skills/<name>/`, a user skill in `$(omp config path)/skills/<name>/` (opt-in). Its other files sit beside it, addressed as `skill://<name>/<path>`.
2. Validate the skill: frontmatter has `name` and `description`, referenced files exist, cross-skill links resolve, `omp skill list --json` lists it, and `read skill://<name>` opens it.
3. Test cases if structural. Skip if subjective.
4. Run **Opening a PR**.

When in doubt, delete. Keep only prose that changes a decision. Tell it to do the thing and skip the reason. Explain only when the rule is confusing without one. Match tone to scope. Point at structural sources (types, READMEs, config) per the **encode-lessons-in-structure** principle skill. Delegate to other skills by path. Don't restate. A workflow you keep hitting but isn't captured → propose a new skill.

**Reply:** summary of the skill, key design decisions, validation notes.
