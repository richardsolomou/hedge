import { appendHeard, answeredAt, heardInThread, ledgerOf, refuseSlackStart, takenBack, type DecisionContext } from "./decision-cli.ts";
import { runIn } from "./pr-ci.ts";
import { isScope, sameThread, thisMachine, type ModeGrant, type RepoGrant } from "./decision-ledger.ts";
import { askedFor, chainOf, covers, grantedBy, grantFor, grantOf, isMode, isRepoGrant, modeChoices, modeLabel, modeLine, modeQuestion, modes, newerGrant, NoMode, readModeLedger, newestRepoGrants, rememberingThreads, repoAskedFor, repoFullDisclosure, repoModeQuestion, repoQuestionStart, disclosesFull, slackStartOf, stricter, commandT3, t3Threads, threadMode, threadModeOf, type Mode, type ReadThreads } from "./mode.ts";
import { notTypedHere, typedMerge, typedMode } from "./typed-command.ts";

export type ModeContext = DecisionContext & { threads?: ReadThreads; repository?: () => string | undefined };

const usage = `hedge mode: the autonomy mode of a thread.

  hedge mode show [--thread <id>] [--repo <owner/name>]
  hedge mode set <${modes.join("|")}> --thread <id> --words '<date> "<the option the user chose, or their typed switch>"' [--message <id>] [--for <thread> | --repo <scope>]

A thread runs in one of three modes. supervised: the user decides scope, plan, details, review level, and proof gaps.
auto: the user decides unsettled scope and architecture up front, the agent decides implementation details, review
rounds, and proof gaps alone, and brings each ready stack to the user's merge card. full: the agent decides everything
(with the council on hard calls), merges, and reports once at the end.

show prints the thread's mode, where it comes from, and the repository it answered for: the thread's own grant, a
grant it inherits from the thread that started it, or the most specific grant for the repository. Without a grant,
the thread runs in mode supervised. Settings give no mode.
--thread defaults to this thread, and --repo to the GitHub repository of this checkout's origin. A thread without a
grant of its own needs its lineage from T3. While GitHub cannot be reached, show reads this machine's copy of the
decision ledger, up to a day old, and says how old it is on a last line that starts with "ledger:". While that lineage
cannot be read, or the decision ledger cannot be read, the thread has no mode: show stops and names the source.

set records the user's own switch. When the user typed one in the thread, run set at once with --thread <that thread> and
their whole message, such as --words '<date> "mode full"', and ask no card. It counts when it is the whole message:
"mode full", "full mode", "$mode-full", "/mode-full", "switch mode to full" or "go mode full", the same for auto and
supervised, with an optional "please", "switch to", an opening such as "ok," and one ending full stop. They must have
typed it in that thread on this machine, with nothing attached, and said nothing after it, typed or on a card, but the
same choice or another command. A queued message counts from when they typed it. It covers that thread and the lanes it starts. With --for or --repo,
in a thread that Slack started, and for any other words, only their answer on your question tool counts: ask
"Which mode should thread <id> run in?" with the options "mode supervised", "mode auto", and "mode full", where <id>
is the thread the mode is for. Describe "mode full" as "Merges every pull request on its own, also in repositories that
want your approval for each one, unless Slack started the work or your instructions say otherwise", so that the answer is an informed
approval. Then quote their whole choice with the date they gave it, such as --words '<date> "mode full (Recommended)"',
and add --message with its id from hedge thread read <thread> --words when the same choice was given twice that day.
Go by the mode that set prints on its first line, not by their choice: a newer grant can decide over it.
--for applies the answer to a thread that thread --thread started, such as a lane, and the question must name that
thread. A thread that another thread started inherits its mode until a grant of its own. A thread that starts on its
own, such as a side fix, takes the repository grant. An older answer never replaces a newer grant.

A thread that Slack started, and each thread it starts, runs in mode auto where a repository grant gives mode full,
until the user's answer grants it a mode: supervised, auto, or full. A Slack start never raises a mode. show and set
add a line that starts with "approval:": each merge there waits on the user's merge card, also in mode full.

--repo records the user's answer for a repository scope: owner/name, owner/* or *. Ask "Which mode should repository
\`<scope>\` run in? Full merges pull requests in every repository this scope covers on its own, also where a repository
wants your approval for each one." with the same options, the scope in inline code so that it shows as written; the
scope must be the one the question names. A Full answer counts only on this question as written, with nothing added:
T3 keeps the question, not the option descriptions. A thread without a grant of its
own or from the thread that started it runs in the mode of the most specific scope that covers its repository, and
for one scope the newest answer counts.`;

