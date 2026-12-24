import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { cliRow, leanClaude, modelFor, modelSessionEnv, modelTable, type ModelRow } from "../../base/lib/models.ts";
import { quotaGraceMs, quotaLine, quotaWatch, type StallKind, type Switching } from "../../base/lib/quota.ts";
import { optionalStringSetting } from "../../base/lib/settings.ts";
import { secretKinds } from "../../base/hooks/secret-guard.ts";
import { independenceOf } from "./proof-review.ts";

export const families = ["claude", "gpt"] as const;
export type Family = (typeof families)[number];

export function family(value: string): Family {
  if (!(families as readonly string[]).includes(value)) throw new Error(`Unknown author family ${value}. Use claude or gpt`);
  return value as Family;
}

export function sessionFamily(env: Record<string, string | undefined>): Family | undefined {
  const [claude, gpt] = [Boolean(env.CLAUDE_CODE_SESSION_ID), Boolean(env.CODEX_THREAD_ID)];
  return claude === gpt ? undefined : claude ? "claude" : "gpt";
}

export const familyOf = (row: ModelRow): Family | undefined => row.provider === "claude" ? "claude" : row.provider === "codex" ? "gpt" : undefined;

export const otherFamily = (row: ModelRow, author: Family) => familyOf(row) !== undefined && familyOf(row) !== author;

export const roleRow = (role: string, env: Record<string, string | undefined>) => modelTable(env).find((candidate) => candidate.role === role);

export function reviewerRow(author: Family, env: Record<string, string | undefined>) {
  const codexReviewer = author === "gpt" ? roleRow("review-codex", env) : undefined;
  return codexReviewer ?? modelFor("review", env);
}

export function verifyRow(author: Family, env: Record<string, string | undefined>) {
  const fallback = reviewerRow(author, env);
  const row = roleRow("verify", env);
  return row && familyOf(row) !== undefined && (otherFamily(row, author) || !otherFamily(fallback, author)) ? row : fallback;
}

export function sameFamilyRow(author: Family, env: Record<string, string | undefined>) {
  const fresh = modelTable(env).find((row) => row.role === "fresh-eyes" && familyOf(row) === author);
  if (fresh) return fresh;
  const reviewers = modelTable(env).filter((row) => ["review", "review-codex"].includes(row.role));
  return reviewers.find((row) => familyOf(row) === author) ?? reviewerRow(author, env);
}

export function securityRow(env: Record<string, string | undefined>): ModelRow | undefined {
  const row = roleRow("security", env);
  const model = env.HEDGE_PROOF_SECURITY_MODEL;
  if (!model) return row;
  return { ...(row ?? { role: "security", work: "Deep security review", effort: "xhigh" }), provider: model.startsWith("claude") ? "claude" : "codex", model };
}

export type Usage = { input?: number; cacheRead?: number; cacheWrite?: number; output?: number; total?: number; costUsd?: number };
export type ModelAnswer = { ok: true; text: string; model: string; usage?: Usage } | { ok: false; cause: string; model: string; held?: true; stop?: StallKind };
export type ModelRequest = { readOnly?: true; prompt: string; cwd: string; readable?: string[]; images?: string[]; schema?: object; started?: (pid: number) => Promise<void> };
export type Role = "reviewer" | "judge";

const prefixes: Record<Role, string> = { reviewer: "HEDGE_PROOF_REVIEWER", judge: "HEDGE_PROOF_JUDGE" };
const prefixOf = (role: Role) => prefixes[role];

export function modelLabel(role: Role, row: ModelRow, env: Record<string, string | undefined>, pinned = false) {
  const replacement = env[prefixOf(role)];
  const override = env[`${prefixOf(role)}_MODEL`];
  return replacement ? (override || `command: ${replacement}`) : ((!pinned && override) || row.model);
}

export const quotaFallbackSetting = "pull-requests.quotaFallback";
export const quotaFallbackMark = "after Codex quota on";

const quotaFallbackOn = (env: Record<string, string | undefined>) => env.HEDGE_SETTINGS !== undefined && optionalStringSetting(quotaFallbackSetting, env) === "on";

