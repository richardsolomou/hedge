import { resolvedSettings } from "../../base/lib/settings.ts";
import { isSlackStart, recordedSlackStart } from "../../base/lib/slack-started.ts";
import { answeredCap, matchThread, t3CliRunner, withT3Session, type RunT3Cli, type ShellThread, type T3Deadline, type T3SessionOptions } from "../../base/lib/t3/index.ts";
import { sameThread, type Env, type LedgerEvent, type ModeGrant, type RepoGrant } from "./decision-ledger.ts";
import { normalized } from "./proof-answers.ts";
import { typedIn, typedMode } from "./typed-command.ts";

export const modes = ["supervised", "auto", "full"] as const;
export type Mode = (typeof modes)[number];
export type ResolvedMode = { mode: Mode; from: string; repo?: string };

export const isMode = (value: unknown): value is Mode => (modes as readonly unknown[]).includes(value);
export const modeName = (mode: Mode) => `${mode[0]!.toUpperCase()}${mode.slice(1)}`;
export const modeLine = (mode: Mode) => `Mode: ${modeName(mode)}`;
export const modeLabel = (mode: Mode) => `mode:${mode}`;

export const modeQuestion = (thread: string) => `Which mode should thread ${thread} run in?`;
export const repoFullDisclosure = "Full merges pull requests in every repository this scope covers on its own, also where a repository wants your approval for each one.";
export const repoQuestionStart = (scope: string) => `Which mode should repository \`${scope}\` run in?`;
export const repoModeQuestion = (scope: string) => `${repoQuestionStart(scope)} ${repoFullDisclosure}`;
const plainText = (text: string) => text.replace(/[`*_"“”‘’']/g, "").replace(/\s+/g, " ").trim().toLowerCase();
export const disclosesFull = (question: string, scope: string) => question.length < answeredCap && plainText(question) === plainText(repoModeQuestion(scope));
export const modeChoices = modes.map((mode) => `mode ${mode}`);

export function grantedBy(choice: string): Mode | undefined {
  const match = /^mode (supervised|auto|full)(?: \(recommended\))?$/.exec(normalized(choice.replace(/^\s*\d{4}-\d{2}-\d{2}\s+/, "")));
  return match ? match[1] as Mode : undefined;
}

export const covers = (entry: string, repository: string) => entry === repository.toLowerCase() || (entry.endsWith("/*") && repository.toLowerCase().startsWith(entry.slice(0, -1)));

export class NoMode extends Error {}

const noMode = (source: string, problem: string) => new NoMode(`No mode: ${source} could not be read (${problem}). Hedge gives no lower or higher mode in its place. Run the same command again once; when it fails again, stop and ask the user`);

export async function readModeLedger(env: Env, read: () => Promise<LedgerEvent[]>): Promise<LedgerEvent[]> {
  resolvedSettings(env);
  try { return await read(); } catch (error) { throw noMode("the decision ledger", (error as Error).message); }
}

export type ReadThreads = (thread?: string) => Promise<ShellThread[]>;

/** How long one HTTP or socket step may take, one T3 CLI call if that differs, and the whole read, retry included. */
export type T3Limits = { callMs: number; cliMs?: number; budgetMs: number };
/** A command can wait: it gets withT3Session's own limits per step, which no command had more of before, and a retry. */
export const commandT3: T3Limits = { callMs: 30_000, cliMs: 10_000, budgetMs: Number.POSITIVE_INFINITY };
/** A hook answers before its host's timeout lets the call through, so both tries fit in one budget. */
export const hookT3: T3Limits = { callMs: 3_000, budgetMs: 10_000 };
export type T3Clock = { now(): number; cli(timeoutMs: number): RunT3Cli; timer: T3Deadline };
export const realT3Clock: T3Clock = {
  now: Date.now,
  cli: (timeoutMs) => t3CliRunner({ timeoutMs }),
  timer: (_what, ms, expire) => { const timer = setTimeout(expire, ms); return () => clearTimeout(timer); },
};
type T3Steps = Required<Pick<T3SessionOptions, "timeoutMs" | "runCli" | "deadline">>;

// A revoke failure is appended to the read's own error; only the read's own error decides.
const timedOut = (error: unknown) => error instanceof Error && /(timed out after|within) \d+ ms/.test(error.message.split("; T3 auth session revoke failed")[0]!);

/** Runs a T3 read, and runs it once more when T3 timed out and a whole step still fits in the budget. Every step stops at the budget's end. */
export async function retryT3Timeout<T>(limits: T3Limits, read: (steps: T3Steps) => Promise<T>, clock: T3Clock = realT3Clock): Promise<T> {
  const endsAt = clock.now() + limits.budgetMs;
  const cliMs = limits.cliMs ?? limits.callMs;
  const left = (ms: number) => Math.max(0, Math.min(ms, endsAt - clock.now()));
  const steps: T3Steps = {
    timeoutMs: limits.callMs,
    // A spawn limit of 0 means no limit, so a step past the budget does not start.
    runCli: (server, argv) => { const ms = left(cliMs); return ms > 0 ? clock.cli(ms)(server, argv) : { status: null, stdout: "", error: `Hedge's ${limits.budgetMs} ms for this T3 read ran out` }; },
    deadline: (what, ms, expire) => clock.timer(what, left(Math.min(ms, limits.callMs)), expire),
  };
  try { return await read(steps); } catch (error) {
    // A retry starts with a CLI call, so it runs while one such call still fits.
    if (!timedOut(error) || endsAt - clock.now() < cliMs) throw error;
    return read(steps);
  }
}

