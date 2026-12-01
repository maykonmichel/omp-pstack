import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rename, rm, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MARKER = "<!-- omp-pstack:managed v1 -->";

export const BUDGETS = {
  large: { ceiling: "xhigh", steps: 0 },
  medium: { ceiling: "high", steps: 1 },
  small: { ceiling: "medium", steps: 2 },
};

export const SINGLE_ROLES = [
  { role: "feature", name: "pstack-feature", label: "feature, refactoring", level: "xhigh" },
  { role: "bug", name: "pstack-bug", label: "bug-fix", level: "xhigh" },
  { role: "perf", name: "pstack-perf", label: "perf-issue", level: "xhigh" },
  { role: "hillclimb", name: "pstack-hillclimb", label: "hillclimb", level: "xhigh" },
  { role: "judgment", name: "pstack-judgment", label: "judgment and prose", level: "xhigh" },
  { role: "swarm", name: "pstack-swarm", label: "swarm workers", level: "high" },
];

export const PANEL_ROLES = [
  { role: "arena", prefix: "pstack-arena", label: "arena runners", level: "high" },
  { role: "judge", prefix: "pstack-judge", label: "arena cross-judge pool", level: "high" },
  { role: "review", prefix: "pstack-review", label: "interrogate reviewers", level: "high" },
];

const ALIASES = ["inherit-parent", "auto"];
const LADDER = ["low", "medium", "high", "xhigh"];
const RANK = { minimal: -1, low: 0, medium: 1, high: 2, xhigh: 3, max: 4 };
const LEVEL_SUFFIX = /:(?:off|minimal|low|medium|high|xhigh|max|auto|inherit)$/;
const UNSAFE_CHOICE = /[\u0000-\u001f\u007f]|-->/;
const PANEL_FILE = /^pstack-(arena|judge|review)-([1-9][0-9]*)\.md$/;
const TOP_LEVEL_KEYS = ["budget", "roles", "configured"];

const ORIGINS = [
  ["claude", "anthropic"],
  ["gpt", "openai"],
  ["chatgpt", "openai"],
  ["codex", "openai"],
  ["gemini", "google"],
  ["gemma", "google"],
  ["grok", "xai"],
  ["deepseek", "deepseek"],
  ["qwen", "alibaba"],
  ["glm", "zhipu"],
  ["kimi", "moonshot"],
  ["moonshot", "moonshot"],
  ["mistral", "mistral"],
  ["codestral", "mistral"],
  ["devstral", "mistral"],
  ["magistral", "mistral"],
  ["llama", "meta"],
  ["minimax", "minimax"],
];

const USAGE = `usage:
  node configure.mjs [--apply]               read the confirmed choices JSON on stdin and print the plan; writes only with --apply
  node configure.mjs --current               print the choices recorded in pstack's managed agent files
  node configure.mjs --judge <provider/id>   print the first eligible cross-judge seat for that parent model
`;

class SetupError extends Error {}

function originOfName(name) {
  if (/^o[134](?![a-z0-9])/.test(name)) return "openai";
  const match = ORIGINS.find(([prefix]) => name.startsWith(prefix) && !/^[a-z]/.test(name.slice(prefix.length)));
  return match ? match[1] : null;
}

export function modelOrigin(id) {
  const lower = id.toLowerCase();
  const found = new Set([originOfName(lower), originOfName(lower.slice(lower.lastIndexOf("/") + 1))]);
  found.delete(null);
  return found.size === 1 ? [...found][0] : null;
}

export function selectorId(selector) {
  const id = selector.slice(selector.indexOf("/") + 1);
  return id.replace(LEVEL_SUFFIX, "") || id;
}

export function catalogFrom(models) {
  const catalog = new Map();
  for (const model of models) {
    if (typeof model?.selector !== "string" || typeof model.id !== "string") continue;
    if (model.kind === undefined || model.kind === null || model.kind === "chat") catalog.set(model.selector, model);
  }
  return catalog;
}

export function resolveChoice(choice, catalog) {
  if (UNSAFE_CHOICE.test(choice)) {
    return {
      error: `${JSON.stringify(choice)} contains a control character or "-->", which the choice marker cannot record. Choose another model or inherit-parent`,
    };
  }
  if (ALIASES.includes(choice)) return { model: null, requested: null };
  if (catalog.has(choice)) return { model: catalog.get(choice), requested: null };
  const split = /^(.+):([^:/]+)$/.exec(choice);
  if (split && catalog.has(split[1])) {
    if (LADDER.includes(split[2])) return { model: catalog.get(split[1]), requested: split[2] };
    return { error: `${JSON.stringify(choice)} asks for level "${split[2]}". Use low, medium, high or xhigh` };
  }
  return {
    error: `${JSON.stringify(choice)} is not available on this installation. Choose another model from \`omp models\` or inherit-parent`,
  };
}

