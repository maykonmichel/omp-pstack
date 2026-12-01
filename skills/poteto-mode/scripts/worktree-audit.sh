#!/usr/bin/env bash
# Read-only worktree prune audit. Classifies every git worktree by size, merge
# state, uncommitted work, remote/PR state, and whether a session recently
# operated in it. Emits a table sorted by size with a suggested bucket. Never
# deletes anything; deletion stays a human-gated step in the playbook.
#
# Usage: worktree-audit.sh [-b|--base <ref>] [--activity <tsv>] [repo-path]
#   repo-path defaults to the current repo.
#   -b sets the ref the MERGED column checks against (e.g. origin/integration).
#   Without it the base is origin/HEAD, then origin/main, then origin/master.
#   origin/HEAD is the remote's default branch, not necessarily the branch PRs
#   merge into; pass -b when they differ.
#   --activity names a file with one line per worktree. Each line is the path
#   as the WORKTREE column prints it, a tab, then active, inactive or unknown.
#   inactive asserts that no session touched the worktree in the last four
#   days. No file, no row or any other value reads as unknown. Only inactive
#   can reach the safe bucket, and the worktree the audit runs from is active.
set -u

base=""
activity=""
while [ $# -gt 0 ]; do
	case "$1" in
	-b|--base) [ $# -ge 2 ] || { echo "error: $1 needs a ref" >&2; exit 2; }; base="$2"; shift 2 ;;
	--activity) [ $# -ge 2 ] || { echo "error: $1 needs a file" >&2; exit 2; }; activity="$2"; shift 2 ;;
	-h|--help) sed -n '2,/^set -u/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
	-*) echo "error: unknown option: $1" >&2; exit 2 ;;
	*) break ;;
	esac
done

# Activity is read once, before the cd, so a relative path or a pipe works.
acts=""
if [ -z "$activity" ]; then echo "warn: no --activity given; activity is unknown and no worktree is safe" >&2
elif ! acts=$(cat "$activity" 2>/dev/null); then
	acts=""; echo "warn: cannot read $activity; activity is unknown and no worktree is safe" >&2
fi

cur_wt=$(git rev-parse --show-toplevel 2>/dev/null)
repo="${1:-$cur_wt}"
[ -z "$repo" ] && { echo "not in a git repo; pass a repo path" >&2; exit 1; }
cd "$repo" || exit 1
git rev-parse --git-dir >/dev/null 2>&1 || { echo "error: not a git repo: $repo" >&2; exit 1; }

# Main worktree is the first entry; everything else is a candidate.
main_wt=$(git worktree list --porcelain | awk '/^worktree /{print substr($0, 10); exit}')

if [ -z "$base" ]; then
	for cand in "$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null)" origin/main origin/master; do
		[ -n "$cand" ] && git rev-parse --verify --quiet "$cand^{commit}" >/dev/null && { base="$cand"; break; }
	done
	[ -z "$base" ] && { echo "error: no base ref (origin/HEAD, origin/main, origin/master all missing); pass -b <ref>" >&2; exit 1; }
	echo "warn: no -b given; MERGED checks against $base" >&2
fi

