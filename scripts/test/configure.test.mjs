import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { modelOrigin } from "../../skills/setup-pstack/scripts/configure.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const script = path.join(root, "skills/setup-pstack/scripts/configure.mjs");
const MARKER = "<!-- omp-pstack:managed v1 -->";
const PAST = new Date("2001-01-01T00:00:00Z");

const CATALOG = {
  models: [
    model("anthropic", "claude-opus-5-5", ["low", "medium", "high", "xhigh", "max"]),
    model("anthropic", "claude-fable-5-2", ["low", "medium", "high", "xhigh", "max"]),
    model("google", "gemini-4-neon", ["low", "medium", "high", "xhigh"]),
    model("apple", "on-device", null),
    model("openai", "gpt-6-mini", ["low", "medium"]),
    model("ollama", "qwen3:8b", ["minimal", "low", "medium", "high"]),
    model("openrouter", "anthropic/claude-sonnet-5", ["minimal", "low", "medium", "high", "xhigh"]),
    model("deepseek", "deepseek-flash", ["high", "max"]),
    model("zai", "glm-5", ["low", "medium", "high"]),
    model("zai", "glm-5:high", null),
    model("evil", "seat\n<!-- omp-pstack:budget large -->", ["low", "medium", "high", "xhigh"]),
    model("evil", "seat-->end", ["low", "medium", "high", "xhigh"]),
    { ...model("openai", "text-embedding-4", null), kind: "embedding" },
  ],
};

const STUB = `#!/bin/sh
printf '%s\\n' "$*" >> "$STUB_LOG"
if [ "$*" = "config path" ]; then
  printf '%s\\n' "$STUB_PROFILE"
elif [ "$*" = "models --json" ]; then
  cat "$STUB_MODELS"
else
  echo "stub omp: unexpected arguments: $*" >&2
  exit 64
fi
`;

function model(provider, id, thinking) {
  return { provider, kind: "chat", id, selector: `${provider}/${id}`, thinking };
}

function choices(roles = {}, budget = "large") {
  return {
    budget,
    roles: {
      feature: "inherit-parent",
      bug: "inherit-parent",
      perf: "inherit-parent",
      hillclimb: "inherit-parent",
      judgment: "inherit-parent",
      swarm: "inherit-parent",
      arena: ["inherit-parent"],
      judge: [],
      review: ["inherit-parent"],
      ...roles,
    },
  };
}

function expectedBody() {
  const text = fs.readFileSync(path.join(root, "agents/poteto-agent.md"), "utf8").replace(/\r\n?/g, "\n");
  const close = /^---\n[\s\S]*?\n---\n/.exec(text);
  assert.ok(close, "agents/poteto-agent.md has frontmatter");
  const body = text.slice(close[0].length).replace(/^\n+/, "");
  return body.endsWith("\n") ? body : `${body}\n`;
}

function makeProfile(t, scriptPath = script) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pstack-configure-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stub = path.join(dir, "stub");
  const profileDir = path.join(dir, "profile");
  fs.mkdirSync(path.join(stub, "bin"), { recursive: true });
  fs.mkdirSync(profileDir);
  fs.writeFileSync(path.join(stub, "bin", "omp"), STUB, { mode: 0o755 });
  fs.writeFileSync(path.join(stub, "models.json"), JSON.stringify(CATALOG));
  const log = path.join(stub, "omp.log");
  const env = {
    PATH: `${path.join(stub, "bin")}:/usr/bin:/bin`,
    STUB_PROFILE: profileDir,
    STUB_MODELS: path.join(stub, "models.json"),
    STUB_LOG: log,
  };
  const agents = path.join(profileDir, "agents");
  return {
    dir,
    profileDir,
    agents,
    file: (name) => path.join(agents, `${name}.md`),
    ompCalls() {
      const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
      fs.rmSync(log, { force: true });
      return calls;
    },
    run(args, input = "") {
      const result = spawnSync(process.execPath, [scriptPath, ...args], {
        input: typeof input === "string" ? input : JSON.stringify(input),
        encoding: "utf8",
        env,
      });
      let json = null;
      try {
        json = JSON.parse(result.stdout);
      } catch {}
      return { status: result.status, stdout: result.stdout, stderr: result.stderr, json };
    },
    apply(input) {
      const result = this.run(["--apply"], input);
      assert.equal(result.status, 0, result.stderr);
      return result.json;
    },
  };
}

