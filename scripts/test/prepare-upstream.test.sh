#!/usr/bin/env bash
# Integration fixture for scripts/prepare-upstream.sh. Builds a tiny monorepo with
# pstack/ and a sibling other/, splits it with the helper's flags, and drives a
# downstream clone of only that split. Local temporary repositories only, no network.
set -euo pipefail

here=$(CDPATH='' cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
helper=$here/../prepare-upstream.sh

root=$(mktemp -d "${TMPDIR:-/tmp}/prepare-upstream-test.XXXXXX")
trap 'rm -rf "$root"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 131' QUIT
trap 'exit 143' TERM

# No user or system git config, a fixed identity, no prompts or editors.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES \
	GIT_COMMON_DIR GIT_NAMESPACE GIT_CONFIG GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT
export HOME="$root/home" XDG_CONFIG_HOME="$root/home/.config"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 GIT_EDITOR=true
export GIT_AUTHOR_NAME='Fixture Author' GIT_AUTHOR_EMAIL=author@fixture.invalid
export GIT_COMMITTER_NAME='Fixture Committer' GIT_COMMITTER_EMAIL=committer@fixture.invalid

fx="$root/fixture with spaces"
mono="$fx/plugins mono"
down="$fx/omp pstack"
htmp="$fx/helper tmp"
next=refs/pstack/next
rc=0
mkdir -p "$HOME" "$htmp"

ok() { printf 'ok - %s\n' "$*"; }

fail() {
	printf 'not ok - %s\n' "$*"
	local f
	for f in out err; do
		[ ! -s "$fx/$f" ] || sed "s/^/  helper $f: /" "$fx/$f" >&2
	done
	exit 1
}

put() { # put <file> <line>...
	local file=$1
	shift
	mkdir -p "$(dirname -- "$file")"
	printf '%s\n' "$@" >"$file"
}

commit_all() { # commit_all <repo> <message>
	git -C "$1" add -A
	git -C "$1" commit -q -m "$2"
}

split_of() { # split_of <monorepo> <revision> <scratch>: the helper's clone and split flags
	git clone -q --no-local --no-tags --single-branch --branch main --sparse -- "$1" "$3" &&
		git -C "$3" sparse-checkout set pstack &&
		git -C "$3" subtree split -q --prefix=pstack --branch=pstack-split "$2" >/dev/null &&
		git -C "$3" rev-parse pstack-split
}

state() { # everything a refused or unchanged run must leave alone
	git -C "$1" symbolic-ref -q HEAD || true
	git -C "$1" rev-parse HEAD
	git -C "$1" for-each-ref --format='%(refname) %(objectname)'
	git -C "$1" status --porcelain --untracked-files=all
	cat "$1/upstream.lock" 2>/dev/null || true
}

run() { # run <downstream> [args...]: that checkout's helper, started outside any repository
	local dir=$1
	shift
	set +e
	(cd "$fx" && TMPDIR="$htmp" "$dir/scripts/prepare-upstream.sh" "$@") >"$fx/out" 2>"$fx/err"
	rc=$?
	set -e
	[ -z "$(ls -A "$htmp")" ] || fail "the helper left files in its temporary directory"
}

refused() { # refused <case> <stderr text> <state before> <downstream>
	[ "$rc" -eq 1 ] || fail "$1: expected exit 1, got $rc"
	grep -qF -- "$2" "$fx/err" || fail "$1: stderr does not say '$2'"
	[ "$(state "$4")" = "$3" ] || fail "$1: the downstream checkout changed"
}

printed_rebase() { sed -n 's/^ *\(git rebase --onto .*\)$/\1/p' "$fx/out"; }

[ -x "$helper" ] || fail "missing executable $helper"

# Monorepo: pstack/ next to a sibling plugin in other/.
git -c init.defaultBranch=main init -q "$mono"
put "$mono/pstack/README.md" '# pstack' '' 'Engineering workflows.' '' 'Install it from the plugin marketplace.'
put "$mono/pstack/skills/a.md" 'a v1'
put "$mono/other/README.md" '# other'
commit_all "$mono" 'init plugins'
mono_root=$(git -C "$mono" rev-parse HEAD)
put "$mono/pstack/skills/b.md" 'b v1'
commit_all "$mono" 'pstack: add skill b'
put "$mono/other/README.md" '# other' 'sibling v2'
commit_all "$mono" 'other: sibling change'
mono_base=$(git -C "$mono" rev-parse HEAD)
base_split=$(split_of "$mono" HEAD "$fx/split base")
[ "$(git -C "$fx/split base" rev-parse "$base_split^{tree}")" = "$(git -C "$mono" rev-parse "$mono_base:pstack")" ] ||
	fail "fixture: the split tree is not pstack/"

# Downstream: a clone of only the split, the helper and lock, then a port-only edit.
git clone -q --no-local --no-tags --single-branch --branch pstack-split -- "$fx/split base" "$down"
git -C "$down" branch -q -m pstack-split main
git -C "$down" remote remove origin
git -C "$down" remote add -t main upstream "$mono"
git -C "$down" config remote.upstream.skipDefaultUpdate true
mkdir -p "$down/scripts"
cp "$helper" "$down/scripts/prepare-upstream.sh"
chmod 755 "$down/scripts/prepare-upstream.sh"
printf '%s %s\n' "$mono_base" "$base_split" >"$down/upstream.lock"
commit_all "$down" 'chore(upstream): track the pstack subtree base'
put "$down/README.md" '# pstack' '' 'Engineering workflows.' '' 'Install it with omp plugin install.'
commit_all "$down" 'docs(omp): port the install line'
if git -C "$down" cat-file -e "$mono_base^{commit}" 2>/dev/null; then
	fail "fixture: the downstream clone holds monorepo commits"
fi

# a. A sibling-only upstream commit keeps the split. The default source is the upstream remote.
put "$mono/other/notes.md" 'sibling only'
commit_all "$mono" 'other: add notes'
mono_sibling=$(git -C "$mono" rev-parse HEAD)
put "$down/untracked scratch.txt" 'untracked files are fine'
before=$(state "$down")
run "$down"
[ "$rc" -eq 0 ] || fail "a. sibling-only: expected exit 0, got $rc"
grep -q 'no pstack changes' "$fx/out" || fail "a. sibling-only: no 'no pstack changes' report"
grep -qF "$mono_sibling" "$fx/out" || fail "a. sibling-only: the report does not name $mono_sibling"
[ "$(state "$down")" = "$before" ] || fail "a. sibling-only: the downstream checkout changed"
if git -C "$down" rev-parse -q --verify "$next" >/dev/null; then fail "a. sibling-only: $next was created"; fi
rm "$down/untracked scratch.txt"
ok "a. sibling-only upstream commit: no pstack changes, HEAD, upstream.lock and refs unchanged"

# An in-scope upstream change, followed by another sibling-only commit.
put "$mono/pstack/skills/a.md" 'a v2'
put "$mono/pstack/skills/c.md" 'c v1'
commit_all "$mono" 'pstack: a v2, add skill c'
put "$mono/other/later.md" 'later sibling'
commit_all "$mono" 'other: later change'
mono_head=$(git -C "$mono" rev-parse HEAD)
new_split=$(split_of "$mono" HEAD "$fx/split new")
[ "$new_split" != "$base_split" ] || fail "fixture: the in-scope change kept the split"

# c. Uncommitted changes to tracked files are refused.
printf 'unstaged\n' >>"$down/README.md"
before=$(state "$down")
run "$down" "$mono"
refused "c. unstaged change" "uncommitted changes to tracked files" "$before" "$down"
git -C "$down" checkout -q -- README.md
printf 'staged\n' >>"$down/README.md"
git -C "$down" add README.md
before=$(state "$down")
run "$down" "$mono"
refused "c. staged change" "uncommitted changes to tracked files" "$before" "$down"
git -C "$down" reset -q --hard HEAD
ok "c. dirty downstream (unstaged or staged) refused, nothing changed"

# Option-like arguments are refused before any clone.
before=$(state "$down")
run "$down" "$mono" --all
refused "revision starting with -" "revision must not start with '-'" "$before" "$down"
if grep -q 'cloning main' "$fx/err"; then fail "revision starting with -: the helper cloned first"; fi
run "$down" --upload-pack=false
refused "source starting with -" "source must not start with '-'" "$before" "$down"
if grep -q 'cloning main' "$fx/err"; then fail "source starting with -: the helper cloned first"; fi
ok "source or revision starting with - refused before cloning, nothing changed"

# e. A malformed lock is refused. Each variant is committed so the checkout stays clean.
git -C "$down" switch -q -c bad-lock
try_lock() { # try_lock <case> <exact upstream.lock bytes> <stderr text>
	printf '%s' "$2" >"$down/upstream.lock"
	commit_all "$down" "bad lock: $1"
	before=$(state "$down")
	run "$down" "$mono"
	refused "$1" "$3" "$before" "$down"
}
nl=$'\n'
try_lock 'e. no final newline' "$mono_base $base_split" malformed
try_lock 'e. two lines' "$mono_base $base_split$nl$mono_base $base_split$nl" malformed
try_lock 'e. one oid' "$mono_base$nl" malformed
try_lock 'e. uppercase hex' "$(printf '%s' "$mono_base" | tr abcdef ABCDEF) $base_split$nl" malformed
try_lock 'e. two spaces' "$mono_base  $base_split$nl" malformed
try_lock 'e. CRLF' "$mono_base $base_split"$'\r\n' malformed
try_lock 'e. trailing space' "$mono_base $base_split $nl" malformed
try_lock 'e. short oid' "${mono_base%?} $base_split$nl" malformed
try_lock 'e. empty' '' malformed
git -C "$down" rm -q upstream.lock
git -C "$down" commit -q -m 'bad lock: missing'
before=$(state "$down")
run "$down" "$mono"
refused "e. missing lock" malformed "$before" "$down"
ok "e. malformed or missing upstream.lock refused, nothing changed"

# A well-formed lock whose split HEAD does not contain is refused.
orphan=$(git -C "$down" commit-tree -m 'unrelated root' "$base_split^{tree}")
try_lock 'lock split unknown here' "$mono_base $mono_base$nl" 'is not an ancestor of HEAD'
try_lock 'lock split off this branch' "$mono_base $orphan$nl" 'is not an ancestor of HEAD'
git -C "$down" switch -q main
git -C "$down" branch -q -D bad-lock
ok "locked split missing from HEAD refused, nothing changed"

# g. A shallow source is refused, as a local path and as a URL.
git clone -q --depth 1 --branch main "file://$mono" "$fx/depth one"
[ "$(git -C "$fx/depth one" rev-parse --is-shallow-repository)" = true ] || fail "fixture: the depth-one clone is not shallow"
before=$(state "$down")
run "$down" "$fx/depth one"
refused "g. shallow local path" "is a shallow repository" "$before" "$down"
run "$down" "file://$fx/depth one"
refused "g. shallow file:// URL" "is a shallow repository" "$before" "$down"
ok "g. shallow source (local path and file:// URL) refused, nothing changed"

# d. Upstream history that does not fast-forward from the lock is refused before any write.
rew="$fx/rewritten plugins"
git clone -q --no-local --single-branch --branch main -- "$mono" "$rew"
new_root=$(git -C "$rew" commit-tree -m 'init plugins (rewritten)' "$mono_root^{tree}")
git -C "$rew" rebase -q --onto "$new_root" "$mono_root" main
git -C "$mono" switch -q -c side
put "$mono/pstack/skills/side.md" 'side only'
commit_all "$mono" 'pstack: side branch'
side_tip=$(git -C "$mono" rev-parse HEAD)
git -C "$mono" switch -q main
before=$(state "$down")
run "$down" "$rew"
refused "d. rewritten upstream" "does not fast-forward" "$before" "$down"
run "$down" "$mono" "$mono_root"
refused "d. revision older than the lock" "does not fast-forward" "$before" "$down"
run "$down" "$mono" "$side_tip"
refused "d. revision outside main" "is not a commit in the main history" "$before" "$down"
ok "d. rewritten upstream, an older revision and a revision outside main refused, no ref or lock change"

# A missing or non-directory pstack prefix is refused.
np="$fx/no pstack"
git -c init.defaultBranch=main init -q "$np"
put "$np/other/README.md" '# other'
commit_all "$np" 'other only'
before=$(state "$down")
run "$down" "$np"
refused "absent pstack/" "pstack/ does not exist" "$before" "$down"
put "$np/pstack" 'a file, not a directory'
commit_all "$np" 'pstack as a file'
run "$down" "$np"
refused "pstack as a file" "is a blob, not a directory" "$before" "$down"
ok "absent or non-directory pstack prefix refused, nothing changed"

# Without git subtree the helper stops before doing anything.
mkdir -p "$fx/empty exec path"
before=$(state "$down")
GIT_EXEC_PATH="$fx/empty exec path" run "$down" "$mono"
refused "missing git subtree" "git subtree is not available" "$before" "$down"
ok "missing git subtree refused, nothing changed"

# f. A conflicting downstream edit stops the printed rebase; --abort restores the checkout.
downc="$fx/omp pstack conflict"
git clone -q --no-local --no-tags --single-branch --branch main -- "$down" "$downc"
git -C "$downc" remote remove origin
put "$downc/skills/a.md" 'a downstream'
commit_all "$downc" 'feat(omp): conflicting edit'
run "$downc" "$mono"
[ "$rc" -eq 0 ] || fail "f. conflict setup: expected exit 0, got $rc"
cmd=$(printed_rebase)
[ "$cmd" = "git rebase --onto $new_split $base_split main" ] || fail "f. unexpected rebase command: $cmd"
conflict_head=$(git -C "$downc" rev-parse HEAD)
set +e
(cd "$downc" && eval "$cmd") >"$fx/rebase.log" 2>&1
rebase_rc=$?
set -e
[ "$rebase_rc" -ne 0 ] || fail "f. the conflicting rebase succeeded"
[ -n "$(git -C "$downc" ls-files -u)" ] || fail "f. the rebase stopped without a conflict: $(cat "$fx/rebase.log")"
git -C "$downc" rebase --abort
[ "$(git -C "$downc" rev-parse HEAD)" = "$conflict_head" ] || fail "f. --abort did not restore HEAD"
[ "$(git -C "$downc" symbolic-ref HEAD)" = refs/heads/main ] || fail "f. --abort did not restore the branch"
[ -z "$(git -C "$downc" status --porcelain --untracked-files=all)" ] || fail "f. the tree is not clean after --abort"
if git -C "$downc" rev-parse -q --verify REBASE_HEAD >/dev/null; then fail "f. a rebase is still in progress"; fi
ok "f. conflicting downstream edit: the printed rebase stops on the conflict, --abort restores the checkout"

# b. An in-scope change is prepared, and the printed rebase really runs.
mono_refs=$(git -C "$mono" for-each-ref --format='%(refname) %(objectname)')
before_head=$(git -C "$down" rev-parse HEAD)
before_lock=$(cat "$down/upstream.lock")
run "$down" "$mono" "$mono_head"
[ "$rc" -eq 0 ] || fail "b. expected exit 0, got $rc"
for oid in "$base_split" "$new_split" "$mono_head"; do
	grep -qF "$oid" "$fx/out" || fail "b. the report does not name $oid"
done
grep -qE "^ *$mono_head $new_split\$" "$fx/out" || fail "b. the report lacks the new lock line"
cmd=$(printed_rebase)
[ "$cmd" = "git rebase --onto $new_split $base_split main" ] || fail "b. unexpected rebase command: $cmd"
[ "$(git -C "$down" rev-parse "$next")" = "$new_split" ] || fail "b. $next is not the new split"
[ "$(git -C "$down" rev-parse HEAD)" = "$before_head" ] || fail "b. the helper moved HEAD"
[ "$(cat "$down/upstream.lock")" = "$before_lock" ] || fail "b. the helper edited upstream.lock"
[ "$(git -C "$mono" for-each-ref --format='%(refname) %(objectname)')" = "$mono_refs" ] ||
	fail "b. the helper changed refs in the source repository"
if git -C "$down" cat-file -e "$mono_head^{commit}" 2>/dev/null; then fail "b. monorepo commits reached the downstream"; fi
(cd "$down" && eval "$cmd") >"$fx/rebase.log" 2>&1 || fail "b. the printed rebase failed: $(cat "$fx/rebase.log")"
[ "$(git -C "$down" symbolic-ref HEAD)" = refs/heads/main ] || fail "b. the rebase left main"
[ -z "$(git -C "$down" status --porcelain --untracked-files=all)" ] || fail "b. the tree is not clean after the rebase"
git -C "$down" merge-base --is-ancestor "$new_split" main || fail "b. main is not based on the new split"
[ "$(git -C "$down" rev-list --count "$new_split..main")" -eq 2 ] || fail "b. expected the two downstream commits on top"
[ "$(git -C "$down" show main:skills/a.md)" = 'a v2' ] || fail "b. the new upstream content is missing"
[ "$(git -C "$down" show main:skills/c.md)" = 'c v1' ] || fail "b. the new upstream file is missing"
[ "$(git -C "$down" show main:README.md)" = "$(printf '%s\n' '# pstack' '' 'Engineering workflows.' '' 'Install it with omp plugin install.')" ] ||
	fail "b. the downstream edit was lost"
git -C "$down" ls-tree -r --name-only main >"$fx/paths"
git -C "$down" log --all --format= --name-only >>"$fx/paths"
if grep -qE '^(other|pstack)/' "$fx/paths"; then fail "b. sibling or prefixed paths reached the downstream"; fi
printf '%s %s\n' "$mono_head" "$new_split" >"$down/upstream.lock"
git -C "$down" commit -q -m 'chore(upstream): sync pstack' -- upstream.lock
run "$down" "$mono"
[ "$rc" -eq 0 ] || fail "b. after the lock commit: expected exit 0, got $rc"
grep -q 'no pstack changes' "$fx/out" || fail "b. after the lock commit the helper still reports changes"
ok "b. in-scope change: exact OIDs and rebase command printed; the printed rebase keeps new pstack content and the downstream edit, no sibling files"
