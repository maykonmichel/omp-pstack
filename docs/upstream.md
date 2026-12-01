# Upstream sync

This repository is the Oh My Pi port of pstack. Its `main` branch is the `pstack/` folder of [cursor/plugins](https://github.com/cursor/plugins), split out with its own history, plus the port commits on top. This page is for maintainers who bring later upstream changes into the port.

## Remotes

- `upstream` is `https://github.com/cursor/plugins.git`, the monorepo pstack lives in. It is fetch-only. Nothing is ever pushed to it, and `main` is never rebased onto it. Its fetch refspec covers only `main`, and `remote.upstream.skipDefaultUpdate` keeps `git remote update` from fetching it.
- `origin` is `https://github.com/maykonmichel/omp-pstack.git`, the published port.

## The initial import

The import is `git subtree split --prefix=pstack` of cursor/plugins `main` at `43fc4fd50d73f4f32cca95cf8563a4c7b24b80c9`, pstack version 0.15.50. The split commit is `29a6a60b70587f039eca1f24471b45dfd073ffed`. Its tree, `ee608fe32cc8c846e6d265c54f0e214afeff5bfa`, is the `pstack/` tree of that monorepo commit. The split used no squash, rejoin, annotation, or file filter.

The 178 upstream commits keep their original IDs, authors, dates, and subjects, including subjects that are not Conventional Commits. Conventional Commits apply only to the downstream commits after the split base, `29a6a60b70587f039eca1f24471b45dfd073ffed..main`.

`automations/benny/`, `.cursor-plugin/`, and `docs/harness/` are upstream content kept in the tree. The `files` list in `package.json` leaves them out of a packed tarball. A git install can still copy them to disk, and OMP does not load them either way, because it reads only the package's `skills/` and `agents/`. `docs/harness/upstream-plugin.json` is upstream's root `plugin.json`, moved without edits so OMP does not load it as a plugin manifest. A rebase carries later upstream edits of `plugin.json` into the moved file.

## upstream.lock

`upstream.lock` is one line. The first OID is the cursor/plugins commit, and the second is its `pstack/` split, the commit `main` is based on.

```text
43fc4fd50d73f4f32cca95cf8563a4c7b24b80c9 29a6a60b70587f039eca1f24471b45dfd073ffed
```

The lock changes only in a sync commit.

## Sync with upstream

The helper clones cursor/plugins itself, so a maintainer needs no particular workstation checkout. A fresh clone of the monorepo, passed as a local path, works as well as the URL.

1. Check out `main` with no uncommitted changes to tracked files. Untracked files are fine.
2. Run the helper. It works on the checkout that contains it, from any directory.

   ```text
   scripts/prepare-upstream.sh [plugins-url-or-local-path [revision]]
   ```

   The source defaults to the `upstream` remote, then to `https://github.com/cursor/plugins.git`. A local path must be a full clone, not a shallow one. The revision defaults to the tip of `main` and must be in its history. The helper clones `main` into a private temporary directory, splits `pstack/` there with the import's flags, checks that the split tree equals `pstack/`, and deletes the clone on exit. It never runs `git subtree split` in your checkout, never rebases, and never edits `upstream.lock`.

3. Read the result.
   - `no pstack changes` means the new split equals the locked one. This includes upstream commits that only touch other plugins. Nothing moved, and there is nothing to sync.
   - A changed split is kept at `refs/pstack/next`. The helper prints the old and new split, the new monorepo commit, the rebase command, and the new lock line.
   - A refusal changes nothing. The helper refuses uncommitted changes, a malformed lock, a lock whose split is not in `HEAD`, a shallow source, a revision outside `main`, a missing `pstack/` folder, and a split that does not fast-forward from the locked one. Rewritten upstream history needs a maintainer's decision, not a rebase.
4. Rehearse the rebase on a local topic branch. Run the printed command with the topic branch in place of `main`.

   ```text
   git switch -c pstack-sync main
   git rebase --onto <new-split> <locked-split> pstack-sync
   ```

   On a conflict, resolve it, stage the result, and run `git rebase --continue`. `git rebase --abort` puts the branch back where it started.

5. Rerun the port checks on the rebased branch. `bash scripts/test/prepare-upstream.test.sh` covers the helper. The upstream paths the port keeps byte for byte must still match the new split.

   ```text
   git diff --exit-code <new-split> HEAD -- LICENSE assets docs/guide/images docs/harness/claude-code.md .cursor-plugin automations/benny ':(glob)skills/principle-*/**' skills/statechart/scripts skills/show-me-your-work/scripts skills/poteto-mode/scripts/watch-pr skills/poteto-mode/scripts/bootstrap.ts skills/poteto-mode/scripts/package.json skills/poteto-mode/scripts/bun.lock
   ```

6. Write the printed lock line to `upstream.lock`. If upstream changed `version` in `.cursor-plugin/plugin.json`, set the same `version` in `package.json`. Commit both as `chore(upstream): sync pstack to <version>`. Rerun the helper, which now prints `no pstack changes`. Then delete the candidate with `git update-ref -d refs/pstack/next`.

## Publishing a sync

The rebase rewrites every downstream commit, so the synced branch does not fast-forward the published `main`. A published `main` is never force-pushed silently. Replacing its history is a separate decision, coordinated with the people who build on it before anything reaches `origin`. Until then the synced branch stays local and `main` stays where it is.

## What not to do

- Do not rebase onto `upstream/main`, merge it, or import the monorepo. Its history carries every sibling plugin, and its commit IDs differ from the split's. The split is the only base whose tree equals `pstack/`.
- Do not flatten a new upstream `pstack/` into one copy commit. That drops upstream authorship and per-commit history, and the next sync loses the shared base it rebases from.
- Do not run `git subtree pull` against the monorepo. It merges the fetched tree under a prefix, so it would bring in every sibling plugin, and it creates merge commits where this port rebases.
