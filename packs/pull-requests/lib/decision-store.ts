import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnRunner } from "../../../src/adapters/run.ts";
import { waitLock } from "../../../src/lock.ts";
import { optionalStringSetting } from "../../base/lib/settings.ts";
import { eventLines, localLedger, parseEvents, prRef, thisMachine, type Env, type Ledger, type LedgerEvent } from "./decision-ledger.ts";

export const ledgerBranch = "hedge-decisions";
export const sharedFile = "decisions.jsonl";
const branchRef = `refs/heads/${ledgerBranch}`;
const freshFor = 30_000;
const staleAfter = 24 * 60 * 60_000;
const readDeadline = 5_000;
const writeDeadline = 15_000;
const queueWait = 5_000;

export class LedgerUnavailable extends Error {}

export type Run = { code: number; stdout: string; stderr: string };
export type Unfetched = { missing: boolean; why: string };
export type Shared = { shared: true } | { shared: false; why: string };
export type StoreContext = { home: string; env: Env; remote: string; machine: string; now?: () => Date; sleep?: (ms: number) => Promise<void>; notice?: (text: string) => void };

export const storeDir = (home: string) => join(home, ".local/state/hedge/decisions");

const repoVariables = new Set(["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_PREFIX"]);

const outsideRepo = (env: Env) => Object.fromEntries(Object.entries(env).filter(([name]) => !repoVariables.has(name)));

