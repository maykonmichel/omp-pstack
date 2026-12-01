#!/usr/bin/env bash
# Offline check of skills/poteto-mode/scripts/worktree-audit.sh and its
# --activity adapter. It builds a throwaway repo with disposable worktrees,
# runs the real script with stubbed forge CLIs, and asserts on the report. It
# never removes a worktree.
#
# Usage: bash scripts/test/worktree-audit.test.sh
#
# Verdict vocabulary (the BUCKET column): hold-wip, hold-locked, hold-open-pr,
# verify-recent-chat, review and safe. Only safe marks a removal candidate, and
# it needs MERGED=YES or a merged PR. In most runs gh answers one closed and one
# merged PR, so the lookup works and every other branch shows PR "-". Then the
# most permissive verdict upstream allows is safe, for a merged and clean
# worktree with no chat in the last four days. So the inactive, merged and clean
# worktrees (1) and (7) must get safe, and no row may get a verdict more
# permissive than upstream gave the same row with no recent chat. A locked
# worktree always holds. When gh fails, answers non-JSON or is missing, PR is
# "?" and no row may be safe.
set -u

here=$(cd "$(dirname "$0")/../.." && pwd -P) || exit 1
script="$here/skills/poteto-mode/scripts/worktree-audit.sh"

tmp=$(mktemp -d) && [ -d "$tmp" ] || { echo "not ok - mktemp -d"; exit 1; }
trap 'rm -rf "$tmp"' EXIT
T=$(cd "$tmp" && pwd -P) || exit 1

unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_CEILING_DIRECTORIES="${T%/*}"
export GIT_AUTHOR_NAME=audit GIT_AUTHOR_EMAIL=audit@example.invalid
export GIT_COMMITTER_NAME=audit GIT_COMMITTER_EMAIL=audit@example.invalid

# Forge CLIs, so nothing reaches the network. origin always fails, so gh
# decides. In ok/ gh answers a closed PR for wt-closed and a merged PR for
# wt-squashed, in fail/ it fails, and in garbage/ it answers non-JSON. absent/
# links only the tools the audit runs.
mkdir "$T/ok" "$T/fail" "$T/garbage" "$T/absent" || exit 1
cat > "$T/ok/gh" <<'EOF'
#!/bin/sh
echo '[{"number":1,"state":"CLOSED","headRefName":"wt-closed"},{"number":2,"state":"MERGED","headRefName":"wt-squashed"}]'
EOF
printf '#!/bin/sh\nexit 1\n' > "$T/fail/gh"
printf '#!/bin/sh\necho "not json"\n' > "$T/garbage/gh"
for d in ok fail garbage; do cp "$T/fail/gh" "$T/$d/origin" && chmod +x "$T/$d/gh" "$T/$d/origin" || exit 1; done
for t in bash git awk sed grep head sort du date cat mktemp rm jq; do
	p=$(type -P "$t") || { echo "not ok - $t is not on PATH"; exit 1; }
	ln -s "$p" "$T/absent/$t" || exit 1
done

main="$T/main repo"
git init -q -b main "$main" && mkdir "$main/docs" && echo base > "$main/README" && echo guide > "$main/docs/guide" \
	&& git -C "$main" add README docs && git -C "$main" commit -q -m init || exit 1
# Plain git status hides untracked files here, and the audit must still see them.
git -C "$main" config status.showUntrackedFiles no || exit 1

# Every worktree starts on its own branch at main, so MERGED is YES unless a case adds a commit.
wts=()
add() { git -C "$main" worktree add -q -b "$2" "$1" main || exit 1; wts+=("$1"); }
add "$T/wt" wt                     # (1) clean, inactive
add "$T/wt 2" wt-2                 # (4) no row; its path is the (1) path plus " 2"
add "$T/wt-other" wt-other         # (4) no row; its path is the (1) path plus "-other"
add "$T/wt-edits" wt-edits         # (2) tracked edit, inactive
add "$T/wt-untracked" wt-untracked # (3) untracked file, inactive
add "$T/wt-active" wt-active       # (5) active
add "$T/wt-unknown" wt-unknown     # (6) unknown
add "$T/with spaces/wt 7" wt-7     # (7) spaces in the path, inactive
add "$T/wt-malformed" wt-malformed # INACTIVE is not a valid status
add "$T/wt-mixed" wt-mixed         # an inactive row, then an active row
add "$T/wt-flipped" wt-flipped     # an active row, then an inactive row
add "$T/wt-unmerged" wt-unmerged   # a commit main lacks, inactive
add "$T/wt-closed" wt-closed       # (a) a commit main lacks, PR closed, inactive
add "$T/wt-squashed" wt-squashed   # (b) squash-merged into main, PR merged, inactive
add "$T/wt-locked" wt-locked       # (c) locked, inactive
add "$T/wt locked" wt-locked-2     # (c) locked with a reason, spaces in the path, inactive
echo edit >> "$T/wt-edits/README"
echo notes > "$T/wt-untracked/notes"