export function targetLevel(budget, roleLevel, requested) {
  const { ceiling, steps } = BUDGETS[budget];
  if (requested) return LADDER[Math.min(LADDER.indexOf(requested), LADDER.indexOf(ceiling))];
  return LADDER[Math.max(0, LADDER.indexOf(roleLevel) - steps)];
}

export function highestLevelAtOrBelow(supported, target) {
  const fits = supported.filter((level) => Object.hasOwn(RANK, level) && RANK[level] <= RANK[target]);
  return fits.length === 0 ? null : fits.reduce((best, level) => (RANK[level] > RANK[best] ? level : best));
}

export function resolveSeat(seat, budget, catalog) {
  const resolved = resolveChoice(seat.choice, catalog);
  if (resolved.error) return resolved;
  if (resolved.model === null) return { model: null, thinkingLevel: null, origin: null };
  const { selector, id, thinking } = resolved.model;
  const origin = modelOrigin(id);
  if (budget === null || !Array.isArray(thinking) || thinking.length === 0) {
    return { model: selector, thinkingLevel: null, origin };
  }
  const target = targetLevel(budget, seat.level, resolved.requested);
  const thinkingLevel = highestLevelAtOrBelow(thinking, target);
  if (thinkingLevel === null) {
    return {
      error: `${selector} supports ${thinking.join(", ")}, nothing at or below ${target}. Choose another model or inherit-parent`,
    };
  }
  return { model: selector, thinkingLevel, origin };
}

export function panelSummary(seats) {
  const real = seats.filter((seat) => seat.model !== null);
  const origins = [...new Set(real.map((seat) => seat.origin).filter((origin) => origin !== null))];
  let diversity = "unknown";
  if (real.length === 0) diversity = "same-model";
  else if (origins.length >= 2) diversity = "cross-vendor";
  else if (real.length === seats.length && real.every((seat) => seat.origin !== null)) diversity = "single-vendor";
  return { seats: seats.length, origins, diversity };
}

export function describeAgent({ label, seat, choice, model, thinkingLevel, origin }) {
  const role = seat === null ? `pstack \`${label}\` role.` : `pstack \`${label}\` role, seat ${seat}.`;
  const level = thinkingLevel === null ? "with no level control" : `at ${thinkingLevel}`;
  const runs = model === null ? `Runs on the parent's model (${choice}).` : `Runs ${model} ${level} (origin ${origin ?? "unknown"}).`;
  return `${role} ${runs} Spawn it only from a pstack workflow.`;
}

export function renderAgent(agent, body) {
  const lines = [
    "---",
    `name: ${agent.name}`,
    `description: ${JSON.stringify(describeAgent(agent))}`,
    "autoloadSkills: [poteto-mode]",
  ];
  if (agent.model !== null) lines.push(`model: ${JSON.stringify(agent.model)}`);
  if (agent.thinkingLevel !== null) lines.push(`thinking-level: ${agent.thinkingLevel}`);
  lines.push("---", MARKER, `<!-- omp-pstack:choice ${agent.choice} -->`);
  if (agent.budget !== null) lines.push(`<!-- omp-pstack:budget ${agent.budget} -->`);
  return `${lines.join("\n")}\n\n${body}`;
}

export function delegateBody(text) {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const frontmatter = /^---\n(?:[\s\S]*?\n)?---(?:\n|$)/.exec(normalized);
  if (!frontmatter) return null;
  const body = normalized.slice(frontmatter[0].length).replace(/^(?:[ \t]*\n)+/, "");
  if (body.trim() === "") return null;
  return body.endsWith("\n") ? body : `${body}\n`;
}

function frontmatterValue(frontmatter, key) {
  const line = frontmatter.split("\n").find((entry) => entry.startsWith(`${key}:`));
  if (line === undefined) return null;
  const raw = line.slice(key.length + 1).trim();
  if (raw.startsWith('"')) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  return raw === "" ? null : raw;
}

export function parseManaged(text) {
  const normalized = text.replace(/\r\n?/g, "\n");
  if (!normalized.split("\n").includes(MARKER)) return null;
  const frontmatter = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized)?.[1] ?? "";
  return {
    choice: /^<!-- omp-pstack:choice (.+) -->$/m.exec(normalized)?.[1] ?? null,
    budget: /^<!-- omp-pstack:budget (\S+) -->$/m.exec(normalized)?.[1] ?? null,
    model: frontmatterValue(frontmatter, "model"),
    thinkingLevel: frontmatterValue(frontmatter, "thinking-level"),
  };
}