export async function run(command: string[], options: { env: Env; timeoutMs: number; input?: string; signal?: AbortSignal }): Promise<Run> {
  const deadline = AbortSignal.any([AbortSignal.timeout(options.timeoutMs), ...(options.signal ? [options.signal] : [])]);
  const { code, stdout, stderr = "" } = await spawnRunner(command, { env: { ...outsideRepo(options.env), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" }, input: options.input, signal: deadline });
  return deadline.aborted ? { code: 124, stdout, stderr: `${command[0]} ${command[1] === "-C" ? command[3] : command[1]} did not finish within ${Math.round(options.timeoutMs / 1000)} s` } : { code, stdout, stderr };
}

const textLines = (text: string) => text.split("\n").filter((entry) => entry.trim() !== "");
const withoutCredentials = (text: string) => text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/]*@/gi, "$1");
const gitError = (text: string) => withoutCredentials(text).split("\n").map((entry) => entry.trim()).find((entry) => entry !== "" && !entry.startsWith("To ")) ?? "";
const joined = (base: string, added: string[]) => `${base}${base === "" || base.endsWith("\n") ? "" : "\n"}${added.map((entry) => `${entry}\n`).join("")}`;
const isEvent = (entry: string) => parseEvents(entry).length === 1;

export function ago(ms: number) {
  const [count, unit] = ms < 120_000 ? [Math.round(ms / 1000), "second"] : ms < 2 * 3600_000 ? [Math.round(ms / 60_000), "minute"] : [Math.floor(ms / 3600_000), "hour"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

const localRef = (id?: string) => id ? `refs/hedge/${id}` : branchRef;

export async function fetchedCopy(home: string) {
  const path = join(storeDir(home), "fetched");
  const text = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return ""; throw error; });
  const [stamp, id, extra] = text.split("\n");
  if (extra !== undefined || (id !== undefined && !/^[0-9a-f]{32}$/.test(id))) throw new LedgerUnavailable("The local decision ledger ref cannot be read.");
  const time = Date.parse(stamp);
  return { id, ref: localRef(id), time: Number.isNaN(time) ? undefined : time };
}

export function ledgerRepo(context: StoreContext) {
  const now = context.now ?? (() => new Date());
  const repo = join(storeDir(context.home), "repo");
  const git = async (args: string[], timeoutMs = writeDeadline, input?: string) => {
    await mkdir(repo, { recursive: true, mode: 0o700 });
    if (args[0] !== "init" && !(await readFile(join(repo, "HEAD")).then(() => true, () => false))) await run(["git", "-C", repo, "init", "-q", "--bare"], { env: context.env, timeoutMs });
    return run(["git", "-C", repo, ...args], { env: context.env, timeoutMs, input });
  };
  const fetchedPath = join(storeDir(context.home), "fetched");

  async function fetch(timeoutMs: number): Promise<Unfetched | undefined> {
    const until = performance.now() + timeoutMs;
    const copy = await fetchedCopy(context.home);
    const into = (ref: string, ms: number) => git(["fetch", "--quiet", "--no-tags", context.remote, `+${branchRef}:${ref}`], ms);
    let id = copy.id;
    let fetched = await into(copy.ref, timeoutMs);
    const remaining = Math.floor(until - performance.now());
    if (fetched.code !== 0 && remaining > 0 && fetched.stderr.includes(`cannot lock ref '${copy.ref}'`)) {
      id = crypto.randomUUID().replaceAll("-", "");
      fetched = await into(localRef(id), remaining);
    }
    if (fetched.code === 0) {
      const temporary = `${fetchedPath}.${crypto.randomUUID()}`;
      const stamp = now().toISOString();
      await writeFile(temporary, id ? `${stamp}\n${id}` : stamp);
      await rename(temporary, fetchedPath);
      return;
    }
    if (/couldn't find remote ref/i.test(fetched.stderr)) return { missing: true, why: `${withoutCredentials(context.remote)} has no ${ledgerBranch} branch yet: run hedge decision migrate on the hub` };
    return { missing: false, why: `could not fetch ${withoutCredentials(context.remote)}: ${gitError(fetched.stderr)}` };
  }

  async function snapshot(): Promise<{ parent: string; text: string }> {
    const { ref } = await fetchedCopy(context.home);
    const parsed = await git(["rev-parse", "--verify", "--quiet", ref], readDeadline);
    if (parsed.code !== 0) throw new LedgerUnavailable(`The shared decision ledger cannot be read: git rev-parse failed: ${gitError(parsed.stderr)}`);
    const parent = parsed.stdout.trim();
    const blob = await git(["cat-file", "blob", `${parent}:${sharedFile}`], readDeadline);
    if (blob.code !== 0) throw new LedgerUnavailable(`The shared decision ledger cannot be read: git cat-file failed: ${gitError(blob.stderr)}`);
    return { parent, text: blob.stdout };
  }

  async function must(args: string[], timeoutMs: number, input?: string) {
    const result = await git(args, timeoutMs, input);
    if (result.code !== 0) throw new Error(`git ${args[0]} failed: ${gitError(result.stderr || result.stdout)}`);
    return result.stdout.trim();
  }

  async function commit(blob: string, parent: string | undefined, message: string, timeoutMs: number) {
    const tree = await must(["mktree"], timeoutMs, `100644 blob ${blob}\t${sharedFile}\n`);
    const signs = (await git(["config", "--type=bool", "--get", "commit.gpgsign"], timeoutMs)).stdout.trim() === "true";
    return must(["commit-tree", tree, ...(parent ? ["-p", parent] : []), ...(signs ? ["-S"] : []), "-m", message], timeoutMs);
  }

  async function push(made: string, parent: string | undefined, timeoutMs: number) {
    const pushed = await git(["push", "--quiet", context.remote, `${made}:${branchRef}`], timeoutMs);
    if (pushed.code !== 0) return gitError(pushed.stderr) || `git push exited ${pushed.code}`;
    await git(["update-ref", (await fetchedCopy(context.home)).ref, made, ...(parent ? [parent] : [])], timeoutMs);
    return undefined;
  }

  async function synced(deadlineMs: number, work: (until: number) => Promise<Shared>): Promise<Shared> {
    const until = now().getTime() + deadlineMs;
    const dir = storeDir(context.home);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const held = await waitLock(join(dir, "sync.lock"), context.sleep ?? Bun.sleep, deadlineMs);
    if (!held) return { shared: false, why: "another sync of this machine did not end in time" };
    try { return await work(until); }
    finally { held.release(); }
  }

  return { git, fetch, snapshot, must, commit, push, synced };
}

export function gitLedger(context: StoreContext) {
  const now = context.now ?? (() => new Date());
  const sleep = context.sleep ?? Bun.sleep;
  const dir = storeDir(context.home);
  const pendingPath = join(dir, "pending.jsonl");
  const repo = ledgerRepo(context);

  async function queued<T>(work: () => Promise<T>) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const held = await waitLock(join(dir, "queue.lock"), sleep, queueWait);
    if (!held) throw new LedgerUnavailable(`Another Hedge command holds the decision queue in ${dir}. Run this again once it ends.`);
    try { return await work(); }
    finally { held.release(); }
  }

  const pendingText = () => readFile(pendingPath, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return ""; throw error; });

  async function confirm(snapshot: string[]) {
    const done = new Set(snapshot);
    await queued(async () => {
      const kept = textLines(await pendingText()).filter((entry) => !done.has(entry));
      const temporary = `${pendingPath}.${process.pid}`;
      await writeFile(temporary, kept.map((entry) => `${entry}\n`).join(""), { mode: 0o600 });
      await rename(temporary, pendingPath);
    });
  }

  async function share(snapshot: string[], until: number): Promise<Shared> {
    const left = () => Math.max(1, until - now().getTime());
    let why = "the deadline passed";
    for (let attempt = 0; attempt < 5 && now().getTime() < until; attempt++) {
      const failed = await repo.fetch(left());
      if (failed) return { shared: false, why: failed.why };
      try {
        const { parent, text: base } = await repo.snapshot();
        const present = new Set(textLines(base));
        const missing = [...new Set(snapshot.filter((entry) => isEvent(entry) && !present.has(entry)))];
        if (!missing.length) return await confirm(snapshot), { shared: true };
        const blob = await repo.must(["hash-object", "-w", "--stdin"], left(), joined(base, missing));
        const made = await repo.commit(blob, parent, `Share ${missing.length} decision ledger ${missing.length === 1 ? "line" : "lines"} from ${context.machine}`, left());
        const rejected = await repo.push(made, parent, left());
        if (!rejected) {
          const held = new Set(textLines((await repo.snapshot()).text));
          if (missing.every((entry) => held.has(entry))) return await confirm(snapshot), { shared: true };
          return { shared: false, why: "the push went through, but this machine's copy of the branch did not update, so its lines stay queued until the next sync" };
        }
        why = `GitHub refused the push: ${rejected}`;
      } catch (error) {
        return { shared: false, why: (error as Error).message };
      }
    }
    return { shared: false, why };
  }

  const sync = (deadlineMs = writeDeadline) => repo.synced(deadlineMs, async (until) => share(await queued(async () => textLines(await pendingText())), until));

  const publish = (pass: LedgerEvent, judged: string[], deadlineMs = writeDeadline) => repo.synced(deadlineMs, async (until) => {
    const left = () => Math.max(1, until - now().getTime());
    let why = "GitHub did not take the pass before the deadline";
    for (let attempt = 0; attempt < 5 && now().getTime() < until; attempt++) {
      const failed = await repo.fetch(left());
      if (failed) return { shared: false, why: failed.why };
      try {
        const { parent, text: base } = await repo.snapshot();
        const present = textLines(base);
        const added = present.slice(judged.length);
        const passLine = JSON.stringify(pass);
        if (judged.some((entry, index) => present[index] !== entry) || added.some((entry) => entry !== passLine && !otherGate(entry, pass) && !otherDecision(entry, pass, present))) return { shared: false, why: changedUnderGate };
        if (added.includes(passLine)) return { shared: true };
        const blob = await repo.must(["hash-object", "-w", "--stdin"], left(), joined(base, [JSON.stringify(pass)]));
        const made = await repo.commit(blob, parent, `Share a gate pass from ${context.machine}`, left());
        const rejected = await repo.push(made, parent, left());
        if (!rejected) return { shared: true };
        why = `GitHub refused the push: ${rejected}`;
      } catch (error) {
        return { shared: false, why: (error as Error).message };
      }
    }
    return { shared: false, why };
  });

  async function fresh() {
    const { time: fetched } = await fetchedCopy(context.home);
    const at = now().getTime();
    const recent = (time: number | undefined, current: number) => time !== undefined && current >= time && current - time <= freshFor;
    if (recent(fetched, at)) return;
    const refreshed = async () => {
      const { time } = await fetchedCopy(context.home);
      return time !== fetched && recent(time, now().getTime());
    };
    const result = await repo.synced(readDeadline, async (until) => {
      if (await refreshed()) return { shared: true };
      const failure = await repo.fetch(Math.max(1, until - now().getTime()));
      return failure ? { shared: false, why: failure.why } : { shared: true };
    });
    if (result.shared || await refreshed()) return;
    const after = now().getTime();
    if (fetched !== undefined && (at < fetched || after < fetched)) throw new LedgerUnavailable(`The shared decision ledger was last fetched at a time after this machine's clock, so Hedge cannot tell how old its copy is and does not trust it: ${result.why}.`);
    if (fetched === undefined) throw new LedgerUnavailable(`The shared decision ledger cannot be read: ${result.why}. Decisions recorded here stay on this machine until it can.`);
    const age = Math.max(at, after) - fetched;
    if (age > staleAfter) throw new LedgerUnavailable(`The shared decision ledger was last fetched ${ago(age)} ago, more than a day, so Hedge does not trust it: ${result.why}.`);
    context.notice?.(`Could not fetch the shared decision ledger, so this reads the copy fetched ${ago(age)} ago: ${result.why}.`);
  }

  async function view() {
    return queued(async () => ({ shared: textLines((await repo.snapshot()).text), pending: textLines(await pendingText()) }));
  }

  async function read(): Promise<LedgerEvent[]> {
    await fresh();
    const { shared, pending } = await view();
    return parseEvents([...new Set([...shared, ...pending])].join("\n"));
  }

  async function append(...events: LedgerEvent[]): Promise<Shared> {
    await queued(async () => {
      const before = await pendingText();
      await appendFile(pendingPath, (before === "" || before.endsWith("\n") ? "" : "\n") + eventLines(events), { mode: 0o600 });
    });
    const outcome = await sync();
    if (!outcome.shared) context.notice?.(`${unsharedNote} (${outcome.why})`);
    return outcome;
  }

  return { read, append, sync, view, publish };
}