function snapshot(dir) {
  if (!fs.existsSync(dir)) return null;
  const entries = {};
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const stats = fs.lstatSync(full);
    if (stats.isSymbolicLink()) entries[name] = { link: fs.readlinkSync(full) };
    else if (stats.isDirectory()) entries[name] = snapshot(full);
    else entries[name] = { text: fs.readFileSync(full, "utf8"), mtimeMs: stats.mtimeMs, mode: stats.mode };
  }
  return { mtimeMs: fs.statSync(dir).mtimeMs, entries };
}

function ageTree(dir) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.lstatSync(full).isSymbolicLink()) continue;
    if (fs.statSync(full).isDirectory()) ageTree(full);
    else fs.utimesSync(full, PAST, PAST);
  }
  fs.utimesSync(dir, PAST, PAST);
}

function readAgent(file) {
  const text = fs.readFileSync(file, "utf8");
  const [, front, rest] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  const fields = Object.fromEntries(
    front.split("\n").map((line) => {
      const at = line.indexOf(":");
      return [line.slice(0, at), line.slice(at + 1).trim()];
    }),
  );
  return { text, fields, rest };
}

function agentFiles(dir) {
  return fs.readdirSync(dir).sort();
}

function summary(plan) {
  return plan.agents.map(({ name, model, thinkingLevel, action }) => [name, model, thinkingLevel, action]);
}

test("a preview prints the plan and writes nothing, not even the agents directory", (t) => {
  const profile = makeProfile(t);
  const before = snapshot(profile.profileDir);
  const result = profile.run([], choices());
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(Object.keys(result.json), [
    "agentsDir",
    "budget",
    "applied",
    "agents",
    "retire",
    "ignoredUnmarked",
    "panels",
  ]);
  assert.equal(result.json.agentsDir, profile.agents);
  assert.equal(result.json.applied, false);
  assert.deepEqual(Object.keys(result.json.agents[0]), [
    "name",
    "role",
    "seat",
    "path",
    "choice",
    "model",
    "thinkingLevel",
    "origin",
    "action",
  ]);
  assert.deepEqual(
    result.json.agents.map((agent) => [agent.name, agent.path, agent.action]),
    [
      "pstack-feature",
      "pstack-bug",
      "pstack-perf",
      "pstack-hillclimb",
      "pstack-judgment",
      "pstack-swarm",
      "pstack-arena-1",
      "pstack-review-1",
    ].map((name) => [name, profile.file(name), "create"]),
  );
  assert.equal(fs.existsSync(profile.agents), false);
  assert.deepEqual(snapshot(profile.profileDir), before);
});