const whole = (threads: ShellThread[], thread: string) => { try { return lineage(threads, thread).length > 0; } catch { return false; } };

const listOf = (snapshot: { threads?: unknown } | undefined, which: string): ShellThread[] => {
  if (!Array.isArray(snapshot?.threads)) throw new Error(`T3 gave no list of ${which} threads`);
  return snapshot.threads;
};

export const t3Threads = (home: string, limits = hookT3, clock = realT3Clock): ReadThreads => (thread) => retryT3Timeout(limits, (steps) =>
  withT3Session(async (client) => {
    const active = listOf(await client.getShell<{ threads: ShellThread[] }>(), "active");
    if (thread && whole(active, thread)) return active;
    return [...active, ...listOf(await client.call<{ threads: ShellThread[] }>("orchestration.getArchivedShellSnapshot", {}), "archived").filter((item) => typeof item?.id === "string")];
  // A revoke that fails leaves a session that T3 drops after its 1 minute ttl; it must not discard the threads already read.
  }, { home, ttl: "1m", ...steps, revokeFailed: () => {} }), clock);

export function lineage(threads: ShellThread[], thread: string): string[] {
  const chain: string[] = [];
  const broken = (problem: string) => noMode(`the T3 lineage of thread ${thread}`, problem);
  let current: ShellThread | undefined = matchThread(threads, thread, (item) => item.id);
  if (!current) throw broken(`T3 does not list thread ${thread}`);
  while (current) {
    if (chain.includes(current.id)) throw broken(`it loops at thread ${current.id}`);
    chain.push(current.id);
    const link: unknown = current.lineage;
    if (link !== undefined && link !== null && (typeof link !== "object" || !("parentThreadId" in link))) throw broken(`T3 gives thread ${current.id} the lineage ${JSON.stringify(link)}`);
    const parent = parentOf(current);
    if (parent === undefined || parent === null) return chain;
    if (typeof parent !== "string" || !parent) throw broken(`T3 gives thread ${current.id} the parent ${JSON.stringify(parent)}`);
    current = matchThread(threads, parent, (item) => item.id);
    if (!current) throw broken(`T3 does not list thread ${parent}, which started thread ${chain.at(-1)}`);
  }
  return chain;
}

const parentOf = (thread: ShellThread): unknown => (thread.lineage as { parentThreadId?: unknown } | null | undefined)?.parentThreadId;

export async function chainOf(thread: string, threads: ReadThreads): Promise<string[]> {
  let listed: unknown;
  try { listed = await threads(thread); } catch (error) { throw noMode(`the T3 lineage of thread ${thread}`, (error as Error).message); }
  if (!Array.isArray(listed) || !listed.every((item) => typeof item?.id === "string")) throw noMode(`the T3 lineage of thread ${thread}`, "T3 gave no list of threads");
  return lineage(listed, thread);
}

export function rememberingThreads(read: ReadThreads): ReadThreads {
  const seen = new Map<string | undefined, ReturnType<ReadThreads>>();
  return (thread) => { const known = seen.get(thread) ?? read(thread); seen.set(thread, known); return known; };
}

export type SlackStart = { thread: string; from: string };

export async function slackStartOf(home: string, thread: string | undefined, threads: ReadThreads, requireRecord = false): Promise<SlackStart | undefined> {
  if (!thread) return undefined;
  const matches = requireRecord ? recordedSlackStart : isSlackStart;
  if (await matches(home, thread)) return { thread, from: "Slack started this thread" };
  const listed = rememberingThreads(threads);
  const chain = await chainOf(thread, listed);
  for (const ancestor of chain.slice(1)) {
    if (await matches(home, ancestor)) return { thread: ancestor, from: `Slack started thread ${ancestor}, which started this thread` };
  }
  if (!requireRecord) {
    const root = (await listed(thread)).find((item) => item.id === chain.at(-1));
    if (root?.delegatedFrom) return { thread: root.id, from: "Hedge cannot rule out a Slack start on the delegating machine" };
  }
}

export async function startedFromSlack(home: string, thread: string | undefined, threads: ReadThreads): Promise<boolean> {
  return (await slackStartOf(home, thread, threads)) !== undefined;
}

const isGrant = (event: LedgerEvent): event is ModeGrant => event.type === "mode" && "for" in event && (grantedBy(event.words) ?? typedMode(typedIn(event.words))) === event.mode;
export const isRepoGrant = (event: LedgerEvent): event is RepoGrant => event.type === "mode" && "repo" in event && grantedBy(event.words) === event.mode;
const reach = (scope: string) => scope === "*" ? 0 : scope.endsWith("/*") ? 1 : 2;