export const changedUnderGate = "the decision ledger changed while the gate ran, so the pass is not shared; run the gate again";

function otherGate(entry: string, pass: LedgerEvent) {
  const [event] = parseEvents(entry);
  return event?.type === "gate" && pass.type === "gate" && (event.repository.toLowerCase() !== pass.repository.toLowerCase() || event.pr !== pass.pr);
}

// The gate reads only decisions that cover its own PR, so these lines cannot change what it read.
function otherDecision(entry: string, pass: LedgerEvent, ledger: string[]) {
  const [event] = parseEvents(entry);
  if (!event || pass.type !== "gate") return false;
  const other = (text: string) => { const ref = prRef(text); return ref.repository.toLowerCase() !== pass.repository.toLowerCase() || ref.pr !== pass.pr; };
  if (event.type === "decide") return event.decision.scope.prs.every(other);
  if (event.type !== "void" && event.type !== "reverse") return false;
  const targets = parseEvents(ledger.join("\n")).flatMap((held) => held.type === "decide" && held.decision.id === event.id ? [held.decision] : []);
  return targets.length > 0 && targets.every((decision) => decision.scope.prs.every(other));
}

export const unsharedNote = "Saved on this machine but not shared yet: other machines cannot see it, and a merge from another machine ignores it until it is shared. Hedge shares it at the next sync, within five minutes";