test("apply under a large budget writes every role at its level, capped to what the model supports", (t) => {
  const profile = makeProfile(t);
  const input = choices({
    feature: "anthropic/claude-opus-5-5",
    bug: "google/gemini-4-neon",
    perf: "apple/on-device",
    hillclimb: "openai/gpt-6-mini",
    judgment: "ollama/qwen3:8b",
    swarm: "deepseek/deepseek-flash",
    arena: ["anthropic/claude-fable-5-2", "google/gemini-4-neon:xhigh", "auto"],
    judge: ["google/gemini-4-neon:low"],
    review: ["openrouter/anthropic/claude-sonnet-5", "ollama/qwen3:8b:medium"],
  });
  const plan = profile.apply(input);
  assert.equal(plan.applied, true);
  assert.deepEqual(summary(plan), [
    ["pstack-feature", "anthropic/claude-opus-5-5", "xhigh", "create"],
    ["pstack-bug", "google/gemini-4-neon", "xhigh", "create"],
    ["pstack-perf", "apple/on-device", null, "create"],
    ["pstack-hillclimb", "openai/gpt-6-mini", "medium", "create"],
    ["pstack-judgment", "ollama/qwen3:8b", "high", "create"],
    ["pstack-swarm", "deepseek/deepseek-flash", "high", "create"],
    ["pstack-arena-1", "anthropic/claude-fable-5-2", "high", "create"],
    ["pstack-arena-2", "google/gemini-4-neon", "xhigh", "create"],
    ["pstack-arena-3", null, null, "create"],
    ["pstack-judge-1", "google/gemini-4-neon", "low", "create"],
    ["pstack-review-1", "openrouter/anthropic/claude-sonnet-5", "high", "create"],
    ["pstack-review-2", "ollama/qwen3:8b", "medium", "create"],
  ]);
  assert.deepEqual(agentFiles(profile.agents), plan.agents.map((agent) => `${agent.name}.md`).sort());

  const body = expectedBody();
  assert.equal(
    fs.readFileSync(profile.file("pstack-arena-2"), "utf8"),
    [
      "---",
      "name: pstack-arena-2",
      'description: "pstack `arena runners` role, seat 2. Runs google/gemini-4-neon at xhigh (origin google). Spawn it only from a pstack workflow."',
      "autoloadSkills: [poteto-mode]",
      'model: "google/gemini-4-neon"',
      "thinking-level: xhigh",
      "---",
      MARKER,
      "<!-- omp-pstack:choice google/gemini-4-neon:xhigh -->",
      "",
      body,
    ].join("\n"),
  );

  for (const agent of plan.agents) {
    const { text, fields, rest } = readAgent(agent.path);
    assert.ok(!text.includes("\r"), `${agent.name} uses LF line endings`);
    assert.equal(fields.name, agent.name);
    assert.equal(fields.autoloadSkills, "[poteto-mode]");
    assert.equal(fields.model, agent.model === null ? undefined : JSON.stringify(agent.model));
    assert.equal(fields["thinking-level"], agent.thinkingLevel ?? undefined);
    assert.ok(!JSON.parse(fields.description).includes("\n"));
    const budgetLine = agent.name === "pstack-feature" ? ["<!-- omp-pstack:budget large -->"] : [];
    assert.equal(
      rest,
      [MARKER, `<!-- omp-pstack:choice ${agent.choice} -->`, ...budgetLine, "", body].join("\n"),
      `${agent.name} carries the marker, its raw choice, and the poteto-agent body`,
    );
  }
  assert.match(
    JSON.parse(readAgent(profile.file("pstack-perf")).fields.description),
    /^pstack `perf-issue` role\. Runs apple\/on-device with no level control \(origin unknown\)\./,
  );
  assert.match(
    JSON.parse(readAgent(profile.file("pstack-arena-3")).fields.description),
    /^pstack `arena runners` role, seat 3\. Runs on the parent's model \(auto\)\./,
  );
});

test("medium and small budgets lower each role's level and cap explicit levels at the ceiling", (t) => {
  const profile = makeProfile(t);
  const roles = {
    feature: "anthropic/claude-opus-5-5",
    bug: "zai/glm-5",
    hillclimb: "openai/gpt-6-mini",
    judgment: "zai/glm-5:high",
    swarm: "anthropic/claude-opus-5-5",
    arena: ["google/gemini-4-neon:xhigh", "openrouter/anthropic/claude-sonnet-5"],
    judge: ["ollama/qwen3:8b:xhigh"],
    review: ["ollama/qwen3:8b"],
  };
  const medium = profile.apply(choices(roles, "medium"));
  assert.deepEqual(summary(medium), [
    ["pstack-feature", "anthropic/claude-opus-5-5", "high", "create"],
    ["pstack-bug", "zai/glm-5", "high", "create"],
    ["pstack-perf", null, null, "create"],
    ["pstack-hillclimb", "openai/gpt-6-mini", "medium", "create"],
    ["pstack-judgment", "zai/glm-5:high", null, "create"],
    ["pstack-swarm", "anthropic/claude-opus-5-5", "medium", "create"],
    ["pstack-arena-1", "google/gemini-4-neon", "high", "create"],
    ["pstack-arena-2", "openrouter/anthropic/claude-sonnet-5", "medium", "create"],
    ["pstack-judge-1", "ollama/qwen3:8b", "high", "create"],
    ["pstack-review-1", "ollama/qwen3:8b", "medium", "create"],
  ]);
  assert.match(fs.readFileSync(profile.file("pstack-feature"), "utf8"), /^<!-- omp-pstack:budget medium -->$/m);

  const small = profile.apply(choices(roles, "small"));
  assert.deepEqual(summary(small), [
    ["pstack-feature", "anthropic/claude-opus-5-5", "medium", "update"],
    ["pstack-bug", "zai/glm-5", "medium", "update"],
    ["pstack-perf", null, null, "unchanged"],
    ["pstack-hillclimb", "openai/gpt-6-mini", "medium", "unchanged"],
    ["pstack-judgment", "zai/glm-5:high", null, "unchanged"],
    ["pstack-swarm", "anthropic/claude-opus-5-5", "low", "update"],
    ["pstack-arena-1", "google/gemini-4-neon", "medium", "update"],
    ["pstack-arena-2", "openrouter/anthropic/claude-sonnet-5", "low", "update"],
    ["pstack-judge-1", "ollama/qwen3:8b", "medium", "update"],
    ["pstack-review-1", "ollama/qwen3:8b", "low", "update"],
  ]);
  assert.deepEqual(small.agents[0].changes, {
    thinkingLevel: { from: "high", to: "medium" },
    budget: { from: "medium", to: "small" },
  });
  assert.match(fs.readFileSync(profile.file("pstack-feature"), "utf8"), /^<!-- omp-pstack:budget small -->$/m);
  assert.equal(readAgent(profile.file("pstack-swarm")).fields["thinking-level"], "low");
});