# commit <worktree> <file>: one commit main lacks.
commit() { echo "$2" > "$1/$2" && git -C "$1" add "$2" && git -C "$1" commit -q -m "$2" || exit 1; }
commit "$T/wt-unmerged" more
commit "$T/wt-closed" closed
commit "$T/wt-squashed" squashed
git -C "$main" merge -q --squash wt-squashed >/dev/null && git -C "$main" commit -q -m "squash wt-squashed" || exit 1
git -C "$main" worktree lock "$T/wt-locked" \
	&& git -C "$main" worktree lock --reason "held by a session" "$T/wt locked" || exit 1

# The main worktree is marked inactive too and must still never be listed.
{
	printf '%s\tinactive\n' "$T/wt" "$T/wt-edits" "$T/wt-untracked" "$T/with spaces/wt 7" "$T/wt-unmerged" "$main"
	printf '%s\tinactive\n' "$T/wt-closed" "$T/wt-squashed" "$T/wt-locked" "$T/wt locked"
	echo
	printf '%s\tactive\n' "$T/wt-active"
	printf '%s\tunknown\n' "$T/wt-unknown"
	printf '%s\tINACTIVE\n' "$T/wt-malformed"
	printf '%s\tinactive\n%s\tactive\n' "$T/wt-mixed" "$T/wt-mixed"
	printf '%s\tactive\n%s\tinactive\n' "$T/wt-flipped" "$T/wt-flipped"
} > "$T/activity.tsv"

fails=0
ok() { echo "ok - $1"; }
not_ok() { echo "not ok - $1"; fails=$((fails + 1)); }

# run <forge> <dir> <args...>: the real script from <dir> with the ok, fail,
# garbage or absent forge. The report lands in $out and the status in $rc.
run() {
	case $1 in absent) p="$T/absent" ;; *) p="$T/$1:$PATH" ;; esac
	dir=$2; shift 2
	out=$(cd "$dir" && PATH="$p" "$script" -b main "$@" 2>"$T/stderr"); rc=$?
}

# layout <case>: exit 0, the base line, the nine-column header, and nine
# tab-separated cells on one row per linked worktree. Main is never listed.
layout() {
	want=$(printf 'SIZE\tAGE\tMERGED\tDIRTY\tREMOTE\tPR\tACTIVITY\tBUCKET\tWORKTREE')
	if [ "$rc" = 0 ] && [ "$(sed -n 1p <<<"$out")" = "# base: main" ] && [ "$(sed -n 2p <<<"$out")" = "$want" ] \
		&& p="$main" rows="${#wts[@]}" awk -F'\t' 'NR > 2 { n++; if (NF != 9 || $9 == ENVIRON["p"]) bad++ } END { exit (bad || n != ENVIRON["rows"] + 0) }' <<<"$out"
	then ok "$1"; else not_ok "$1 (exit $rc)"; { printf '%s\n' "$out"; cat "$T/stderr"; } | sed 's/^/#   /'; fi
}