export function readSelection(input) {
  const errors = [];
  const seats = [];
  const lengths = {};
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { errors: ['input: expected a JSON object with "budget" and "roles"'], budget: null, seats, lengths };
  }
  for (const key of Object.keys(input)) {
    if (!TOP_LEVEL_KEYS.includes(key)) errors.push(`input: unknown key ${JSON.stringify(key)}`);
  }
  const budget = typeof input.budget === "string" && Object.hasOwn(BUDGETS, input.budget) ? input.budget : null;
  if (!Object.hasOwn(input, "budget")) errors.push("budget: missing. Use large, medium or small");
  else if (input.budget === null) errors.push("budget: null. No budget is recorded, so ask the user to choose large, medium or small");
  else if (budget === null) errors.push(`budget: ${JSON.stringify(input.budget)} is not a budget. Use large, medium or small`);
  const roles = input.roles;
  if (roles === null || typeof roles !== "object" || Array.isArray(roles)) {
    errors.push("roles: expected an object naming every pstack role");
    return { errors, budget, seats, lengths };
  }
  const known = [...SINGLE_ROLES, ...PANEL_ROLES].map((entry) => entry.role);
  for (const key of Object.keys(roles)) {
    if (!known.includes(key)) errors.push(`roles: unknown role ${JSON.stringify(key)}`);
  }
  for (const { role, name, label, level } of SINGLE_ROLES) {
    const where = `roles.${role}`;
    if (!Object.hasOwn(roles, role)) errors.push(`${where}: missing`);
    else if (typeof roles[role] !== "string") errors.push(`${where}: expected a choice string`);
    else seats.push({ name, role, seat: null, label, level, choice: roles[role], where });
  }
  for (const { role, prefix, label, level } of PANEL_ROLES) {
    const where = `roles.${role}`;
    if (!Object.hasOwn(roles, role)) {
      errors.push(`${where}: missing`);
      continue;
    }
    if (!Array.isArray(roles[role])) {
      errors.push(`${where}: expected a list of choice strings`);
      continue;
    }
    lengths[role] = roles[role].length;
    roles[role].forEach((choice, index) => {
      const seat = index + 1;
      if (typeof choice !== "string") errors.push(`${where}[${index}]: expected a choice string`);
      else seats.push({ name: `${prefix}-${seat}`, role, seat, label, level, choice, where: `${where}[${index}]` });
    });
  }
  return { errors, budget, seats, lengths };
}

export function pickJudge(parent, seats) {
  const parentOrigin = modelOrigin(selectorId(parent));
  const skipped = [];
  if (parentOrigin === null) {
    return {
      judge: null,
      reason: `the origin of ${parent} is unknown, so no seat can be shown to come from another vendor`,
      parentOrigin,
      skipped,
    };
  }
  let managed = 0;
  for (const seat of seats) {
    if (seat.skip) {
      skipped.push({ name: seat.name, reason: seat.skip });
      continue;
    }
    managed += 1;
    if (seat.model === null) {
      skipped.push({ name: seat.name, reason: "inherited seat never judges" });
      continue;
    }
    const origin = modelOrigin(selectorId(seat.model));
    if (origin === null) skipped.push({ name: seat.name, reason: `origin of ${seat.model} unknown` });
    else if (origin === parentOrigin) skipped.push({ name: seat.name, reason: `same origin ${origin}` });
    else return { judge: seat.name, model: seat.model, origin, parentOrigin, skipped };
  }
  const reason =
    managed === 0
      ? "no managed pstack-judge seat is configured"
      : `no pstack-judge seat comes from a known origin other than ${parentOrigin}`;
  return { judge: null, reason, parentOrigin, skipped };
}

function runOmp(args) {
  try {
    return execFileSync("omp", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    const detail = error.code === "ENOENT" ? "omp is not on PATH" : error.stderr?.trim() || error.message;
    throw new SetupError(`\`omp ${args.join(" ")}\` failed: ${detail}`);
  }
}

function agentsDirectory() {
  const configPath = runOmp(["config", "path"]).trim();
  if (configPath === "") throw new SetupError("`omp config path` printed no path");
  return path.resolve(configPath, "agents");
}

function loadCatalog() {
  let parsed;
  try {
    parsed = JSON.parse(runOmp(["models", "--json"]));
  } catch (error) {
    if (error instanceof SetupError) throw error;
    throw new SetupError("`omp models --json` did not print JSON");
  }
  if (!Array.isArray(parsed?.models)) throw new SetupError("`omp models --json` printed no models list");
  return catalogFrom(parsed.models);
}

async function readDelegateBody() {
  const file = fileURLToPath(new URL("../../../agents/poteto-agent.md", import.meta.url));
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    throw new SetupError(`cannot read the package's delegate definition: ${error.message}`);
  }
  const body = delegateBody(text);
  if (body === null) throw new SetupError(`${file} has no frontmatter or no body to carry into the role agents`);
  return body;
}