test("a second identical apply changes no bytes and touches no file", (t) => {
  const profile = makeProfile(t);
  const input = choices({
    feature: "anthropic/claude-opus-5-5",
    arena: ["anthropic/claude-fable-5-2", "google/gemini-4-neon:xhigh", "inherit-parent"],
    judge: ["google/gemini-4-neon"],
  });
  profile.apply(input);
  ageTree(profile.agents);
  const before = snapshot(profile.agents);
  const again = profile.apply(input);
  assert.ok(again.agents.every((agent) => agent.action === "unchanged" && !("changes" in agent)));
  assert.deepEqual(again.retire, []);
  assert.deepEqual(snapshot(profile.agents), before);
  assert.equal(before.mtimeMs, PAST.getTime());
});

test("shrinking a panel retires only the managed seats past its new length", (t) => {
  const profile = makeProfile(t);
  const three = choices({ arena: ["anthropic/claude-fable-5-2", "google/gemini-4-neon", "auto"] });
  profile.apply(three);
  const shrunk = profile.apply(choices({ arena: ["anthropic/claude-fable-5-2"] }));
  assert.deepEqual(
    shrunk.retire,
    ["pstack-arena-2", "pstack-arena-3"].map((name) => ({ name, path: profile.file(name) })),
  );
  assert.deepEqual(shrunk.ignoredUnmarked, []);
  assert.ok(shrunk.agents.every((agent) => agent.action === "unchanged"));
  assert.ok(!fs.existsSync(profile.file("pstack-arena-2")));
  assert.ok(!fs.existsSync(profile.file("pstack-arena-3")));

  profile.apply(three);
  const userFile = "---\nname: pstack-arena-3\ndescription: my own seat\n---\n\nMine.\n";
  fs.writeFileSync(profile.file("pstack-arena-3"), userFile);
  const result = profile.apply(choices({ arena: ["anthropic/claude-fable-5-2"] }));
  assert.deepEqual(result.retire, [{ name: "pstack-arena-2", path: profile.file("pstack-arena-2") }]);
  assert.deepEqual(result.ignoredUnmarked, [{ name: "pstack-arena-3", path: profile.file("pstack-arena-3") }]);
  assert.ok(!fs.existsSync(profile.file("pstack-arena-2")));
  assert.equal(fs.readFileSync(profile.file("pstack-arena-3"), "utf8"), userFile);
  assert.ok(fs.existsSync(profile.file("pstack-arena-1")));
});

test("panel seats order numerically, so seat 10 follows seat 9", (t) => {
  const profile = makeProfile(t);
  const eleven = Array.from({ length: 11 }, () => "inherit-parent");
  const plan = profile.apply(choices({ review: eleven }));
  const seats = Array.from({ length: 11 }, (_, index) => `pstack-review-${index + 1}`);
  assert.deepEqual(
    plan.agents.filter((agent) => agent.role === "review").map((agent) => [agent.name, agent.seat]),
    seats.map((name, index) => [name, index + 1]),
  );
  assert.deepEqual(profile.run(["--current"]).json.roles.review, eleven);
  const shrunk = profile.apply(choices({ review: eleven.slice(0, 9) }));
  assert.deepEqual(
    shrunk.retire.map((entry) => entry.name),
    ["pstack-review-10", "pstack-review-11"],
  );
});

test("an unavailable selector fails the whole run and leaves the profile untouched", (t) => {
  const profile = makeProfile(t);
  profile.apply(choices({ feature: "anthropic/claude-opus-5-5" }));
  const before = snapshot(profile.profileDir);
  for (const missing of ["anthropic/claude-opus-9", "openai/text-embedding-4"]) {
    const result = profile.run(["--apply"], choices({ feature: "google/gemini-4-neon", arena: [missing] }));
    assert.equal(result.status, 1);
    assert.equal(result.json.errors.length, 1);
    assert.match(result.json.errors[0], /pstack-arena-1/);
    assert.match(result.json.errors[0], /not available on this installation/);
    assert.match(result.json.errors[0], /inherit-parent/);
    assert.match(result.stderr, /not available on this installation/);
    assert.deepEqual(snapshot(profile.profileDir), before);
  }
});