const readJson = (path: string): Record<string, unknown> => { try { return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>; } catch { return {}; } };
const filled = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;

export function sharedRemote(home: string, env: Env) {
  const hub = optionalStringSetting("hub.alias", env);
  if (!hub) return undefined;
  const dir = filled(env.HEDGE_PROFILE_DIR) ?? filled(readJson(join(home, ".config/hedge/machine.json")).profileDir);
  const origin = dir ? Bun.spawnSync(["git", "-C", dir, "config", "--get", "remote.origin.url"], { env: outsideRepo(env) as Record<string, string> }).stdout.toString().trim() : "";
  if (!origin) throw new LedgerUnavailable(`This Hedge has the hub ${hub}, so its decision ledger lives on the ${ledgerBranch} branch of the profile repo, but ${dir ? `${dir} has no origin` : "this machine names no profile repo"} to share it through.`);
  return origin;
}

export type DecisionLedger = Ledger & {
  sync?: (deadlineMs?: number) => Promise<Shared>;
  view?: () => Promise<{ shared: string[]; pending: string[] }>;
  publish?: (pass: LedgerEvent, judged: string[]) => Promise<Shared>;
};

export function decisionLedger(home: string, env: Env, notice: (text: string) => void = (line) => console.error(line)): DecisionLedger {
  let remote: string | undefined;
  try { remote = sharedRemote(home, env); }
  catch (error) {
    const unavailable = async (): Promise<never> => { throw error; };
    return { read: unavailable, append: unavailable, sync: async () => ({ shared: false, why: (error as Error).message }) };
  }
  return remote ? gitLedger({ home, env, remote, machine: thisMachine(env), notice }) : localLedger(home);
}