export const newestRepoGrants = (events: LedgerEvent[]) => [...new Map(events.filter(isRepoGrant).sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || strictness(b.mode) - strictness(a.mode)).map((grant) => [grant.repo.toLowerCase(), { ...grant, repo: grant.repo.toLowerCase() }])).values()];

const resolvedGrant = (grant: RepoGrant): ResolvedMode => ({ mode: grant.mode, from: `the repository grant for ${grant.repo} of ${grant.at.slice(0, 10)} in thread ${grant.thread}`, repo: grant.repo });

export function repoGrantOf(events: LedgerEvent[], repository?: string): ResolvedMode | undefined {
  const grant = newestRepoGrants(events).filter(({ repo }) => repository !== undefined && (repo === "*" || covers(repo, repository)))
    .sort((a, b) => reach(a.repo) - reach(b.repo)).at(-1);
  return grant && resolvedGrant(grant);
}

const byAnswer = (a: ModeGrant, b: ModeGrant) => Date.parse(a.at) - Date.parse(b.at) || strictness(b.mode) - strictness(a.mode);

export function grantFor(events: LedgerEvent[], chain: string[]): (ModeGrant & { inherited: boolean }) | undefined {
  const grants = events.filter(isGrant);
  for (const [index, thread] of chain.entries()) {
    const latest = grants.filter((grant) => sameThread(grant.for, thread)).sort(byAnswer).at(-1);
    if (latest) return { ...latest, inherited: index > 0 };
  }
  return undefined;
}

export const newerGrant = (events: LedgerEvent[], grant: ModeGrant, chain: string[], lineageUnknown: boolean) => lineageUnknown
  ? events.filter(isGrant).find((one) => Date.parse(one.at) >= Date.parse(grant.at))
  : [grantFor(events, chain)].find((one) => one !== undefined && byAnswer(one, grant) > 0);

export async function grantOf(events: LedgerEvent[], thread: string | undefined, threads: ReadThreads): Promise<ResolvedMode | undefined> {
  if (!thread) return undefined;
  const grant = grantFor(events, [thread]) ?? grantFor(events, await chainOf(thread, threads));
  if (!grant) return undefined;
  const said = `${grant.at.slice(0, 10)} in thread ${grant.thread}`;
  return { mode: grant.mode, from: grant.inherited ? `inherited from thread ${grant.for}, granted ${said}` : `granted ${said}` };
}

export type ThreadMode = { of: (repository?: string) => ResolvedMode };

export const noGrant: ResolvedMode = { mode: "supervised", from: "no grant for this thread or its repository" };

export function threadMode(own: ResolvedMode | undefined, { events = [] }: { events?: LedgerEvent[] } = {}): ThreadMode {
  return { of: (repository?: string) => own ?? repoGrantOf(events, repository) ?? noGrant };
}

export type Modes = (repository?: string) => Promise<ResolvedMode>;

function cappedAtAuto(uncapped: ThreadMode, start: SlackStart): ThreadMode {
  return { of: (repository) => { const resolved = uncapped.of(repository); return resolved.mode === "full" ? { mode: "auto", from: start.from } : resolved; } };
}

export async function threadModeOf(home: string, events: LedgerEvent[], thread: string | undefined, threads: ReadThreads): Promise<ThreadMode> {
  const listed = rememberingThreads(threads);
  if (!thread || grantFor(events, [thread])) return threadMode(await grantOf(events, thread, listed), { events });
  const start = await slackStartOf(home, thread, listed, true);
  const byRepository = threadMode(undefined, { events });
  if (start && sameThread(start.thread, thread)) return cappedAtAuto(byRepository, start);
  const inherited = await grantOf(events, thread, listed);
  return inherited ? threadMode(inherited, { events }) : start ? cappedAtAuto(byRepository, start) : byRepository;
}

export function commandModes(env: Env, ledger: () => Promise<LedgerEvent[]>, threads: ReadThreads, home: string): Modes {
  const thread = env.T3CODE_THREAD_ID || undefined;
  let read: Promise<ThreadMode> | undefined;
  const mode = () => read ??= readModeLedger(env, ledger).then((events) => threadModeOf(home, events, thread, threads));
  return async (repository) => (await mode()).of(repository);
}

const strictness = (mode: Mode) => modes.indexOf(mode);
export const stricter = (a: Mode, b: Mode) => strictness(a) <= strictness(b) ? a : b;

const asked = (kind: string, question: string) => new RegExp(`^which mode should ${kind} (\\S+) run in\\?`, "i").exec(question.replace(/[`"“”‘’']/g, "").trim())?.[1];
export const askedFor = (question: string) => asked("thread", question.replace(/\*/g, ""));
export const repoAskedFor = (question: string) => /^which mode should repository `([^`\s]+)` run in\?/i.exec(question.replace(/^[\s"“”‘’']+/, ""))?.[1];