# The base drives the merge check. The fetch is best-effort (stale is fine for
# a first pass) and runs before the check, since -b may name a branch not
# fetched yet. The explicit refspec creates it even in a single-branch clone.
case "$base" in
origin/*) git fetch origin "+refs/heads/${base#origin/}:refs/remotes/$base" --quiet 2>/dev/null \
	|| echo "warn: could not fetch $base; merged column may be stale" >&2 ;;
esac
git rev-parse --verify --quiet "$base^{commit}" >/dev/null 2>&1 || { echo "error: base ref not found: $base" >&2; exit 1; }

# PR state by branch, fetched once as [{number, state, head}] with a lowercase
# state. Origin when its CLI can read this repo's PRs, otherwise gh. Empty when
# neither can, and then PR reads ? (unknown) instead of - (no PR).
prs=$(mktemp)
if command -v origin >/dev/null 2>&1 \
	&& raw=$(origin pr list --author "@me" --state all --limit 1000 \
		--json number,status,headRef 2>/dev/null); then
	printf '%s' "$raw" | jq '[.[] | {number, state: .status, head: .headRef}]' > "$prs" 2>/dev/null
elif raw=$(gh pr list --author "@me" --state all --limit 1000 \
	--json number,state,headRefName 2>/dev/null); then
	printf '%s' "$raw" | jq '[.[] | {number, state: (.state | ascii_downcase), head: .headRefName}]' > "$prs" 2>/dev/null
fi
no_pr="-"
[ -s "$prs" ] || { echo "[]" > "$prs"; no_pr="?"; }

now=$(date +%s)

echo "# base: $base"
printf "SIZE\tAGE\tMERGED\tDIRTY\tREMOTE\tPR\tACTIVITY\tBUCKET\tWORKTREE\n"

# Each worktree comes with its lock flag, yes or no, ahead of the path so a
# path with spaces stays whole.
git worktree list --porcelain | awk '/^worktree /{ if (wt != "") print lk "\t" wt; wt = substr($0, 10); lk = "no" }
	/^locked/{ lk = "yes" } END { if (wt != "") print lk "\t" wt }' | while IFS=$'\t' read -r locked wt; do
	[ "$wt" = "$main_wt" ] && continue

	size=$(du -sh "$wt" 2>/dev/null | awk '{print $1}')
	head=$(git -C "$wt" rev-parse HEAD 2>/dev/null)
	head_ts=$(git -C "$wt" log -1 --format='%ct' HEAD 2>/dev/null || echo 0)
	age=$([ "$head_ts" -gt 0 ] 2>/dev/null && echo "$(( (now - head_ts) / 86400 ))d" || echo "?")

	# Squash-merged branches are not ancestors of the base, so PR state is the
	# real signal; merge-base only catches fast-forward/rebase merges.
	git merge-base --is-ancestor "$head" "$base" 2>/dev/null && merged=YES || merged=no

	# Distinguish real WIP (tracked edits) from disposable untracked scratch.
	porcelain=$(git -C "$wt" status --porcelain --untracked-files=normal 2>/dev/null)
	if [ -z "$porcelain" ]; then dirty=clean
	elif printf '%s\n' "$porcelain" | grep -qv '^??'; then
		dirty="wip:$(printf '%s\n' "$porcelain" | grep -cv '^??')"
	else dirty="scratch:$(printf '%s\n' "$porcelain" | grep -c '^??')"; fi

	branch=$(git -C "$wt" symbolic-ref --quiet --short HEAD 2>/dev/null || echo "")
	if [ -z "$branch" ]; then remote=detached
	elif git -C "$wt" show-ref --verify --quiet "refs/remotes/origin/$branch"; then
		[ "$(git -C "$wt" rev-parse "origin/$branch" 2>/dev/null)" = "$head" ] \
			&& remote=pushed \
			|| remote="ahead$(git -C "$wt" rev-list --count "origin/$branch..HEAD" 2>/dev/null)"
	else remote=no-remote; fi

	pr=$([ -n "$branch" ] && jq -r --arg b "$branch" \
		'.[] | select(.head==$b) | "#\(.number)/\(.state)"' "$prs" 2>/dev/null | head -1)
	[ -z "$pr" ] && pr="$no_pr"

	# Activity the caller reported for this exact path, so glint-482 does not
	# match glint-482-r37. The least permissive row wins. No row, or a value
	# other than active or inactive, is unknown. The audit's own worktree is
	# in use.
	act=$(printf '%s\n' "$acts" | wt="$wt" awk -F'\t' '$1 == ENVIRON["wt"] {
		s = (NF == 2 && ($2 == "active" || $2 == "inactive")) ? $2 : "unknown"
		if (v == "" || v == "inactive" || s == "active") v = s }
		END { print (v == "" ? "unknown" : v) }')
	[ "$wt" = "$cur_wt" ] && act=active

	case "$dirty" in wip:*) bucket=hold-wip ;; *)
		case "$locked:$pr" in yes:*) bucket=hold-locked ;; */open|*/draft) bucket=hold-open-pr ;; *)
			if [ "$act" != inactive ]; then bucket=verify-recent-chat
			elif [ "$dirty" != clean ] || [ "$pr" = "?" ]; then bucket=review
			elif [ "$merged" = YES ] || [[ "$pr" == */merged ]]; then bucket=safe
			else bucket=review; fi ;;
		esac ;;
	esac

	printf "%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n" \
		"$size" "$age" "$merged" "$dirty" "$remote" "$pr" "$act" "$bucket" "$wt"
done | sort -t$'\t' -k1,1 -rh

rm -f "$prs"