test("a choice the marker cannot record is refused even when the catalog lists it", (t) => {
  const profile = makeProfile(t);
  profile.apply(choices());
  const before = snapshot(profile.profileDir);
  for (const choice of [
    "evil/seat\n<!-- omp-pstack:budget large -->",
    "evil/seat\n<!-- omp-pstack:budget large -->:high",
    "evil/seat-->end",
  ]) {
    const result = profile.run(["--apply"], choices({ bug: choice }));
    assert.equal(result.status, 1, JSON.stringify(choice));
    assert.equal(result.json.errors.length, 1);
    assert.match(result.json.errors[0], /^roles\.bug \(pstack-bug\): .+ contains a control character or "-->"/);
    assert.deepEqual(snapshot(profile.profileDir), before);
  }
});

test("an unmarked file at a generated name stops every write", (t) => {
  const profile = makeProfile(t);
  fs.mkdirSync(profile.agents);
  const userFile = "---\nname: pstack-perf\ndescription: hand written\n---\n\nKeep me.\n";
  fs.writeFileSync(profile.file("pstack-perf"), userFile);
  const before = snapshot(profile.profileDir);
  const result = profile.run(["--apply"], choices({ feature: "anthropic/claude-opus-5-5" }));
  assert.equal(result.status, 1);
  assert.equal(result.json.errors.length, 1);
  assert.match(result.json.errors[0], /pstack-perf\.md exists without the <!-- omp-pstack:managed v1 --> line/);
  assert.deepEqual(snapshot(profile.profileDir), before);
  assert.deepEqual(agentFiles(profile.agents), ["pstack-perf.md"]);
});

test("a file that only mentions the marker inside its text is still unmarked", (t) => {
  const profile = makeProfile(t);
  const mention = (name) =>
    `---\nname: ${name}\ndescription: hand written\n---\nI copied ${MARKER} from a pstack file, but setup does not own this one.\n`;
  fs.mkdirSync(profile.agents);
  fs.writeFileSync(profile.file("pstack-perf"), mention("pstack-perf"));
  const before = snapshot(profile.profileDir);
  const collision = profile.run(["--apply"], choices());
  assert.equal(collision.status, 1);
  assert.equal(collision.json.errors.length, 1);
  assert.match(collision.json.errors[0], /pstack-perf\.md exists without the <!-- omp-pstack:managed v1 --> line/);
  assert.deepEqual(snapshot(profile.profileDir), before);

  fs.rmSync(profile.file("pstack-perf"));
  profile.apply(choices({ arena: ["inherit-parent", "inherit-parent", "inherit-parent"] }));
  fs.writeFileSync(profile.file("pstack-arena-3"), mention("pstack-arena-3"));
  const shrunk = profile.apply(choices());
  assert.deepEqual(shrunk.retire, [{ name: "pstack-arena-2", path: profile.file("pstack-arena-2") }]);
  assert.deepEqual(shrunk.ignoredUnmarked, [{ name: "pstack-arena-3", path: profile.file("pstack-arena-3") }]);
  assert.equal(fs.readFileSync(profile.file("pstack-arena-3"), "utf8"), mention("pstack-arena-3"));
});

test("a symbolic link at a target or retired seat is refused and nothing is written", (t) => {
  const profile = makeProfile(t);
  profile.apply(choices({ arena: ["inherit-parent", "inherit-parent"] }));
  const outside = path.join(profile.dir, "outside.md");
  const state = () => ({
    profile: snapshot(profile.profileDir),
    outside: { text: fs.readFileSync(outside, "utf8"), mtimeMs: fs.statSync(outside).mtimeMs },
  });
  fs.copyFileSync(profile.file("pstack-bug"), outside);
  fs.rmSync(profile.file("pstack-bug"));
  fs.symlinkSync(outside, profile.file("pstack-bug"));
  const before = state();
  const result = profile.run(["--apply"], choices({ bug: "anthropic/claude-opus-5-5" }));
  assert.equal(result.status, 1);
  assert.match(result.json.errors.join("\n"), /pstack-bug\.md is a symbolic link/);
  assert.deepEqual(state(), before);

  fs.rmSync(profile.file("pstack-bug"));
  fs.copyFileSync(outside, profile.file("pstack-bug"));
  fs.copyFileSync(profile.file("pstack-arena-2"), outside);
  fs.rmSync(profile.file("pstack-arena-2"));
  fs.symlinkSync(outside, profile.file("pstack-arena-2"));
  const retired = state();
  const shrink = profile.run(["--apply"], choices({ bug: "anthropic/claude-opus-5-5", arena: ["inherit-parent"] }));
  assert.equal(shrink.status, 1);
  assert.match(shrink.json.errors.join("\n"), /pstack-arena-2\.md is a symbolic link/);
  assert.deepEqual(state(), retired);
});