async function inspect(file) {
  let stats;
  try {
    stats = await lstat(file);
  } catch (error) {
    if (error.code === "ENOENT") return { kind: "missing" };
    throw error;
  }
  if (stats.isSymbolicLink()) return { kind: "symlink" };
  if (!stats.isFile()) return { kind: "other" };
  const bytes = await readFile(file);
  return { kind: "file", bytes, managed: parseManaged(bytes.toString("utf8")) };
}

async function listAgents(dir) {
  try {
    return await readdir(dir);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function changesBetween(old, next) {
  const changes = {};
  for (const key of ["choice", "model", "thinkingLevel", "budget"]) {
    if (old[key] !== next[key]) changes[key] = { from: old[key], to: next[key] };
  }
  if (Object.keys(changes).length === 0) changes.other = "description or delegate body";
  return changes;
}

async function planSetup(selection, { agentsDir, catalog, body }) {
  const errors = [...selection.errors];
  const agents = [];
  const contents = new Map();
  for (const seat of selection.seats) {
    const file = path.join(agentsDir, `${seat.name}.md`);
    const resolved = resolveSeat(seat, selection.budget, catalog);
    if (resolved.error) errors.push(`${seat.where} (${seat.name}): ${resolved.error}`);
    const found = await inspect(file);
    if (found.kind === "symlink") errors.push(`${file} is a symbolic link. Setup never writes through a link`);
    else if (found.kind === "other") errors.push(`${file} is not a regular file`);
    else if (found.kind === "file" && found.managed === null) {
      errors.push(`${file} exists without the ${MARKER} line, so setup does not own it. Move it aside, then run setup again`);
    }
    if (errors.length > 0) continue;
    const agent = { ...seat, ...resolved, budget: seat.role === "feature" ? selection.budget : null };
    const content = renderAgent(agent, body);
    let action = "create";
    let changes;
    if (found.kind === "file") {
      if (found.bytes.equals(Buffer.from(content, "utf8"))) action = "unchanged";
      else {
        action = "update";
        changes = changesBetween(found.managed, agent);
      }
    }
    contents.set(seat.name, content);
    agents.push({
      name: seat.name,
      role: seat.role,
      seat: seat.seat,
      path: file,
      choice: seat.choice,
      model: agent.model,
      thinkingLevel: agent.thinkingLevel,
      origin: agent.origin,
      action,
      ...(changes ? { changes } : {}),
    });
  }

  const retire = [];
  const ignoredUnmarked = [];
  const panelOrder = PANEL_ROLES.map((panel) => panel.role);
  const candidates = (await listAgents(agentsDir))
    .map((file) => PANEL_FILE.exec(file))
    .filter((match) => match !== null && Object.hasOwn(selection.lengths, match[1]))
    .filter((match) => Number(match[2]) > selection.lengths[match[1]])
    .sort((a, b) => panelOrder.indexOf(a[1]) - panelOrder.indexOf(b[1]) || Number(a[2]) - Number(b[2]));
  for (const [file] of candidates) {
    const entry = { name: file.slice(0, -".md".length), path: path.join(agentsDir, file) };
    const found = await inspect(entry.path);
    if (found.kind === "symlink") errors.push(`${entry.path} is a symbolic link. Setup never deletes through a link`);
    else if (found.kind === "file" && found.managed !== null) retire.push(entry);
    else ignoredUnmarked.push(entry);
  }

  if (errors.length > 0) return { errors };
  const panels = Object.fromEntries(
    PANEL_ROLES.map(({ role }) => [role, panelSummary(agents.filter((agent) => agent.role === role))]),
  );
  return {
    plan: { agentsDir, budget: selection.budget, applied: false, agents, retire, ignoredUnmarked, panels },
    contents,
  };
}

async function writeAtomically(file, content) {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  let created = false;
  try {
    const handle = await open(temp, "wx", 0o644);
    created = true;
    try {
      await handle.writeFile(content, "utf8");
    } finally {
      await handle.close();
    }
    await rename(temp, file);
  } catch (error) {
    if (created) await rm(temp, { force: true });
    throw error;
  }
}

async function applyPlan(plan, contents) {
  const writes = plan.agents.filter((agent) => agent.action !== "unchanged");
  if (writes.length > 0) await mkdir(plan.agentsDir, { recursive: true });
  for (const agent of writes) await writeAtomically(agent.path, contents.get(agent.name));
  for (const entry of plan.retire) await unlink(entry.path);
}

async function currentChoices(agentsDir) {
  let configured = false;
  let budget = null;
  const roles = {};
  for (const { role, name } of SINGLE_ROLES) {
    const found = await inspect(path.join(agentsDir, `${name}.md`));
    const managed = found.kind === "file" ? found.managed : null;
    roles[role] = managed?.choice ?? "inherit-parent";
    if (managed?.choice) configured = true;
    if (role === "feature" && managed?.budget && Object.hasOwn(BUDGETS, managed.budget)) budget = managed.budget;
  }
  for (const { role, prefix } of PANEL_ROLES) {
    roles[role] = [];
    for (let seat = 1; ; seat += 1) {
      const found = await inspect(path.join(agentsDir, `${prefix}-${seat}.md`));
      const choice = found.kind === "file" ? found.managed?.choice : null;
      if (!choice) break;
      roles[role].push(choice);
      configured = true;
    }
  }
  if (configured) return { configured, budget, roles };
  const defaults = Object.fromEntries(SINGLE_ROLES.map(({ role }) => [role, "inherit-parent"]));
  return { configured: false, budget: "large", roles: { ...defaults, arena: [], judge: [], review: [] } };
}

async function judgeSeats(agentsDir) {
  const files = (await listAgents(agentsDir))
    .map((file) => PANEL_FILE.exec(file))
    .filter((match) => match !== null && match[1] === "judge")
    .sort((a, b) => Number(a[2]) - Number(b[2]));
  const seats = [];
  for (const [file] of files) {
    const name = file.slice(0, -".md".length);
    const found = await inspect(path.join(agentsDir, file));
    if (found.kind === "symlink") seats.push({ name, skip: "symbolic link, not read" });
    else if (found.kind !== "file") seats.push({ name, skip: "not a regular file" });
    else if (found.managed === null) seats.push({ name, skip: "not managed by setup-pstack" });
    else seats.push({ name, model: found.managed.model });
  }
  return seats;
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function parseArgs(args) {
  if (args.length === 0) return { mode: "plan" };
  if (args.length === 1 && args[0] === "--apply") return { mode: "apply" };
  if (args.length === 1 && args[0] === "--current") return { mode: "current" };
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) return { mode: "help" };
  if (args[0] === "--judge") {
    if (args.length === 2 && /^[^/]+\/./.test(args[1])) return { mode: "judge", parent: args[1] };
    return { usage: "--judge takes the parent's model as one provider/id argument" };
  }
  return { usage: `unknown arguments: ${args.join(" ")}` };
}

async function run(options) {
  if (options.mode === "current") return { output: await currentChoices(agentsDirectory()) };
  if (options.mode === "judge") return { output: pickJudge(options.parent, await judgeSeats(agentsDirectory())) };
  let input;
  try {
    input = JSON.parse(await readStdin());
  } catch (error) {
    return { errors: [`input: not valid JSON (${error.message})`] };
  }
  const selection = readSelection(input);
  const agentsDir = agentsDirectory();
  const catalog = loadCatalog();
  const body = await readDelegateBody();
  const { errors, plan, contents } = await planSetup(selection, { agentsDir, catalog, body });
  if (errors) return { errors };
  if (options.mode === "apply") {
    await applyPlan(plan, contents);
    plan.applied = true;
  }
  return { output: plan };
}

function fail(errors) {
  for (const error of errors) process.stderr.write(`configure: ${error}\n`);
  process.stdout.write(`${JSON.stringify({ errors }, null, 2)}\n`);
  return 1;
}

export async function main(args) {
  const options = parseArgs(args);
  if (options.usage) {
    process.stderr.write(`configure: ${options.usage}\n${USAGE}`);
    return 2;
  }
  if (options.mode === "help") {
    process.stdout.write(USAGE);
    return 0;
  }
  if ((options.mode === "plan" || options.mode === "apply") && process.stdin.isTTY) {
    process.stderr.write(`configure: pipe the confirmed choices JSON on stdin\n${USAGE}`);
    return 2;
  }
  try {
    const result = await run(options);
    if (result.errors) return fail(result.errors);
    process.stdout.write(`${JSON.stringify(result.output, null, 2)}\n`);
    return 0;
  } catch (error) {
    return fail([error.message]);
  }
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) process.exitCode = await main(process.argv.slice(2));
