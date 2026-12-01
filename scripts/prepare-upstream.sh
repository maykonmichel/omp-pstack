#!/usr/bin/env bash
# Prepare the next upstream sync of this port. Clones cursor/plugins main into a
# private temporary directory, splits pstack/ there, and compares the split with
# upstream.lock. A changed split is kept at refs/pstack/next and the rebase command
# is printed. This helper never rebases and never edits upstream.lock.
# See docs/upstream.md.
set -euo pipefail

canonical_source=https://github.com/cursor/plugins.git
prefix=pstack
next_ref=refs/pstack/next
export GIT_TERMINAL_PROMPT=0

die() {
	printf 'prepare-upstream: %s\n' "$*" >&2
	exit 1
}

usage() {
	cat <<'EOF'
usage: scripts/prepare-upstream.sh [plugins-url-or-local-path [revision]]

Splits pstack/ out of cursor/plugins main in a private temporary clone and
compares the split with upstream.lock. A changed split is kept at
refs/pstack/next and the rebase command is printed. Nothing is rebased and
upstream.lock is not edited.

  plugins-url-or-local-path  defaults to the "upstream" remote, then to
                             https://github.com/cursor/plugins.git
  revision                   a commit in that main history; defaults to main
EOF
}

case ${1-} in
-h | --help)
	usage
	exit 0
	;;
esac
if [ $# -gt 2 ]; then
	usage >&2
	exit 64
fi
src=${1-}
revision=${2-}
case $src in
-*) die "source must not start with '-': $src; write ./$src for a local path" ;;
esac
case $revision in
-*) die "revision must not start with '-': $revision" ;;
esac

case $(LC_ALL=C git subtree -h 2>&1 || true) in
*'git subtree split'*) ;;
*) die "git subtree is not available; install Git's subtree command (git-subtree)" ;;
esac

script_dir=$(CDPATH='' cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
repo=$(git -C "$script_dir" rev-parse --show-toplevel)
lock=$repo/upstream.lock

oid='[0123456789abcdef]{40}'
lock_pattern="^$oid $oid\$"
line=
if [ ! -f "$lock" ] || ! IFS= read -r line <"$lock" || ! [[ $line =~ $lock_pattern ]] ||
	[ "$(wc -c <"$lock")" -ne 82 ]; then
	die "malformed $lock; it must be one line '<monorepo-oid> <split-oid>'"
fi
locked_mono=${line%% *}
locked_split=${line#* }

changes=$(git -C "$repo" --no-optional-locks status --porcelain --untracked-files=no)
[ -z "$changes" ] || die "$repo has uncommitted changes to tracked files; commit or stash them first"

if ! git -C "$repo" cat-file -e "$locked_split^{commit}" 2>/dev/null ||
	! git -C "$repo" merge-base --is-ancestor "$locked_split" HEAD; then
	die "the locked split $locked_split is not an ancestor of HEAD; upstream.lock does not describe this checkout"
fi

if [ -z "$src" ]; then
	src=$(git -C "$repo" remote get-url upstream 2>/dev/null) || src=$canonical_source
fi
if [ -d "$src" ] && [ "$(git -C "$src" rev-parse --is-shallow-repository 2>/dev/null)" = true ]; then
	die "$src is a shallow repository; the split needs its full main history"
fi

tmp=$(mktemp -d "${TMPDIR:-/tmp}/prepare-upstream.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 131' QUIT
trap 'exit 143' TERM
clone=$tmp/plugins

printf 'prepare-upstream: cloning main of %s\n' "$src" >&2
git clone --quiet --no-local --no-tags --single-branch --branch main --sparse -- "$src" "$clone" ||
	die "could not clone main of $src"
[ "$(git -C "$clone" rev-parse --is-shallow-repository)" = false ] ||
	die "$src is a shallow repository; the split needs its full main history"

tip=$(git -C "$clone" rev-parse --verify 'HEAD^{commit}')
full=$tip
if [ -n "$revision" ]; then
	if ! full=$(git -C "$clone" rev-parse --verify --quiet "$revision^{commit}") ||
		! git -C "$clone" merge-base --is-ancestor "$full" "$tip"; then
		die "$revision is not a commit in the main history of $src"
	fi
fi

prefix_type=$(git -C "$clone" cat-file -t "$full:$prefix" 2>/dev/null) ||
	die "$prefix/ does not exist at $full"
[ "$prefix_type" = tree ] || die "$prefix at $full is a $prefix_type, not a directory"
git -C "$clone" sparse-checkout set "$prefix"

# Neutral encodings keep the split commits byte-identical to the locked ones.
printf 'prepare-upstream: splitting %s/ at %s\n' "$prefix" "$full" >&2
git -C "$clone" -c i18n.commitEncoding=UTF-8 -c i18n.logOutputEncoding=UTF-8 \
	subtree split --quiet --prefix="$prefix" --branch=pstack-split "$full" >/dev/null
split=$(git -C "$clone" rev-parse --verify 'refs/heads/pstack-split^{commit}')
[ "$(git -C "$clone" rev-parse "$split^{tree}")" = "$(git -C "$clone" rev-parse "$full:$prefix")" ] ||
	die "the split $split does not reproduce the $prefix/ tree of $full"

if [ "$split" = "$locked_split" ]; then
	printf 'no pstack changes: %s/ at %s splits to the locked %s; upstream.lock stays as it is\n' \
		"$prefix" "$full" "$locked_split"
	exit 0
fi

if ! git -C "$clone" cat-file -e "$locked_split^{commit}" 2>/dev/null ||
	! git -C "$clone" merge-base --is-ancestor "$locked_split" "$split"; then
	die "the new split $split does not fast-forward from the locked $locked_split; upstream history was rewritten or $full predates the lock. Nothing was changed. See docs/upstream.md."
fi

count=$(git -C "$clone" rev-list --count "$locked_split..$split")
git -C "$repo" fetch --quiet --no-tags "$clone" "+refs/heads/pstack-split:$next_ref"

cat <<EOF
pstack changed upstream
  monorepo: $locked_mono -> $full
  split:    $locked_split -> $split
  commits:  $count new on the split
  kept at:  $next_ref
Review the new upstream commits:
  git log --stat $locked_split..$next_ref
Rebase the port onto the new split, after rehearsing on a local topic branch (docs/upstream.md):
  git rebase --onto $split $locked_split main
After the rebase succeeds and the port checks pass, set upstream.lock to this line and commit it:
  $full $split
EOF