test("invalid input is rejected with every error and the profile untouched", (t) => {
  const profile = makeProfile(t);
  profile.apply(choices());
  const before = snapshot(profile.profileDir);
  const withoutPerf = choices();
  delete withoutPerf.roles.perf;
  const cases = [
    ["{", /input: not valid JSON/],
    [[], /input: expected a JSON object/],
    [{ ...choices(), budget: "huge" }, /budget: "huge" is not a budget/],
    [{ roles: choices().roles }, /budget: missing/],
    [withoutPerf, /roles\.perf: missing/],
    [choices({ hardest: "inherit-parent" }), /unknown role "hardest"/],
    [choices({ arena: "inherit-parent" }), /roles\.arena: expected a list/],
    [choices({ review: [1] }), /roles\.review\[0\]: expected a choice string/],
    [choices({ bug: ["inherit-parent"] }), /roles\.bug: expected a choice string/],
    [choices({ bug: "anthropic/claude-opus-5-5:max" }), /asks for level "max"\. Use low, medium, high or xhigh/],
    [choices({ bug: "anthropic/claude-opus-5-5:hi" }), /asks for level "hi"/],
    [choices({ swarm: "deepseek/deepseek-flash" }, "small"), /pstack-swarm.*supports high, max, nothing at or below low/],
  ];
  for (const [input, pattern] of cases) {
    const result = profile.run(["--apply"], input);
    assert.equal(result.status, 1, `${JSON.stringify(input)} should fail`);
    assert.match(result.json.errors.join("\n"), pattern);
    assert.deepEqual(snapshot(profile.profileDir), before);
  }

  fs.writeFileSync(profile.file("pstack-hillclimb"), "---\nname: pstack-hillclimb\ndescription: mine\n---\n");
  const many = profile.run(
    ["--apply"],
    choices({ feature: "anthropic/claude-opus-9", arena: ["google/gemini-4-neon:max"] }, "huge"),
  );
  assert.equal(many.status, 1);
  assert.equal(many.json.errors.length, 4);
  assert.match(many.json.errors[0], /budget: "huge"/);
  assert.match(many.json.errors[1], /pstack-feature.*not available/);
  assert.match(many.json.errors[2], /pstack-hillclimb\.md exists without/);
  assert.match(many.json.errors[3], /pstack-arena-1.*asks for level "max"/);
});

test("usage errors exit 2 without touching the profile", (t) => {
  const profile = makeProfile(t);
  for (const args of [["--bogus"], ["--judge"], ["--judge", "claude-opus-5-5"], ["--apply", "--current"]]) {
    const result = profile.run(args, choices());
    assert.equal(result.status, 2, args.join(" "));
    assert.match(result.stderr, /usage:/);
  }
  assert.equal(fs.existsSync(profile.agents), false);
});

test("panel diversity counts known origins, not gateways or seat names", (t) => {
  const profile = makeProfile(t);
  const preview = (arena) => {
    const result = profile.run([], choices({ arena }));
    assert.equal(result.status, 0, result.stderr);
    return result.json.panels.arena;
  };
  assert.deepEqual(preview(["anthropic/claude-opus-5-5", "anthropic/claude-fable-5-2"]), {
    seats: 2,
    origins: ["anthropic"],
    diversity: "single-vendor",
  });
  assert.deepEqual(preview(["openrouter/anthropic/claude-sonnet-5", "anthropic/claude-opus-5-5"]), {
    seats: 2,
    origins: ["anthropic"],
    diversity: "single-vendor",
  });
  assert.deepEqual(preview(["anthropic/claude-opus-5-5", "google/gemini-4-neon"]), {
    seats: 2,
    origins: ["anthropic", "google"],
    diversity: "cross-vendor",
  });
  assert.deepEqual(preview(["inherit-parent", "auto", "inherit-parent"]), {
    seats: 3,
    origins: [],
    diversity: "same-model",
  });
  assert.deepEqual(preview([]), { seats: 0, origins: [], diversity: "same-model" });
  assert.equal(preview(["anthropic/claude-opus-5-5", "inherit-parent"]).diversity, "unknown");
  assert.equal(preview(["anthropic/claude-opus-5-5", "apple/on-device"]).diversity, "unknown");
  const gateway = profile.run([], choices({ review: ["openrouter/anthropic/claude-sonnet-5"] }));
  assert.equal(gateway.json.agents.find((agent) => agent.name === "pstack-review-1").origin, "anthropic");
});