// A Codex call that stops on spent quota, or stalls while reconnecting, runs once more on Claude when the setting is on and no reviewer or judge override names the model.
export async function askModelOrClaude(role: Role, row: ModelRow, request: ModelRequest, env: Record<string, string | undefined>, limit: number, pinned = false, author?: Family): Promise<ModelAnswer> {
  const prefix = prefixOf(role);
  const switches = row.provider === "codex" && !env[prefix] && (pinned || !env[`${prefix}_MODEL`]) && quotaFallbackOn(env);
  const answered = await askOnce(role, row, request, env, limit, pinned, switches);
  if (!switches || answered.ok || answered.held || !answered.stop) return answered;
  const { stop, ...first } = answered;
  const claude = modelTable(env).find((candidate) => familyOf(candidate) === "claude" && ["fresh-eyes", "review", "review-codex"].includes(candidate.role));
  if (!claude) return { ...first, cause: `${first.cause}; the model table has no Claude review row to switch to` };
  // The prompt was written for a Codex reader; a Claude author makes the stand-in same-family.
  const prompt = author === "claude" ? request.prompt.replaceAll(independenceOf(true), independenceOf(false)) : request.prompt;
  const answer = await askModel(role, claude, { ...request, prompt }, env, limit, true);
  const reason = stop === "quota" ? "quota" : "stalled while reconnecting";
  const model = `${answer.model} (after Codex ${reason} on ${first.model})`;
  const failed = stop === "quota" ? "Claude failed after the Codex quota stop" : "Claude failed after Codex stalled while reconnecting";
  return answer.ok ? { ...answer, model } : { ok: false, model, cause: `${failed}: ${answer.cause}`, ...answer.held ? { held: true } : {} };
}