# expect <case> <path> <MERGED DIRTY PR ACTIVITY BUCKET>: the one row whose WORKTREE is exactly <path>.
expect() {
	got=$(p="$2" awk -F'\t' 'NR > 2 && $9 == ENVIRON["p"] { r = $3 " " $4 " " $6 " " $7 " " $8; n++ }
		END { print (n == 1 ? r : n + 0 " rows") }' <<<"$out")
	if [ "$got" = "$3" ]; then ok "$1"; else not_ok "$1: got '$got', want '$3'"; fi
}

# bounded <case>: safe needs ACTIVITY inactive, DIRTY clean, a known PR state,
# and MERGED=YES or a merged PR. No row is more permissive than upstream's rule
# with no recent chat (wip holds, an open or draft PR holds, merged or any PR is
# safe, the rest is review). Upstream showed a failed lookup as "-", so "?"
# counts as "-" there.
bounded() {
	if awk -F'\t' 'function perm(b) { return b == "safe" ? 2 : b == "review" ? 1 : 0 }
		NR > 2 {
			pr = $6 == "?" ? "-" : $6
			up = $4 ~ /^wip:/ ? "hold-wip" : pr ~ /\/(open|draft)$/ ? "hold-open-pr" : ($3 == "YES" || pr != "-") ? "safe" : "review"
			if (perm($8) > perm(up) || ($8 == "safe" && ($7 != "inactive" || $4 != "clean" || $6 == "?" || ($3 != "YES" && $6 !~ /\/merged$/)))) bad++
		}
		END { exit (bad > 0) }' <<<"$out"
	then ok "$1"; else not_ok "$1"; fi
}

# unknown_all <case>: every row is unknown and none is safe.
unknown_all() {
	if awk -F'\t' 'NR > 2 && ($7 != "unknown" || $8 == "safe") { bad++ } END { exit (bad > 0) }' <<<"$out"
	then ok "$1"; else not_ok "$1"; fi
}

# pr_all <case> <value>: every PR cell is <value>.
pr_all() {
	if v="$2" awk -F'\t' 'NR > 2 && $6 != ENVIRON["v"] { bad++ } END { exit (bad > 0) }' <<<"$out"
	then ok "$1"; else not_ok "$1"; fi
}

# From outside any worktree, with a relative --activity path and the repo path argument.
run ok "$T" --activity activity.tsv "$main"
layout "nine columns, one row per linked worktree, main never listed"
bounded "no verdict beyond upstream's, and safe only when inactive, clean and merged"
expect "(1) merged, clean, inactive is safe" "$T/wt" "YES clean - inactive safe"
expect "(2) tracked edits are held" "$T/wt-edits" "YES wip:1 - inactive hold-wip"
expect "(3) untracked files are never safe" "$T/wt-untracked" "YES scratch:1 - inactive review"
expect "(4) no row is unknown though the path extends a row's path" "$T/wt 2" "YES clean - unknown verify-recent-chat"
expect "(4) no row is unknown for a dash-suffixed sibling" "$T/wt-other" "YES clean - unknown verify-recent-chat"
expect "(5) active is never safe" "$T/wt-active" "YES clean - active verify-recent-chat"
expect "(6) unknown is never safe" "$T/wt-unknown" "YES clean - unknown verify-recent-chat"
expect "(7) a path with spaces matches its inactive row and is safe" "$T/with spaces/wt 7" "YES clean - inactive safe"
expect "a malformed status reads as unknown" "$T/wt-malformed" "YES clean - unknown verify-recent-chat"
expect "an active row outranks an earlier inactive row for the same path" "$T/wt-mixed" "YES clean - active verify-recent-chat"
expect "an active row outranks a later inactive row for the same path" "$T/wt-flipped" "YES clean - active verify-recent-chat"
expect "inactive alone does not make unmerged work safe" "$T/wt-unmerged" "no clean - inactive review"
expect "(a) a closed PR on unmerged work is review, never safe" "$T/wt-closed" "no clean #1/closed inactive review"
expect "(b) a merged PR on a squash-merged branch is safe" "$T/wt-squashed" "no clean #2/merged inactive safe"
expect "(c) a locked worktree holds" "$T/wt-locked" "YES clean - inactive hold-locked"
expect "(c) a lock with a reason holds a path with spaces" "$T/wt locked" "YES clean - inactive hold-locked"
first=$out

# A pipe is read once, so every worktree still sees its row.
run ok "$T" --activity <(cat "$T/activity.tsv") "$main"
if [ "$rc" = 0 ] && [ "$out" = "$first" ]
then ok "--activity from a pipe matches the file"; else not_ok "--activity from a pipe matches the file"; fi

# From inside a worktree, which the running audit is using.
run ok "$T/with spaces/wt 7/docs" --activity "$T/activity.tsv"
layout "a run from a worktree keeps the layout"
bounded "a run from a worktree stays within upstream's verdicts"
expect "the worktree the audit runs from is active, never safe" "$T/with spaces/wt 7" "YES clean - active verify-recent-chat"
expect "other worktrees keep their rows" "$T/wt" "YES clean - inactive safe"

run ok "$T" "$main"
layout "no --activity keeps the layout"
unknown_all "no --activity: every worktree is unknown, none safe"
expect "no --activity: a lock outranks unknown activity" "$T/wt-locked" "YES clean - unknown hold-locked"

run ok "$T" --activity "$T/missing.tsv" "$main"
layout "a missing --activity file keeps the layout"
unknown_all "a missing --activity file: every worktree is unknown, none safe"

# A failed, unparseable or missing forge leaves PR state unknown, which caps
# every row at review.
for forge in fail garbage absent; do
	case $forge in fail) what="gh fails" ;; garbage) what="gh answers non-JSON" ;; absent) what="no gh or origin" ;; esac
	run "$forge" "$T" --activity activity.tsv "$main"
	layout "$what: the layout holds"
	pr_all "$what: every PR is ?" "?"
	bounded "$what: no row is safe"
	expect "$what: (1) is capped at review" "$T/wt" "YES clean ? inactive review"
	expect "$what: (7) is capped at review" "$T/with spaces/wt 7" "YES clean ? inactive review"
	expect "$what: a lock outranks the review cap" "$T/wt locked" "YES clean ? inactive hold-locked"
done

# The audit only reports. Every worktree and its user files are still there.
gone=0
for d in "${wts[@]}"; do [ -d "$d" ] || gone=$((gone + 1)); done
listed=$(git -C "$main" worktree list --porcelain | grep -c '^worktree ')
if [ "$gone" = 0 ] && [ "$listed" = $((${#wts[@]} + 1)) ] && [ -f "$T/wt-untracked/notes" ] && grep -q edit "$T/wt-edits/README"
then ok "nothing was removed"; else not_ok "nothing was removed ($gone missing, $listed listed)"; fi

[ "$fails" = 0 ] || { echo "# $fails failed"; exit 1; }