test("--judge picks the first seat from another known origin, in numeric seat order", (t) => {
  const profile = makeProfile(t);
  profile.apply(choices({ judge: ["anthropic/claude-fable-5-2", "inherit-parent", "google/gemini-4-neon"] }));
  profile.ompCalls();
  assert.deepEqual(profile.run(["--judge", "anthropic/claude-opus-5-5"]).json, {
    judge: "pstack-judge-3",
    model: "google/gemini-4-neon",
    origin: "google",
    parentOrigin: "anthropic",
    skipped: [
      { name: "pstack-judge-1", reason: "same origin anthropic" },
      { name: "pstack-judge-2", reason: "inherited seat never judges" },
    ],
  });
  assert.equal(profile.run(["--judge", "openrouter/anthropic/claude-sonnet-5:high"]).json.judge, "pstack-judge-3");
  assert.equal(profile.run(["--judge", "google/gemini-4-neon"]).json.judge, "pstack-judge-1");

  const unknown = profile.run(["--judge", "apple/on-device"]);
  assert.equal(unknown.status, 0);
  assert.equal(unknown.json.judge, null);
  assert.equal(unknown.json.parentOrigin, null);
  assert.match(unknown.json.reason, /unknown/);
  assert.deepEqual(profile.ompCalls(), Array(4).fill("config path"));

  profile.apply(choices({ judge: ["anthropic/claude-fable-5-2", "openrouter/anthropic/claude-sonnet-5", "apple/on-device"] }));
  const same = profile.run(["--judge", "anthropic/claude-opus-5-5"]);
  assert.equal(same.status, 0);
  assert.equal(same.json.judge, null);
  assert.match(same.json.reason, /no pstack-judge seat comes from a known origin other than anthropic/);
  assert.deepEqual(same.json.skipped, [
    { name: "pstack-judge-1", reason: "same origin anthropic" },
    { name: "pstack-judge-2", reason: "same origin anthropic" },
    { name: "pstack-judge-3", reason: "origin of apple/on-device unknown" },
  ]);

  const numeric = [
    "anthropic/claude-fable-5-2",
    "inherit-parent",
    "google/gemini-4-neon",
    ...Array(6).fill("inherit-parent"),
    "openai/gpt-6-mini",
  ];
  profile.apply(choices({ judge: numeric }));
  fs.writeFileSync(profile.file("pstack-judge-2"), "---\nname: pstack-judge-2\ndescription: mine\nmodel: google/gemini-4-neon\n---\n");
  const ordered = profile.run(["--judge", "anthropic/claude-opus-5-5"]).json;
  assert.equal(ordered.judge, "pstack-judge-3");
  assert.deepEqual(ordered.skipped, [
    { name: "pstack-judge-1", reason: "same origin anthropic" },
    { name: "pstack-judge-2", reason: "not managed by setup-pstack" },
  ]);

  profile.apply(choices({ judge: [] }));
  const none = profile.run(["--judge", "anthropic/claude-opus-5-5"]).json;
  assert.equal(none.judge, null);
  assert.match(none.reason, /no managed pstack-judge seat/);
});