export const isSwitchedModel = (model: string | undefined) => /\(after Codex (?:quota|stalled while reconnecting) on /.test(model ?? "");
export const isClaudeAfterSwitch = (cause: string | undefined) => Boolean(cause?.startsWith("Claude failed after "));

// Only the final error line counts, read from its start, so a warning or a log line before another failure never switches.
const finalQuota = /^\s*(?:error:?\s*)?(?:you'?ve hit your usage limit|you have hit your usage limit|usage_limit_reached|unexpected status 429)/i;
const isFinalQuota = (line: string) => quotaLine(line, false, true) !== undefined || finalQuota.test(line);

export const askModel = (role: Role, row: ModelRow, request: ModelRequest, env: Record<string, string | undefined>, limit: number, pinned = false) => askOnce(role, row, request, env, limit, pinned, false);

async function askOnce(role: Role, row: ModelRow, request: ModelRequest, env: Record<string, string | undefined>, limit: number, pinned: boolean, quotaEnds: boolean): Promise<ModelAnswer> {
  const prefix = prefixOf(role);
  const replacement = env[prefix];
  const model = modelLabel(role, row, env, pinned);
  const refused = replacement ? undefined : cliRow(row, "hedge proof runs its models");
  if (refused) return { ok: false, cause: refused, model };
  const timeout = Number(env[`${prefix}_TIMEOUT_MS`]) || limit;
  const matched = secretKinds(request.prompt);
  if (matched.length) return { ok: false, cause: `the secret guard matches this prompt: ${matched.join(", ")}`, model, held: true };
  const scratch = await mkdtemp(join(tmpdir(), "hedge-proof-model-"));
  try {
    const output = join(scratch, "answer.txt");
    const command = replacement ? ["sh", "-c", replacement] : await modelCommand({ ...row, model }, request, scratch, output);
    const lean = replacement ? undefined : row.provider;
    const grace = graceOf(env.HEDGE_PROOF_QUOTA_GRACE_MS);
    const switching = quotaEnds ? switchLimits(env) : undefined;
    const limits = { timeout, grace, events: lean !== undefined, switching };
    const headless = { ...env, HEDGE_HEADLESS: "1" };
    const { argv, env: spawnEnv } = lean === "claude" ? leanClaude(command, env.HOME ?? homedir(), headless, request.cwd) : { argv: command, env: headless };
    let answer = await spawnWithLimit(argv, request, spawnEnv, limits);
    if (answer.transient && !answer.stop) {
      await Bun.sleep(retryDelayOf(env.HEDGE_PROOF_RETRY_DELAY_MS));
      answer = await spawnWithLimit(argv, request, spawnEnv, limits);
      if (answer.transient) return { ok: false, cause: `${answer.cause} (after a retry)`, model, ...answer.stop ? { stop: answer.stop } : {} };
    }
    if (answer.cause !== undefined) return { ok: false, cause: answer.cause, model, ...answer.stop ? { stop: answer.stop } : {} };
    const reply = lean === "claude" ? claudeReply(answer.stdout)
      : lean === "codex" ? { text: await readFile(output, "utf8").catch(() => ""), usage: codexUsage(answer.stdout) }
      : { text: answer.stdout };
    if (reply.error) return { ok: false, cause: reply.error, model };
    return reply.text.trim() ? { ok: true, text: reply.text.trim(), model, ...reply.usage ? { usage: reply.usage } : {} } : { ok: false, cause: "empty answer", model };
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

const retryDelayMs = 30_000;

function retryDelayOf(value: string | undefined) {
  const delay = value?.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(delay) && delay >= 0 ? delay : retryDelayMs;
}

const switchQuotaMs = 15_000;
const reconnectStallMs = 120_000;

// A call that can switch waits at most 15 s after a quota line, and 2 min after a bare reconnect line.
export function switchLimits(env: Record<string, string | undefined>): Switching {
  const stall = env.HEDGE_PROOF_RECONNECT_STALL_MS?.trim() ? Number(env.HEDGE_PROOF_RECONNECT_STALL_MS) : Number.NaN;
  return { quotaMs: Math.min(graceOf(env.HEDGE_PROOF_QUOTA_GRACE_MS), switchQuotaMs), reconnectMs: Number.isFinite(stall) && stall >= 0 ? stall : reconnectStallMs };
}

function graceOf(value: string | undefined) {
  const grace = value?.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(grace) && grace >= 0 ? grace : quotaGraceMs;
}

async function modelCommand(row: ModelRow, request: ModelRequest, scratch: string, output: string) {
  if (row.provider === "claude") {
    return ["claude", "-p", "--model", row.model, "--effort", row.effort, "--setting-sources", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
      "--disable-slash-commands", "--no-session-persistence", "--output-format", "json", "--tools", "Read,Grep,Glob",
      "--permission-mode", "dontAsk", ...(request.readable ?? []).flatMap((directory) => ["--add-dir", directory])];
  }
  const schema = request.schema ? join(scratch, "schema.json") : undefined;
  if (schema) await writeFile(schema, JSON.stringify(request.schema));
  return ["codex", "exec", "--json", "-m", row.model, "-c", `model_reasoning_effort="${row.effort}"`, "-s", request.readOnly ? "read-only" : "danger-full-access", "--ephemeral", "-C", request.cwd, "-o", output,
    ...(schema ? ["--output-schema", schema] : []), ...(request.images ?? []).flatMap((image) => ["-i", image]), "-"];
}

type Event = { type?: unknown; result?: unknown; is_error?: unknown; message?: unknown; error?: { message?: unknown }; item?: { type?: unknown; message?: unknown }; usage?: Record<string, unknown>; total_cost_usd?: unknown; info?: { total_token_usage?: Record<string, unknown> }; payload?: Event; msg?: Event };

function eventOf(line: string): Event | undefined {
  if (!line.trimStart().startsWith("{")) return undefined;
  try { return JSON.parse(line) as Event; } catch { return undefined; }
}

function eventMessage(line: string) {
  const event = eventOf(line);
  const text = event && [event.is_error === true ? event.result : undefined, event.message, event.error?.message, event.item?.type === "error" ? event.item.message : undefined].find((value) => typeof value === "string");
  return typeof text === "string" ? text : undefined;
}

const eventText = (line: string) => eventMessage(line) ?? line;

function usageOf(counts: Record<keyof Usage, unknown>): Usage | undefined {
  const usage = Object.fromEntries(Object.entries(counts).filter(([, value]) => typeof value === "number" && Number.isFinite(value)));
  return Object.keys(usage).length ? usage : undefined;
}

function claudeReply(stdout: string): { text: string; usage?: Usage; error?: string } {
  const reply = eventOf(stdout.trim());
  // A Claude result envelope without a result string is a failed call, never a review; other output is a custom reviewer's text.
  if (typeof reply?.result !== "string") return reply?.type === "result" || "is_error" in (reply ?? {}) ? { text: "", error: "the reviewer returned no result" } : { text: stdout };
  if (reply.is_error === true) return { text: "", error: reply.result || "the reviewer reported an error" };
  const counts = reply.usage ?? {};
  return { text: reply.result, usage: usageOf({ input: counts.input_tokens, cacheRead: counts.cache_read_input_tokens, cacheWrite: counts.cache_creation_input_tokens, output: counts.output_tokens, total: undefined, costUsd: reply.total_cost_usd }) };
}

function codexUsage(stdout: string) {
  let found: Usage | undefined;
  for (const line of stdout.split("\n")) {
    const event = eventOf(line);
    const counts = event?.usage ?? (event?.payload ?? event?.msg ?? event)?.info?.total_token_usage;
    if (!counts) continue;
    found = usageOf({ input: counts.input_tokens, cacheRead: counts.cached_input_tokens, cacheWrite: counts.cache_write_input_tokens, output: counts.output_tokens, total: counts.total_tokens, costUsd: undefined }) ?? found;
  }
  return found;
}

// stop is set only for a call that can switch: why it stopped, so the caller switches instead of retrying.
type Spawned = { stdout: string; cause?: undefined; transient?: undefined; stop?: undefined } | { stdout?: undefined; cause: string; transient?: boolean; stop?: StallKind };
type Limits = { timeout: number; grace: number; events: boolean; switching?: Switching };

export const quotaExhausted = "quota exhausted";
export const isQuotaExhausted = (cause: string | undefined) => Boolean(cause?.startsWith(quotaExhausted));
export const quotaExitCode = 4;

async function spawnWithLimit(command: string[], request: ModelRequest, env: Record<string, string | undefined>, { timeout, grace, events, switching }: Limits): Promise<Spawned> {
  let child: Bun.Subprocess<Blob, "pipe", "pipe"> | undefined;
  let stop: ReturnType<typeof setTimeout> | undefined;
  let stalled: { line: string; kind: StallKind } | undefined;
  let quotaAtLimit: string | undefined;
  const watch = quotaWatch(grace, (line, kind) => { stalled = { line, kind }; if (child) stopGroup(child.pid); }, switching);
  const quota = switching ? { stop: "quota" as const } : {};
  try {
    const running = child = Bun.spawn(command, { cwd: request.cwd, env: modelSessionEnv(env), stdin: new Blob([request.prompt]), stdout: "pipe", stderr: "pipe", detached: true });
    stop = setTimeout(() => { if (switching && watch.quotaPending()) quotaAtLimit = watch.waiting(); stopGroup(running.pid); }, timeout);
    const [stdout, stderr, code] = await Promise.all([watched(child.stdout, events ? eventLines(watch.stream()) : watch.stream()), watched(child.stderr, watch.stream()), child.exited, request.started?.(child.pid)]);
    if (stalled?.kind === "reconnect") return { cause: `stalled while reconnecting: no output for ${Math.round(switching!.reconnectMs / 1000)} s after "${stalled.line}"`, stop: "reconnect" };
    if (stalled) return { cause: `${quotaExhausted}: no progress after "${stalled.line}"`, ...quota };
    if (quotaAtLimit) return { cause: `${quotaExhausted}: no progress after "${quotaAtLimit}" until the ${Math.round(timeout / 1000)} s limit`, ...quota };
    if (child.signalCode) return { cause: `stopped by ${child.signalCode} at the ${Math.round(timeout / 1000)} s limit` };
    if (code !== 0 && watch.waiting()) return { cause: `${quotaExhausted}: exit ${code} after "${watch.waiting()}"`, ...quota };
    if (code !== 0) {
      const messages = stdout.split("\n").map((line) => eventMessage(line) ?? "").join("\n");
      const last = lastLines(stderr) || lastLines(messages);
      const final = switching ? finalLine(stderr) ?? finalLine(messages) : undefined;
      return { cause: `exit ${code}${last ? `: ${last}` : ""}`, transient: true, ...final !== undefined && isFinalQuota(final) ? quota : {} };
    }
    return { stdout };
  } catch (error) {
    if (child) { stopGroup(child.pid); await child.exited; }
    return { cause: (error as Error).message };
  } finally { clearTimeout(stop); watch.stop(); }
}

const finalLine = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean).at(-1);
const lastLines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean).slice(-3).map((line) => line.slice(0, 200)).join(" | ");

type Lines = { observe: (chunk: string) => void; end: () => void };

function eventLines(lines: Lines): Lines {
  let partial = "";
  return {
    observe(chunk) {
      const parts = (partial + chunk).split("\n");
      partial = parts.pop() ?? "";
      for (const line of parts) lines.observe(`${eventText(line)}\n`);
    },
    end() { if (partial) lines.observe(eventText(partial)); partial = ""; lines.end(); },
  };
}

async function watched(stream: ReadableStream<Uint8Array>, lines: Lines) {
  const decoder = new TextDecoder();
  let text = "";
  for await (const chunk of stream) {
    const part = decoder.decode(chunk, { stream: true });
    lines.observe(part);
    text += part;
  }
  const rest = decoder.decode();
  lines.observe(rest);
  lines.end();
  return text + rest;
}

function stopGroup(group: number) {
  try { process.kill(-group, "SIGKILL"); } catch {}
}

export async function readRubric(home: string) {
  const standards = (await readFile(join(home, ".agents/guides/coding-standards.md"), "utf8").catch(() => "")).trim();
  if (!standards) throw new Error("~/.agents/guides/coding-standards.md is missing or empty; it holds the coding standards to review against");
  return standards;
}

const readTrimmed = async (path: string) => (await readFile(path, "utf8").catch(() => "")).trim();

const riskRubricFiles = [".agents/skills/merge-risk/SKILL.md", ".agents/skills/pr-description/references/merge-risk-rules.md"];

export async function readRiskRubric(home: string): Promise<{ rubric: string } | { missing: string }> {
  const texts = await Promise.all(riskRubricFiles.map((file) => readTrimmed(join(home, file))));
  const missing = riskRubricFiles.find((_, index) => !texts[index]);
  return missing ? { missing: `~/${missing}` } : { rubric: texts.join("\n\n") };
}

export const skillReferences = (home: string) => ["tdd", "codebase-design"].map((skill) => join(home, ".agents/skills", skill, "SKILL.md"));