type Parsed = { options: Map<string, string>; positional: string[] };

function parse(args: string[], valued: string[]): Parsed {
  const parsed: Parsed = { options: new Map(), positional: [] };
  while (args.length) {
    const arg = args.shift()!;
    if (!arg.startsWith("--")) { parsed.positional.push(arg); continue; }
    if (!valued.includes(arg)) throw new Error(`Unknown option ${arg}. Run hedge mode --help`);
    const value = args.shift();
    if (value === undefined || value.startsWith("--")) throw new Error(`${arg} needs a value. Run hedge mode --help`);
    if (parsed.options.has(arg)) throw new Error(`${arg} given twice. Pass it once. Run hedge mode --help`);
    parsed.options.set(arg, value);
  }
  return parsed;
}

const threadsOf = (context: ModeContext) => context.threads ?? t3Threads(context.home, commandT3);

export function checkoutRepository(context: Pick<ModeContext, "repository" | "cwd" | "env">) {
  if (context.repository) return context.repository();
  const origin = runIn(context.cwd, context.env)(["git", "remote", "get-url", "origin"]);
  return origin.code === 0 ? githubRepository(origin.stdout.trim()) : undefined;
}

function githubRepository(origin: string) {
  const name = /^(?:(?:https|ssh):\/\/(?:[^@/?#\\\s]+@)?(?:www\.)?github\.com\/|(?:[\w.-]+@)?github\.com:)([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(origin)?.[1];
  return name !== undefined && isScope(name) && !name.includes("*") ? name : undefined;
}

async function show(parsed: Parsed, context: ModeContext) {
  if (parsed.positional.length) throw new Error(`Unknown argument ${parsed.positional[0]}. Run hedge mode --help`);
  const thread = parsed.options.get("--thread") ?? context.env.T3CODE_THREAD_ID;
  const notes: string[] = [];
  const events = await readModeLedger(context.env, () => ledgerOf({ ...context, warn: (note) => notes.push(note) }).read());
  const threads = rememberingThreads(threadsOf(context));
  const mode = await threadModeOf(context.home, events, thread, threads);
  const named = parsed.options.get("--repo");
  if (named !== undefined && (!isScope(named) || named.includes("*"))) throw new Error(`--repo takes owner/name, not ${named}. Run hedge mode --help`);
  const repository = named ?? checkoutRepository(context);
  const resolved = mode.of(repository);
  const approval = await approvalLine(context.home, thread, threads);
  context.print(`${modeLine(resolved.mode)}\nfrom: ${resolved.from}\nrepository: ${repository ?? "unknown"}\nlabel: ${modeLabel(resolved.mode)}${approval}${notes.length ? `\nledger: ${notes.join(" ")}` : ""}`);
  return 0;
}

async function approvalLine(home: string, thread: string | undefined, threads: ReadThreads) {
  try {
    const start = await slackStartOf(home, thread, threads);
    return start ? `\napproval: ${start.from}, so each merge waits on the user's merge card, also in mode full` : "";
  } catch (error) {
    if (!(error instanceof NoMode)) throw error;
    return `\napproval: hedge cannot tell whether Slack started this thread, as ${error.message}`;
  }
}

async function heardAnswer(mode: Mode, words: string, thread: string, question: string, answers: (answered: string) => boolean, parsed: Parsed, context: ModeContext, start = question) {
  const ask = `ask them with your question tool: "${question}", with the options ${modeChoices.map((choice) => `"${choice}"`).join(", ")}, in thread ${thread}`;
  const heard = await heardInThread(thread, words, parsed.options.get("--message"), context);
  if (heard.source !== "question") {
    if (parsed.options.has("--for") || parsed.options.has("--repo")) throw new Error(`"${heard.text}" is a typed message, which switches only the thread it was typed in, never with --for or --repo; ${ask}`);
    const typed = typedMode(heard.text);
    if (!typed) throw new Error(`"${heard.text}" is a typed message. One switches a mode only when the whole message is the switch, such as "mode ${mode}"; ${ask}`);
    if (typed !== mode) throw new Error(`The user typed "${heard.text}", not "mode ${mode}"`);
    if (!heard.here) throw notTypedHere(heard.text, `To switch the mode, ${ask}`);
    const later = takenBack(heard.later, ({ source, text }) => source === "question" ? grantedBy(text) === mode : typedMode(text) === mode || typedMerge(text) !== undefined);
    if (later) throw new Error(`The user said "${later.text}" after "${heard.text}", so the older message switches nothing now. When hedge mode show already prints this mode, go on; otherwise ${ask}`);
    await refuseSlackStart(context, thread);
    return { heard, ask, said: { words: `${heard.at.slice(0, 10)} "mode ${mode}"`, typed: heard.text } };
  }
  if (!answers(heard.answered)) throw new Error(`The user chose "${heard.text}" on a question that does not start with "${start}"; ${ask}`);
  if (grantedBy(heard.text) !== mode || grantedBy(words) !== mode) throw new Error(`The user chose "${heard.text}", not "mode ${mode}"`);
  return { heard, ask, said: { words } };
}

async function set(parsed: Parsed, context: ModeContext) {
  const [mode, ...rest] = parsed.positional;
  if (!isMode(mode) || rest.length) throw new Error(`Name one mode: ${modes.join(", ")}. Run hedge mode --help`);
  const words = parsed.options.get("--words");
  const thread = parsed.options.get("--thread");
  if (!words || !thread) throw new Error("Pass --thread and --words: only the user's answer switches a mode, or their typed switch such as 'mode full'. Run hedge mode --help");
  if (parsed.options.has("--repo")) return setRepo(mode, parsed.options.get("--repo")!, words, thread, parsed, context);
  const target = parsed.options.get("--for") ?? thread;
  const { heard, ask, said } = await heardAnswer(mode, words, thread, modeQuestion(target), (answered) => { const asked = askedFor(answered); return asked !== undefined && sameThread(asked, target); }, parsed, context);
  let lost = false;
  const threads = rememberingThreads(threadsOf(context));
  const chain = await chainOf(target, threads).catch((error) => { if (!(error instanceof NoMode) || !sameThread(target, thread)) throw error; lost = true; return [target]; });
  if (!sameThread(target, thread) && !chain.some((link) => sameThread(link, thread))) {
    throw new Error(`Thread ${target} was not started by thread ${thread}, so the user's answer there does not reach it. Ask in thread ${target}`);
  }
  const ledger = ledgerOf(context);
  const grant: ModeGrant = { type: "mode", mode, for: target, ...said, thread: heard.thread, message: heard.id, machine: thisMachine(context.env), at: answeredAt(heard) };
  const events = await ledger.read();
  const same = events.find((event): event is ModeGrant => event.type === "mode" && "for" in event && event.message === grant.message && sameThread(event.thread, grant.thread) && sameThread(event.for, target));
  const newer = same ? undefined : newerGrant(events, grant, chain, lost);
  if (newer && lost) throw new Error(`T3 gives no lineage for thread ${target}, and the ledger holds a grant for thread ${newer.for} in mode ${newer.mode}, as new as this answer or newer. Without the lineage hedge cannot tell an ancestor's grant from another, so only an answer newer than every grant switches it; ${ask}`);
  if (newer) throw new Error(`Thread ${target} runs in mode ${newer.mode} on an answer of ${newer.at.slice(0, 10)} in thread ${newer.thread}, newer than this one or as new and stricter. Only a newer answer switches it; ${ask}`);
  const recorded = same ? events : await appendHeard(ledger, grant);
  const now = grantFor(recorded, chain)?.mode ?? threadMode(await grantOf(recorded, target, threads)).of().mode;
  const approval = await approvalLine(context.home, target, threads);
  context.print(`${modeLine(now)} for thread ${target}${same ? `, the answer for mode ${mode} already recorded` : now === mode ? "" : `, as a grant recorded while this answer was written decides over the answer for mode ${mode}`}\nlabel: ${modeLabel(now)}. Put it on the thread's tracking issue in place of the other mode labels.${approval}`);
  return 0;
}

async function setRepo(mode: Mode, named: string, words: string, thread: string, parsed: Parsed, context: ModeContext) {
  if (parsed.options.has("--for")) throw new Error("Pass --for or --repo, not both. Run hedge mode --help");
  if (!isScope(named)) throw new Error(`--repo takes owner/name, owner/* or *, not ${named}`);
  const scope = named.toLowerCase();
  const { heard, ask } = await heardAnswer(mode, words, thread, repoModeQuestion(scope), (answered) => { const asked = repoAskedFor(answered); return asked !== undefined && isScope(asked) && asked.toLowerCase() === scope; }, parsed, context, repoQuestionStart(scope));
  if (mode === "full" && !disclosesFull(heard.answered, scope)) throw new Error(`The user chose "${heard.text}" on a question that does not say what mode full does there: "${repoFullDisclosure}" and nothing else. A Full repository grant is the user's merge approval there, and T3 keeps the question, not the option descriptions; ${ask}`);
  const ledger = ledgerOf(context);
  const grant: RepoGrant = { type: "mode", mode, repo: scope, words, thread: heard.thread, message: heard.id, machine: thisMachine(context.env), at: answeredAt(heard) };
  const events = await readModeLedger(context.env, () => ledger.read());
  const same = events.filter(isRepoGrant).some((event) => event.repo.toLowerCase() === scope && event.mode === mode && event.message === grant.message && sameThread(event.thread, grant.thread));
  const newest = newestRepoGrants(events).find((event) => event.repo === scope);
  if (!same && newest && (Date.parse(newest.at) > Date.parse(grant.at) || (Date.parse(newest.at) === Date.parse(grant.at) && stricter(newest.mode, mode) === newest.mode))) throw new Error(`Repository ${scope} runs in mode ${newest.mode} on an answer of ${newest.at.slice(0, 10)} in thread ${newest.thread}, newer than this one or as new and as strict. Only a newer answer switches it; ${ask}`);
  const after = same ? events : await appendHeard(ledger, grant);
  const recorded = newestRepoGrants(after);
  const winner = recorded.find((event) => event.repo === scope);
  const now = winner?.mode ?? mode;
  const narrower = recorded.filter((event) => event.repo !== scope && (scope === "*" || (scope.endsWith("/*") && covers(scope, event.repo))));
  context.print(`${modeLine(now)} for repository ${scope}${same ? `, the answer for mode ${mode} already recorded` : winner?.message === grant.message ? "" : `, as a grant recorded while this answer was written decides over the answer for mode ${mode}`}. A thread's own or inherited grant still comes first${narrower.length ? `, and so do the grants for ${narrower.map((event) => `${event.repo} (${event.mode})`).join(", ")}` : ""}.`);
  return 0;
}

export async function modeCommand(args: string[], context: ModeContext): Promise<number> {
  const name = args.shift();
  if (name === undefined || ["help", "--help", "-h"].includes(name) || args.includes("--help")) { context.print(usage); return name === undefined ? 1 : 0; }
  if (name === "show") return show(parse(args, ["--thread", "--repo"]), context);
  if (name === "set") return set(parse(args, ["--thread", "--words", "--message", "--for", "--repo"]), context);
  throw new Error(`Unknown command ${name}. Run hedge mode --help`);
}

export type { Mode };