test("--current reports the unconfigured defaults, then round-trips what was applied", (t) => {
  const profile = makeProfile(t);
  assert.deepEqual(profile.run(["--current"]).json, {
    configured: false,
    budget: "large",
    roles: {
      feature: "inherit-parent",
      bug: "inherit-parent",
      perf: "inherit-parent",
      hillclimb: "inherit-parent",
      judgment: "inherit-parent",
      swarm: "inherit-parent",
      arena: [],
      judge: [],
      review: [],
    },
  });
  const input = choices(
    {
      feature: "anthropic/claude-opus-5-5",
      bug: "auto",
      judgment: "zai/glm-5:high",
      swarm: "ollama/qwen3:8b",
      arena: ["anthropic/claude-fable-5-2", "google/gemini-4-neon:xhigh", "inherit-parent"],
      judge: ["google/gemini-4-neon"],
      review: ["ollama/qwen3:8b:medium", "auto"],
    },
    "medium",
  );
  profile.apply(input);
  profile.ompCalls();
  const current = profile.run(["--current"]);
  assert.equal(current.status, 0, current.stderr);
  assert.deepEqual(current.json, { configured: true, ...input });
  assert.deepEqual(profile.ompCalls(), ["config path"]);
  const again = profile.apply(current.json);
  assert.ok(again.agents.every((agent) => agent.action === "unchanged"));
});

test("--current reports no budget once its record is gone, and that selection cannot be applied", (t) => {
  const profile = makeProfile(t);
  const roles = { bug: "anthropic/claude-opus-5-5", arena: ["google/gemini-4-neon"] };
  profile.apply(choices({ ...roles, feature: "anthropic/claude-opus-5-5" }, "small"));
  fs.rmSync(profile.file("pstack-feature"));
  const current = profile.run(["--current"]);
  assert.equal(current.status, 0, current.stderr);
  assert.deepEqual(current.json, { configured: true, ...choices(roles), budget: null });
  const before = snapshot(profile.profileDir);
  for (const args of [[], ["--apply"]]) {
    const result = profile.run(args, current.json);
    assert.equal(result.status, 1);
    assert.deepEqual(result.json.errors, [
      "budget: null. No budget is recorded, so ask the user to choose large, medium or small",
    ]);
    assert.deepEqual(snapshot(profile.profileDir), before);
  }
});

test("runs through a symlinked package path and reads the delegate body from the real package", (t) => {
  const profile = makeProfile(t);
  const link = path.join(profile.dir, "linked-package");
  fs.symlinkSync(root, link);
  const linked = makeProfile(t, path.join(link, "skills/setup-pstack/scripts/configure.mjs"));
  const plan = linked.apply(choices());
  assert.equal(plan.applied, true);
  assert.ok(fs.readFileSync(linked.file("pstack-bug"), "utf8").endsWith(expectedBody()));
});

test("a package whose delegate definition has no frontmatter fails before writing", (t) => {
  const profile = makeProfile(t);
  const pkg = path.join(profile.dir, "pkg");
  const copied = path.join(pkg, "skills/setup-pstack/scripts/configure.mjs");
  fs.mkdirSync(path.dirname(copied), { recursive: true });
  fs.mkdirSync(path.join(pkg, "agents"));
  fs.copyFileSync(script, copied);
  fs.writeFileSync(path.join(pkg, "agents/poteto-agent.md"), "# Poteto subagent\n\nNo frontmatter.\n");
  const broken = makeProfile(t, copied);
  const result = broken.run(["--apply"], choices());
  assert.equal(result.status, 1);
  assert.match(result.json.errors[0], /has no frontmatter/);
  assert.equal(fs.existsSync(broken.agents), false);
  fs.rmSync(path.join(pkg, "agents/poteto-agent.md"));
  const missing = broken.run(["--apply"], choices());
  assert.equal(missing.status, 1);
  assert.match(missing.json.errors[0], /cannot read the package's delegate definition/);
  assert.equal(fs.existsSync(broken.agents), false);
});

test("a model's origin comes from its id, never from the gateway that serves it", () => {
  const cases = {
    "claude-opus-5-5": "anthropic",
    "anthropic/claude-sonnet-5": "anthropic",
    "gpt-6-sol": "openai",
    "chatgpt-4o-latest": "openai",
    "codex-auto-review": "openai",
    "o3-mini": "openai",
    "openai/o4-mini": "openai",
    "gemini-4-neon": "google",
    "google/gemma-3-27b": "google",
    "x-ai/grok-4.6": "xai",
    "deepseek-flash": "deepseek",
    "qwen3:8b": "alibaba",
    "z-ai/glm-5.3": "zhipu",
    "moonshotai/kimi-k3": "moonshot",
    "mistralai/mistral-large": "mistral",
    "codestral-2501": "mistral",
    "meta-llama/llama-4-maverick": "meta",
    "MiniMax-M2": "minimax",
    "on-device": null,
    "omni-moderation": null,
    "claudette-7b": null,
    "claude-x/gpt-y": null,
  };
  for (const [id, origin] of Object.entries(cases)) assert.equal(modelOrigin(id), origin, id);
});
