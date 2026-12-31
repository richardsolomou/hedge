import { heldName, mergeCardOf, mergePrompt } from "./merge-card-question.ts";
import { checkoutRepository } from "./mode-cli.ts";
import { meantPrs, notTypedHere, pullKey, typedMerge, typedMode, type ReadPulls } from "./typed-command.ts";
import { choseOption, mergeCardIn, storedCard } from "./pr-card.ts";
import { normalized, t3ThreadWords, type HeardAnswer, type ThreadWord, type ThreadWords } from "./proof-answers.ts";
import { renderReport } from "./decision-report.ts";
import { ledgerMigrated, migrateLedger } from "./decision-migrate.ts";
import { decisionLedger } from "./decision-store.ts";
import { laneSecretLines } from "../../hub/lib/secret-lane-source.ts";
import { readPullRequest, readPullStates, runIn } from "./pr-ci.ts";
import { gapKind, refuseInstructionQuote, roundQuestion, runOption, stopOption, usedAnswer } from "./proof.ts";
import { commandModes, commandT3, startedFromSlack, t3Threads, type Modes, type ReadThreads } from "./mode.ts";
import {
  answerUse, sameThread, askClasses, gateOverride, keepOpenChoice, isTime, keptOpen, keptOpenSince, mergeCardChoice, mergeCardCondition, overrideChoice, covers, decisionLine, fold, isUsers, live, messageKey, namesKind, namesPr, prRef, refText, thisMachine, tierOf,
  type AnswerUse, type AskClass, type Decision, type DecisionState, type Env, type GateResult, type Ledger, type LedgerEvent, type PrRef, type Reversal, type Ssh, type UsersMark,
} from "./decision-ledger.ts";

export type DecisionContext = {
  home: string; cwd: string; env: Env; print: (text: string) => void; now?: () => Date;
  threadWords?: ThreadWords; ssh?: Ssh; warn?: (text: string) => void; sleep?: (ms: number) => Promise<void>; pendingCard?: (thread: string) => Promise<boolean>; threads?: ReadThreads; modes?: Modes; pulls?: ReadPulls;
};

export const modesOf = (context: DecisionContext): Modes => context.modes ?? commandModes(context.env, () => ledgerOf(context).read(), context.threads ?? t3Threads(context.home, commandT3), context.home);

const usage = `Usage:
  hedge decision record --mark 👤|👍 --class <class> --pr <owner/repo#n>... [--kind <kind>...] [--thread <id>] [--message <id> | --words '<date> "<the user's words>"'] [--condition <text>] [--keep-owed]
  hedge decision record --mark 🤖 --class <class> --pr <owner/repo#n>... --question <q> --answer <a> --rejected <option> --reason <why> [--kind <kind>...] [--condition <text>] [--thread <id>] [--link <side-fix thread>]
  hedge decision list [--pr <owner/repo#n>] [--class <class>] [--live]
  hedge decision gates [--since <ISO time>] [--json]
  hedge decision void <id> --reason <why its condition no longer holds>
  hedge decision reverse <id> --words '<date> "<the user's words>"' --thread <id> [--message <id>]
  hedge decision report --pr <owner/repo#n>... [--thread <id>] [--lane <key>]
  hedge decision migrate [--check]
  hedge decision sync

The decision ledger holds every decision about a pull request's proof and process. In a Hedge with a hub, it is the
file decisions.jsonl on the hedge-decisions branch of the private profile repo on GitHub, on every machine, the hub
included. A write saves its lines on this machine at once and then shares them: when GitHub cannot take them yet, the
command says so, the lines count on this machine, and Hedge shares them at the next sync, within five minutes. Other
machines cannot see them until then, and a merge on another machine ignores them. A read fetches the branch when its
copy is older than 30 seconds; when the fetch fails it reads that copy and says how old it is, and past a day it fails.
Without a hub, the ledger is a file on this machine.

record with 👤 or 👍 records the user's answer to your question tool. Without --words it takes their latest answer
in the T3 thread whose question names each --pr and each --kind: after they answer, pass only the mark, class, kinds and PRs, and
check the answer in the printed line. When it refuses that answer, it says how to list the ids for --message. --message takes an earlier answer by its id. --words quotes the words of an
answer, with the date they gave it. --thread defaults to this T3 thread (T3CODE_THREAD_ID). Only answers to a
question tool in the T3 app count; a typed message does not, except a merge command, below. Each --pr
must be named in that question (#n, repo#n, owner/repo#n, a Markdown link or its URL), so one answer covers every PR
its question named and no other. A card's question is Hedge's question: the PR may be owner/repo#n, a Markdown link
or its URL, and case, spacing and the final punctuation do not matter; put context in your message before the card. One answer
records one decision. With --class proof-gap and --kind, the decision accepts those gaps of each PR, and the user's
choice must start with "Accept", or be "Yes" to a question that starts with "Accept the <kind> gap?"; with --keep-owed, it
keeps them owed whatever an agent decides. A decision of the user's takes the time they answered: record a gap with
hedge proof gap before you ask, since a judge gap counts only answers given after it was recorded. --condition names
what must stay true at HEAD; the judge checks it. Classes: ${askClasses.join(", ")}.
With --class merge --kind ${gateOverride} and --condition '<full head sha>: <incident and why>', the user's 👤 answer
lets the merge gate pass that one PR at that head without a hedge proof gate pass; a push leaves it behind. Only 👤
records it. With --class merge, the user's 👤 choice of "${mergeCardChoice}" on a merge card, such as
"Merge [<owner/repo>#<n>](https://github.com/<owner/repo>/pull/<n>) at <full head sha>?", is their merge word for
that head; Hedge reads the head from the card and records --condition '<full head sha>: merge card' itself when you
leave it out. It lifts the hold on each gap an agent accepted that the card adds as " An agent accepted <decisions>.", each named as the
hook's refusal does, its id with every proof kind it accepts, such as d-1a2b3c4d for live-run/prod-shape. It lifts the hold only in the T3 thread that asked it, so record it there, and merge
or enqueue from there in the same turn. Their choice of "${keepOpenChoice}" records a hold: the merge hook refuses every
direct agent merge of that PR, and agents do not enqueue it, until a newer "${mergeCardChoice}" card at its head in the thread that merges. Any other choice is refused.
When the user typed a merge command in this thread, record it at once, before you wait for checks, with --class merge, the --pr
and --words '<date> "<their whole message>"', without --condition, and ask no card. It counts when it is the whole
message: "merge", "merge it", "ship it", "ship em", "merge both", or "merge" or "ship" with the PRs, each as owner/repo#n, its
URL, or #n or n in this checkout's own repository, split by commas or "and". An opening such as "ok," or "looks good,", an
ending such as "when happy" or "once green", "please" and one full stop may stand around it. With PRs named it covers exactly
those: pass one --pr for each. Without one it means the PRs that your last message on screen names and that were open when the
user typed: for "merge" and "ship it" the only one, or the only one on the message's last line; for "them", "em", "both" and
"all" each of them, recorded in one call. A number there that could be another open PR makes it refuse. They must have typed it
in this thread on this machine, with nothing attached, and said nothing after it, typed or on a card, but the same choice or
another command. A queued message counts from when they typed it. It covers later heads until the PR merges or closes, and the
gate must still pass. A gap you accepted, a newer "${keepOpenChoice}" and a thread that Slack started keep the merge card, and
so does a PR that this machine's GitHub login did not open, unless the message names it.
When hedge proof gate prints "merge question with the gaps", its card ends with "It accepts the <kind> (<record>) gap.":
"${mergeCardChoice}" there is the merge word, and the gate counts it as the user's acceptance of the named gap records at that head. Run the gate again. A replacement gap needs a new answer. Copy the held list as the hook names it. Keep the question below the T3 limit including its GitHub link.
Each option other than --pr and --kind is taken once.
record with 🤖 records the agent's own decision with the option it rejected. In mode supervised (hedge mode show) it
refuses every one: ask the user. In mode auto or full it records every class on a graded PR, a critical one included,
and refuses a PR whose merge-risk callout has no Tier line at HEAD. The gate never counts a 🤖 acceptance on an
ungraded PR, nor one over CI that ran for a ci gap, nor one under the user's keep-owed, and prints each 🤖 acceptance
that lapsed on a kind that stays open.
list prints the decisions as decision lines with their ids. Run it before you ask.
gates prints the gate rows of the ledger, one per line: at, repository#pr, commit, passed or failed, landed, and
machine. landed is true, false, or unset where the row has no landed field: rows from older builds, and the failed rows
that hedge proof level set writes to end a gate pass. It reads the ledger the way list does and writes nothing.
--since keeps the rows whose at is at or after that UTC time, such as 2026-12-01T18:24Z, 2026-12-01T18:24:00Z or
+00:00, with at most three digits after the seconds. --json prints each row as one JSON line with every field it holds. Use it to count the
pull-requests.gateOnCandidate trial: hedge proof candidate --help says how.
void ends a decision whose condition HEAD no longer meets, such as when the judge fails it; then decide or ask again.
It refuses the user's keep-owed: only their acceptance lifts it.
reverse records the user's reversal of a decision: their dated, quoted words in a message they typed in the T3 app,
or their answer to your question tool there. Agents post on GitHub as the user, so a GitHub comment never reverses a
decision. The message must say the words on the quoted date; when two messages on that date do, --message picks one
by its id. One answer reverses one decision. The user's words must be newer than the decision, and the reversal
takes the time they wrote them. The decision then prints as 👤 with their words, the replaced answer struck through,
and counts no more at the gate or in list --live; decide or ask again. Once the reversal holds, reverse writes a void
too, so an older Hedge stops counting the decision; when the hub drops that void, run the same command again. It
refuses the user's keep-owed, as void does, and a voided decision.
record --mark 🤖 --class scope takes --link with the T3 thread a side fix started in.
report prints the lane's end-of-run report in Markdown, in five sections: still yours (unaccepted gaps on critical
heads first, judge gaps too, a question card that waits in --thread, PRs whose proofs it cannot read, PRs that no
gate has judged at their HEAD with their current proofs, open PRs whose proofs do not pass as read now, then open
PRs whose full gate passed, judge included, and wait on the user's merge word), PRs merged under the narrow grant (merged lines of the rollout log that
orchestration.rolloutLog names, whose note names the narrow grant), the lane's decisions sorted 👤 👍 🤖, one proofs
row per PR from the proof summary the gate saved at its HEAD on GitHub, with its receipt link, and the side fixes the
lane started. The report never runs the judge. It builds each PR's proof summary again at HEAD, so CI, standing
rules, decisions and the tier are read as they are now, and takes the judge's verdict from the summary hedge proof gate
saved, only while the PR's head, base and base SHA on GitHub, its tier and merge-risk callout, --landed for a merged PR, and the PR's proof
files, standing rules and ledger decisions are the same. Otherwise it says the gate has not run at HEAD with these
proofs; a decision recorded after the gate counts as a change. A summary that does not pass now offers no merge,
and nor does an accepted gap whose condition the saved judge did not weigh, CI checks other than the ones it weighed,
or a head, base, tier or callout that moves while the report reads it: run the gate in the PR's checkout (with --landed for a merged PR), where a review carried across commits can
be checked. --thread defaults to this T3 thread. --lane adds the secret store's part for that lane key: still yours
gets the revoke link of each lane secret, and a late secret puts section lists its puts whose why is not intake,
misses marked. Both come from the store's event log on the hub, so they outlast drop and the sweep.
Send it as the lane's final message, and post it once on the lane's ticket or bottom PR.
migrate runs on the hub, once. It moves the hub's decision ledger to the hedge-decisions branch of the private profile
repo on GitHub, and refuses a profile repo that is not private before it moves anything. It renames the hub's file to
decisions.jsonl.migrated and puts a folder in its place, so an older Hedge engine fails closed on it. It waits for
writers that were still appending, puts every line on the branch byte for byte and in order, and verifies the branch
line for line. Run it again after a failure: it goes on where it stopped and changes nothing once the branch holds the
lines. hedge apply runs it on the hub. --check exits 0 once the hub's file is fenced and the fetched branch starts
with its lines, and on every machine that is not a hub.
sync shares the lines this machine has not shared yet and fetches the branch. A job runs it every five minutes. It
exits 1 and says why when a line stays unshared.`;

type Parsed = { options: Map<string, string>; lists: Map<string, string[]>; flags: Set<string>; positional: string[] };

function parse(args: string[], valued: string[], repeatable: string[], flagNames: string[]): Parsed {
  const parsed: Parsed = { options: new Map(), lists: new Map(), flags: new Set(), positional: [] };
  while (args.length) {
    const arg = args.shift()!;
    if (flagNames.includes(arg)) { parsed.flags.add(arg); continue; }
    if (!arg.startsWith("--")) { parsed.positional.push(arg); continue; }
    if (!valued.includes(arg) && !repeatable.includes(arg)) throw new Error(`Unknown option ${arg}. Run hedge decision --help`);
    const value = args.shift();
    if (value === undefined || value.startsWith("--")) throw new Error(`${arg} needs a value. Run hedge decision --help`);
    if (repeatable.includes(arg)) parsed.lists.set(arg, [...parsed.lists.get(arg) ?? [], value]);
    else if (parsed.options.has(arg)) throw new Error(`${arg} given twice. Pass it once. Run hedge decision --help`);
    else parsed.options.set(arg, value);
  }
  return parsed;
}

function required(parsed: Parsed, option: string) {
  const value = parsed.options.get(option);
  if (value === undefined || !value.trim()) throw new Error(`${option} is required. Run hedge decision --help`);
  return value;
}

export function askClass(value: string): AskClass {
  if (!(askClasses as readonly string[]).includes(value)) throw new Error(`Unknown class ${value}. Use one of ${askClasses.join(", ")}`);
  return value as AskClass;
}

const newId = () => `d-${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
const at = (context: DecisionContext) => (context.now?.() ?? new Date()).toISOString();
export class AnswerTaken extends Error {
  constructor(message: string, readonly recorded?: string) { super(message); }
}
const alreadyRecorded = (id: string) => new AnswerTaken(`That answer is already recorded as decision ${id}. One answer records one decision; it covers the PRs its question named. Ask the user again`, id);
const alreadyReversed = (id: string) => new AnswerTaken(`That answer already reversed decision ${id}. One answer reverses one decision; ask the user about this one`);
const alreadyUsed = (use: AnswerUse) => "decision" in use ? alreadyRecorded(use.decision) : alreadyReversed(use.reversal);

export type Scope = { class: AskClass; prs: PrRef[]; kinds?: string[]; condition?: string };
const scopeOf = ({ prs, kinds, condition }: Scope): Decision["scope"] => ({ prs: prs.map(refText), ...kinds?.length ? { kinds } : {}, ...condition ? { condition } : {} });

function checkScope({ class: decisionClass, prs, kinds }: Scope) {
  if (!prs.length) throw new Error("--pr is required. Run hedge decision --help");
  if (decisionClass === "merge" && kinds?.length) {
    const named = [...new Set(kinds)];
    if (named.length > 1 || named[0] !== gateOverride) throw new Error(`A merge decision takes only --kind ${gateOverride}`);
    return;
  }
  if (decisionClass === "proof-gap" && !kinds?.length) throw new Error("A proof-gap decision needs --kind with each gap kind it decides");
  if (decisionClass !== "proof-gap" && kinds?.length) throw new Error("--kind and --keep-owed belong to --class proof-gap");
  kinds?.forEach(gapKind);
}

const overrideCondition = /^[0-9a-f]{40}: \S.{9,}$/s;

function fitsOverride({ class: decisionClass, kinds, condition }: Scope): ((heard: HeardAnswer) => void) | undefined {
  if (decisionClass !== "merge" || !kinds?.includes(gateOverride)) return undefined;
  const head = condition!.slice(0, 40);
  return (heard) => {
    if (!heard.answered.includes(head)) throw new Error(`The question the user answered does not name the head ${head}. A gate override covers only the head its question named; ask them again with the full head sha. The question: ${heard.answered}`);
    if (![overrideChoice, `${overrideChoice} (Recommended)`].map(normalized).includes(normalized(heard.words))) throw new Error(`The user chose "${heard.words}", not "${overrideChoice}". The merge gate stays closed`);
  };
}

const mergeCardHead = ({ class: decisionClass, kinds, condition }: Scope) => {
  const head = decisionClass === "merge" && !kinds?.length ? condition?.slice(0, 40) : undefined;
  return head && condition === mergeCardCondition(head) && /^[0-9a-f]{40}$/.test(head) ? head : undefined;
};

const cardChoices = [mergeCardChoice, keepOpenChoice].flatMap((choice) => [choice, `${choice} (Recommended)`]);

const legacyHold = (question: string, ref: PrRef, head: string) => {
  const card = storedCard(question, ref);
  return card?.head === head.toLowerCase() && question.trim().toLowerCase().startsWith(`merge [${refText(ref)}](`.toLowerCase()) ? card : undefined;
};

function mergeQuestion(scope: Scope, heard: HeardAnswer, head: string, events: LedgerEvent[]) {
  const [ref] = scope.prs;
  if (scope.prs.length !== 1 || !ref) throw new Error("A merge card names exactly one PR: record each PR's card on its own with its own --pr");
  const hold = keptOpen(heard.words);
  const card = mergeCardOf(heard.answered, ref, head) ?? (hold ? legacyHold(heard.answered, ref, head) : undefined);
  if (!card) throw new Error(`The question the user answered is not the merge card. Ask "${mergePrompt(ref, head)}", with the PR as owner/repo#n, a Markdown link or its URL, and put any context in your message before the card. Only to lift an agent's proof gaps, add " An agent accepted <each held decision as the merge hook names it, such as d-1a2b3c4d for live-run/prod-shape>, joined by commas."; if the gate printed a combined question, copy that entire question with its gap record IDs. The question: ${heard.answered}`);
  const chose = cardChoices.map(normalized).includes(normalized(heard.words));
  if (!chose) throw new Error(`The user chose "${heard.words}", not "${mergeCardChoice}" or "${keepOpenChoice}". The merge stays held`);
  const decisions = fold(events);
  if (!hold) {
    for (const name of card.held) {
      const id = name.split(" ")[0]!;
      if (!decisions.some((decision) => decision.id === id) || heldName(decisions, id) !== name) throw new Error(`Cannot confirm the proof kinds for ${id}. Ask again with the exact held decisions`);
    }
  }
  card.gapKinds.forEach(gapKind);
  return { question: mergePrompt(ref, head, card.held, card.gapRefs), condition: mergeCardCondition(head) };
}

const asksMerge = ({ class: decisionClass, kinds, condition, mark }: Hearing) => decisionClass === "merge" && !kinds?.length && condition === undefined && mark === "👤";

function cardHead(input: Hearing, heard: HeardAnswer) {
  const [ref] = input.prs;
  return asksMerge(input) && input.prs.length === 1 && ref ? mergeCardIn(heard.answered, ref)?.head : undefined;
}

/** The user's own message that is only a merge command, for exactly the PRs it names, or for the open PRs that the agent's message on screen named. */
function fitsTypedMerge({ class: decisionClass, prs, kinds, condition }: Scope, mark: UsersMark, context: DecisionContext): Hearing["fits"] {
  if (decisionClass !== "merge" || kinds?.length || mark !== "👤") return undefined;
  const run = runIn(context.cwd, context.env);
  const read = context.pulls ?? ((refs: PrRef[]) => readPullStates(refs, run));
  return async (heard) => {
    if (heard.source !== "typed") return;
    const asked = [...new Map(prs.map((ref) => [pullKey(ref), refText(ref)])).values()];
    const ask = `Ask the user on the merge card that the merge hook's refusal or hedge proof gate prints for ${asked.join(", ")}`;
    const said = typedMerge(heard.words);
    if (!said) throw new Error(`"${heard.words}" is a message the user typed, and it is not only a merge command, such as "merge ${asked[0]}". ${ask}`);
    if (!heard.here) throw notTypedHere(heard.words, ask);
    const later = takenBack(heard.later ?? [], ({ source, text }) => source === "question" ? choseOption(mergeCardChoice, text) : typedMerge(text) !== undefined || typedMode(text) !== undefined);
    if (later) throw new Error(`The user said "${later.text}" after "${heard.words}", so the older message merges nothing now. ${ask}`);
    if (condition !== undefined) throw new Error("A typed merge command takes no --condition: it covers later heads too. Run this command again without it");
    const home = checkoutRepository({ cwd: context.cwd, env: context.env });
    let refs: string[];
    if (said.prs.length) {
      if (!home && said.prs.some(({ repository }) => !repository)) throw new Error(`"${heard.words}" names a PR by its number alone, which counts only for this checkout's own repository, and Git cannot read it here. Run this command in that checkout`);
      refs = [...new Set(said.prs.map(({ repository = home!, pr }) => pullKey({ repository, pr })))];
      if (refs.toSorted().join() !== asked.map((ref) => ref.toLowerCase()).toSorted().join()) throw new Error(`"${heard.words}" names ${refs.join(", ")}, not ${asked.join(", ")}. It covers exactly the PRs it names, a bare number in this checkout's own repository: record it once, with one --pr for each of them. For another PR: ${ask}`);
    } else {
      const meant = await meantPrs(heard.after, said.many, Date.parse(heard.at), home, read);
      if ("why" in meant) throw new Error(`"${heard.words}" names no PR, and Hedge cannot tell which one it means: ${meant.why}. Ask the user which PR to merge: ${ask}`);
      const other = asked.find((ref) => !meant.prs.includes(ref.toLowerCase()));
      if (other) throw new Error(`"${heard.words}" means ${meant.prs.join(", ")}, not ${other}. Record it once, with one --pr for each PR you merge. For another PR: ${ask}`);
    }
    const states = await read(prs);
    const heads = Object.fromEntries(prs.flatMap((ref) => { const state = states.get(pullKey(ref)); return state && state !== "none" ? [[pullKey(ref), state.head]] : []; }));
    return { question: `The user's typed merge command for ${asked.join(", ")}`, heads };
  };
}
const typedMergeNext = (decision: Decision) => `This is the user's merge word for ${decision.scope.prs.join(", ")}, typed in thread ${decision.where.thread}: ask no card. Merge or enqueue there once \`hedge proof gate\` passes at the head; `
  + "it covers later heads until the PR merges or closes. It accepts no proof gap you accepted: the merge hook still asks a merge card for those. When the user takes it back, end it with hedge decision void.";

function refusingRoundAnswer(inner: Hearing["fits"]): NonNullable<Hearing["fits"]> {
  return (heard) => {
    if (heard.source === "question" && normalized(heard.answered).startsWith(normalized(roundQuestion))) {
      const [, repository = "<owner/repo>", pr = "<n>"] = /([\w.-]+\/[\w.-]+)#(\d+)/.exec(heard.answered) ?? [];
      const card = `The user's "${heard.words}" answers a review-round card, and hedge decision record keeps no review round. `;
      if (choseOption(runOption, heard.words)) {
        throw new Error(`${card}Pass it to the read instead: hedge proof review --repo ${repository} --pr ${pr} --override '${heard.at.slice(0, 10)} "${heard.words}"' --thread ${heard.thread}, with the --scope and --base that hedge proof printed. `
          + "Ask any design question that came with it as its own question");
      }
      if (choseOption(stopOption, heard.words)) throw new Error(`${card}They declined another round of ${repository}#${pr}: run no read, and do what the hedge proof refusal that led to the card says for a stop`);
      throw new Error(`${card}Only "${runOption}" runs a read, through hedge proof review --override. Act on their words, and ask any decision in them as its own question`);
    }
    return inner?.(heard);
  };
}

const heldAny = (decisions: DecisionState[], card: Decision) => decisions.some((other) => keptOpenSince(other) !== undefined
  && other.scope.prs.some((ref) => card.scope.prs.some((name) => ref.toLowerCase() === name.toLowerCase())));
const mergeOverHold = (head: string, [{ repository, pr }]: PrRef[]) => `This is the user's merge word for ${repository}#${pr} at ${head.slice(0, 12)}, but a "${keepOpenChoice}" is on record for it too. `
  + `The merge hook lets a direct merge from the thread that asked through only when a "${mergeCardChoice}" card at the head is newer than every "${keepOpenChoice}"; when it refuses, ask a new merge card, and never enqueue it with Trunk, which does not check holds.`;

const enqueueFrom = (head: string, [{ repository, pr }]: PrRef[], asked: string, here: string | undefined) => {
  const where = here && sameThread(asked, here) ? "this thread" : `thread ${asked}`;
  return `This is the user's merge word for ${repository}#${pr} at ${head.slice(0, 12)}, given in ${where}: merge or enqueue it from ${where} in the same turn, `
    + `once the merge gate lets that head through, which outside the repositories that skip the gate takes a \`hedge proof gate --repo ${repository} --pr ${pr} --commit ${head}\` pass. `
    + "It never passes to another thread, so never hand it on or ask the user to repeat it elsewhere. A new head voids it.";
};

const holdFor = ([{ repository, pr }]: PrRef[]) => `This is the user's "${keepOpenChoice}" for ${repository}#${pr}: the merge hook refuses every direct agent merge of it unless they chose "${mergeCardChoice}" on a merge card at its head after this answer, in the thread that merges. The Trunk enqueue does not check it, and a machine on an older Hedge engine does not know it, so merge or enqueue it from neither.`;

function checkMergeCard(scope: Scope, mark: string) {
  if (!mergeCardHead(scope)) {
    if (scope.class === "merge" && /:\s*merge card\s*$/i.test(scope.condition ?? "")) throw new Error("A merge card answer needs --condition '<full 40-character lowercase head sha>: merge card' and no --kind");
    return;
  }
  if (mark !== "👤") throw new Error("A merge card answer is the user's own choice on a question card: record it with --mark 👤");
  if (scope.prs.length !== 1) throw new Error("A merge card covers one PR at one head: pass one --pr");
}

function checkOverride({ class: decisionClass, prs, kinds, condition }: Scope, mark: string) {
  if (decisionClass !== "merge" || !kinds?.includes(gateOverride)) return;
  if (mark !== "👤") throw new Error("A gate override is the user's own answer on a question card: record it with --mark 👤. An agent never overrides the merge gate");
  if (prs.length !== 1) throw new Error("A gate override covers one PR at one head: pass one --pr");
  if (!condition || !overrideCondition.test(condition)) throw new Error("A gate override needs --condition '<full 40-character head sha>: <the incident and why it cannot wait for the gate>'");
}

const quotes = (text: string) => [...text.matchAll(/["“]([^"”]*)["”]/g)].map((match) => normalized(match[1]!)).filter(Boolean);
const isDatedQuote = (text: string) => /\b\d{4}-\d{2}-\d{2}\b/.test(text) && quotes(text).length > 0;

/** fits: refuses an answer this command does not take; it returns the question only for a typed message it takes (a round request or a merge command). */
export type Hearing = Scope & { mark: UsersMark; thread?: string; words?: string; message?: string; keepOwed?: boolean; fits?: (answer: HeardAnswer) => TypedFit | void | Promise<TypedFit | void> };
type TypedFit = { question: string; heads?: Record<string, string> };

export async function hearUser(input: Hearing, context: DecisionContext, ledger: Ledger): Promise<Decision> {
  checkScope(input);
  const thread = input.thread ?? context.env.T3CODE_THREAD_ID;
  if (!thread) throw new Error("The user's answer needs --thread with the id of the T3 thread where they gave it. A conductor may pass its own thread id");
  if (input.words !== undefined && input.message !== undefined) throw new Error("Pass --message or --words, not both");
  if (input.words !== undefined) await refuseInstructionQuote(context.home, input.words);
  const answers = await (context.threadWords ?? t3ThreadWords(context.home, false, commandT3, undefined, asksRound))(thread);
  const later = laterWords(answers);
  const refused = (error: Error) => input.words === undefined && input.message === undefined ? withAnswerIds(error, thread) : error;
  let tried: ThreadWord[];
  try { tried = candidates(answers, input, thread); } catch (error) { throw refused(error as Error); }
  const events = await ledger.read();
  const refusals: Error[] = [];
  let used: Error | undefined;
  for (const word of tried) {
    const heard = { ...heardAnswer(word), later: later(word) };
    try {
      const { question, condition, heads } = await fits(heard, input, events);
      if (heard.source !== "question") await refuseSlackStart(context, thread);
      const where = { thread: word.thread, message: word.id, machine: thisMachine(context.env), ...heard.source === "typed" ? { typed: true as const, ...heads ? { heads } : {} } : {} };
      const earlier = answerUse(events, messageKey(where));
      if (earlier) { used ??= withNewer(alreadyUsed(earlier), refusals); continue; }
      const usedOn = await usedAnswer(context.home, heard);
      if (usedOn) { used ??= withNewer(new Error(usedOn), refusals); continue; }
      const at = answeredAt(word);
      return {
        id: newId(), at, class: input.class, mark: input.mark, question, answer: `${at.slice(0, 10)} "${word.text}"`, scope: scopeOf({ ...input, ...condition ? { condition } : {} }),
        ...input.class === "proof-gap" ? { effect: input.keepOwed ? "keep-owed" as const : "accept" as const } : {}, where,
      };
    } catch (error) { refusals.push(error as Error); }
  }
  throw refused(used ?? refusals[0]!);
}

export async function refuseSlackStart(context: DecisionContext, thread: string) {
  const slack = await startedFromSlack(context.home, thread, context.threads ?? t3Threads(context.home, commandT3)).catch((error: Error) => error);
  if (slack instanceof Error) throw new Error(`Hedge cannot tell whether Slack started thread ${thread} (${slack.message}), so a typed message does not count. Ask the user with your question tool`);
  if (slack) throw new Error(`Slack started thread ${thread} or a thread above it, so a typed message never counts there. Ask the user with your question tool`);
}

function withNewer(used: Error, newer: Error[]) {
  if (newer.length) used.message = `${used.message}. A newer answer with these words was refused: ${newer[0]!.message}`;
  return used;
}

function withAnswerIds(error: Error, thread: string) {
  error.message = `${error.message}. To record another answer, name it with --message <id>; hedge thread read ${thread} --words lists the ids`;
  return error;
}

export function answeredAt(word: ThreadWord) {
  const time = Date.parse(word.at);
  const iso = Number.isNaN(time) ? undefined : new Date(time).toISOString();
  if (!isTime(iso)) throw new Error(`T3 gives no time for the user's answer ${word.id} in thread ${word.thread}. Ask them again`);
  return iso;
}

/** Whether a message of the agent's asks the round question; the reader marks a typed word asked when one did since the user's last. */
export const asksRound = (text: string) => normalized(text).includes(normalized(roundQuestion));

const heardAnswer = (word: ThreadWord): HeardAnswer => ({ thread: word.thread, message: word.id, words: word.text, answered: word.answered, at: word.at, source: word.source, ...word.here ? { here: true, ...word.asked ? { asked: true } : {}, ...word.after === undefined ? {} : { after: word.after } } : {} });

/** What the user said in the thread after a word, typed or on a card. T3 also relays a card answer as a message, which is no word of its own. */
const laterWords = (answers: ThreadWord[]) => (word: ThreadWord) => answers.filter((other, index) => {
  const after = Date.parse(other.until ?? other.at) - Date.parse(word.at);
  return other !== word && !other.id.startsWith("async-answer:") && (after > 0 || (after === 0 && index > answers.indexOf(word)));
});
/** The user's later word that may take a command back: any but the same choice, or another command that leaves it. */
export const takenBack = (later: ThreadWord[], leaves: (word: ThreadWord) => boolean) => later.find((word) => !leaves(word));

function candidates(answers: ThreadWord[], { words, message, prs, kinds = [] }: Hearing, thread: string): ThreadWord[] {
  if (message !== undefined) {
    const named = answers.filter((word) => word.id === message);
    if (!named.length) throw new Error(`No message of the user's in thread ${thread} has the id ${message}`);
    return named;
  }
  if (words !== undefined) {
    if (!isDatedQuote(words)) throw new Error(`Quote the user's answer with the date they gave it, such as '2026-10-24 "Accept the gap"'`);
    const said = answers.filter((word) => normalized(word.text) === quotes(words).join(" ")).reverse();
    if (!said.length) throw new Error(`"${quotes(words).join('" … "')}" is not in a message of the user's in thread ${thread}. Quote their whole answer, so a refusal such as "Do not accept the gap." never reads as an acceptance. Only their answer to a question tool in the T3 app counts`);
    return said;
  }
  const latest = answers.findLast((word) => word.source === "question" && prs.every((ref) => namesPr(word.answered, ref)) && kinds.every((kind) => namesKind(word.answered, kind)));
  if (!latest) throw new Error(`No answer of the user's to a question tool in thread ${thread} names ${[...prs.map(refText), ...kinds.map((kind) => `the ${kind} gap`)].join(", ")}. Ask them with the question tool and name each PR in the question. Only answers they gave in the T3 app count`);
  return [latest];
}

async function fits(heard: HeardAnswer, input: Hearing, events: LedgerEvent[]): Promise<TypedFit & { condition?: string }> {
  const typed = await input.fits?.(heard);
  if (typed) return typed;
  if (heard.source !== "question") throw new Error(`"${heard.words}" is a message the user typed. Only their answer to your question tool counts: ask them with it and name each PR in the question`);
  const head = mergeCardHead(input) ?? cardHead(input, heard);
  const merge = head ? mergeQuestion(input, heard, head, events) : undefined;
  const unnamed = input.prs.filter((ref) => !namesPr(heard.answered, ref));
  if (unnamed.length) throw new Error(`The question the user answered does not name ${unnamed.map(refText).join(", ")}. An answer covers only the PRs its question named; ask them about the others. The question: ${heard.answered}`);
  const unnamedKinds = (input.kinds ?? []).filter((kind) => !namesKind(heard.answered, kind));
  if (unnamedKinds.length) throw new Error(`The question the user answered does not name the ${unnamedKinds.join(", ")} gap. Ask them about each gap kind by name. The question: ${heard.answered}`);
  if (merge) return { question: merge.question, condition: merge.condition };
  if (input.class !== "proof-gap" || input.keepOwed) return { question: heard.answered };
  const asked = acceptQuestion(input.kinds ?? []);
  if (!acceptsGap(heard.words)) throw new Error(`The user chose "${heard.words}", which does not accept the gap. The gap stays open`);
  if (/^yes\b/.test(normalized(heard.words)) && !normalized(heard.answered).startsWith(normalized(asked))) throw new Error(`The user chose "${heard.words}" to a question that does not ask "${asked}". A plain yes accepts only the question that asks it; the gap stays open. The question: ${heard.answered}`);
  return { question: heard.answered };
}

const acceptQuestion = (kinds: string[]) => `Accept the ${kinds.join(" and ")} ${kinds.length === 1 ? "gap" : "gaps"}?`;

export async function appendDecision(ledger: Ledger, decision: Decision) {
  await ledger.append({ type: "decide", decision });
  const decisions = fold(await ledger.read());
  const winner = decision.where.message && decisions.find((recorded) => messageKey(recorded.where) === messageKey(decision.where));
  if (winner && winner.id !== decision.id) throw alreadyRecorded(winner.id);
  if (decisions.some((recorded) => recorded.id === decision.id)) return decisions;
  throw new Error(`Not recorded: decision ${decision.id} is not in the decision ledger when Hedge reads it back. Run the same command again`);
}

export async function appendHeard(ledger: Ledger, ...events: LedgerEvent[]) {
  await ledger.append(...events);
  const read = await ledger.read();
  const recorded = new Set(read.map((event) => JSON.stringify(event)));
  if (events.every((event) => recorded.has(JSON.stringify(event)))) return read;
  throw new Error("Not recorded: the event is not in the decision ledger when Hedge reads it back. Run the same command again");
}

export const ledgerHolds = async (ledger: Ledger, id: string) => fold(await ledger.read()).some((recorded) => recorded.id === id);
export async function appendOnce(ledger: Ledger, decision: Decision) {
  if (!await ledgerHolds(ledger, decision.id)) await appendDecision(ledger, decision);
}

const prsOf = (parsed: Parsed) => (parsed.lists.get("--pr") ?? []).map(prRef);

export type AgentDecision = Scope & { question: string; answer: string; rejected: string; reason: string; thread?: string; link?: string };

export async function decideAlone(input: AgentDecision, context: DecisionContext & { modes: Modes }, ledger: Ledger): Promise<Decision> {
  checkScope(input);
  for (const [name, value] of Object.entries({ "--question": input.question, "--answer": input.answer, "--rejected": input.rejected, "--reason": input.reason })) {
    if (!value.trim()) throw new Error(`An agent decision needs ${name}`);
  }
  const supervised: PrRef[] = [];
  for (const ref of input.prs) if ((await context.modes(ref.repository)).mode === "supervised") supervised.push(ref);
  if (supervised.length) throw new Error(`${supervised.map(refText).join(", ")}: the thread runs in mode supervised (hedge mode show), where an agent decides nothing alone. Ask the user with your question tool`);
  const thread = context.env.T3CODE_THREAD_ID;
  if (!thread) throw new Error("An agent decision needs this lane's T3 thread: T3CODE_THREAD_ID is unset, so Hedge cannot tell whose mode lets the agent decide. Run it in the lane's T3 thread");
  if (input.thread !== undefined && !sameThread(input.thread, thread)) throw new Error(`--thread ${input.thread} is not this thread, ${thread}: an agent decides only in the thread it runs in, by that thread's mode. Drop --thread`);
  if (input.link !== undefined && input.class !== "scope") throw new Error("--link belongs to a scope decision: the T3 thread its side fix started in");
  for (const ref of input.prs) {
    const body = await pullBody(ref, context).catch((error: Error) => error);
    if (body instanceof Error) throw new Error(`${refText(ref)}: hedge cannot read the PR body from GitHub (${body.message}), so it cannot tell its Tier line. Run this command again once gh reads the PR`);
    if (tierOf(body) === "ungraded") throw new Error(`${refText(ref)} is ungraded: its merge-risk callout has no Tier line at HEAD. An agent never decides alone on an ungraded PR; grade it with merge-risk, or ask the user`);
  }
  return {
    id: newId(), at: at(context), class: input.class, mark: "🤖", question: input.question, answer: input.answer,
    rejected: input.rejected, reason: input.reason, scope: scopeOf(input), ...input.class === "proof-gap" ? { effect: "accept" as const } : {},
    where: { thread, machine: thisMachine(context.env), ...input.link ? { link: input.link } : {} },
  };
}

async function record(parsed: Parsed, context: DecisionContext, ledger: Ledger) {
  const mark = required(parsed, "--mark");
  const scope: Scope = { class: askClass(required(parsed, "--class")), prs: prsOf(parsed), kinds: parsed.lists.get("--kind"), condition: parsed.options.get("--condition") };
  const keepOwed = parsed.flags.has("--keep-owed");
  if (keepOwed && scope.class !== "proof-gap") throw new Error("--kind and --keep-owed belong to --class proof-gap");
  checkOverride(scope, mark);
  checkMergeCard(scope, mark);
  let decision: Decision;
  if (mark === "🤖") {
    if (parsed.options.has("--words") || parsed.options.has("--message") || keepOwed) throw new Error("--words, --message and --keep-owed are the user's: an agent decision takes --question, --answer, --rejected and --reason");
    decision = await decideAlone({ ...scope, question: required(parsed, "--question"), answer: required(parsed, "--answer"), rejected: required(parsed, "--rejected"), reason: required(parsed, "--reason"), thread: parsed.options.get("--thread"), link: parsed.options.get("--link") }, { ...context, modes: modesOf(context) }, ledger);
  } else if (mark === "👤" || mark === "👍") {
    for (const option of ["--question", "--answer", "--rejected", "--reason", "--link"]) if (parsed.options.has(option)) throw new Error(`${option} belongs to the agent's own decision. The user's decision takes its question and answer from T3`);
    decision = await hearUser({ ...scope, mark, keepOwed, thread: parsed.options.get("--thread"), words: parsed.options.get("--words"), message: parsed.options.get("--message"), fits: refusingRoundAnswer(fitsOverride(scope) ?? fitsTypedMerge(scope, mark, context)) }, context, ledger);
  } else throw new Error("--mark takes 👤 (the user's own answer), 👍 (they accepted the recommended default) or 🤖 (the agent's own decision)");
  const decisions = await appendDecision(ledger, decision);
  context.print(decisionLine(decision));
  if (decision.class === "merge" && decision.where.typed) { context.print(typedMergeNext(decision)); return 0; }
  const head = mergeCardHead({ ...scope, condition: decision.scope.condition });
  const [ref] = scope.prs;
  const gapKinds = head && ref && !keptOpen(decision.answer) ? mergeCardIn(decision.question, ref)?.gapKinds ?? [] : [];
  if (gapKinds.length) context.print(`This answer names the ${gapKinds.join(" and ")} gap${gapKinds.length === 1 ? "" : "s"} of ${refText(ref)} at ${head!.slice(0, 12)}. Run hedge proof gate again to confirm acceptance. A replacement gap needs a new answer.`);
  if (head) context.print(keptOpen(decision.answer) ? holdFor(scope.prs) : heldAny(decisions, decision) ? mergeOverHold(head, scope.prs) : enqueueFrom(head, scope.prs, decision.where.thread, context.env.T3CODE_THREAD_ID));
  return 0;
}

async function voidDecision(parsed: Parsed, context: DecisionContext, ledger: Ledger) {
  const [id, ...rest] = parsed.positional;
  if (!id || rest.length) throw new Error("Name one decision id. Run hedge decision --help");
  const reason = required(parsed, "--reason");
  const decision = fold(await ledger.read()).find((candidate) => candidate.id === id);
  if (!decision) throw new Error(`No decision ${id} in the ledger. Run hedge decision list`);
  if (decision.voided) throw new Error(`Decision ${id} is already voided: ${decision.voided.reason}`);
  refuseKeptOwed(decision);
  const voidedAt = at(context);
  await ledger.append({ type: "void", id, reason, at: voidedAt });
  context.print(decisionLine({ ...decision, voided: { reason, at: voidedAt } }));
  return 0;
}

const refuseKeptOwed = (decision: DecisionState) => {
  if (isUsers(decision) && decision.effect === "keep-owed") throw new Error(`Decision ${decision.id} keeps the gap owed, and only the user lifts it: ask them with your question tool, and record their acceptance with --mark 👤`);
  if (keptOpenSince(decision) !== undefined) throw new Error(`Decision ${decision.id} is the user's "${keepOpenChoice}", and only their newer "${mergeCardChoice}" on a merge card at the head lifts it: ask them on a merge card, and record their answer with --mark 👤`);
};

const quoteWithDate = () => new Error(`Quote the user's words with the date they wrote them, such as '2026-10-24 "Reverse that."'`);
const quotedDate = (words: string) => /\b\d{4}-\d{2}-\d{2}\b/.exec(words)![0];

export async function heardInThread(thread: string, words: string, message: string | undefined, context: DecisionContext) {
  if (!isDatedQuote(words)) throw quoteWithDate();
  await refuseInstructionQuote(context.home, words);
  const text = quotes(words).join(" ");
  const date = quotedDate(words);
  const answers = await (context.threadWords ?? t3ThreadWords(context.home, false, commandT3, undefined, asksRound))(thread);
  const heard = (word: ThreadWord) => ({ ...word, later: laterWords(answers)(word) });
  if (message !== undefined) {
    const named = answers.find((word) => word.id === message);
    if (!named || normalized(named.text) !== text || named.at.slice(0, 10) !== date) throw new Error(`Message ${message} of the user's in thread ${thread} does not say "${text}" on ${date}`);
    return heard(named);
  }
  const said = answers.filter((word) => normalized(word.text) === text);
  if (!said.length) throw new Error(`"${quotes(words).join('" … "')}" is not in a message of the user's in thread ${thread}. Quote their whole message`);
  const onDate = said.filter((word) => word.at.slice(0, 10) === date);
  if (!onDate.length) throw new Error(`The user did not write "${text}" on ${date} in thread ${thread}. Quote the date they wrote it`);
  if (onDate.length > 1) throw new Error(`${onDate.length} messages of the user's in thread ${thread} on ${date} say "${text}". Pass --message with the id of the one they meant: ${onDate.map((word) => word.id).join(", ")}`);
  return heard(onDate[0]!);
}

async function repairVoid(decision: DecisionState, at: string, events: LedgerEvent[], context: DecisionContext, ledger: Ledger) {
  if (events.some((event) => event.type === "void" && event.id === decision.id && event.at === at)) throw new Error(`Decision ${decision.id} is already reversed, on ${at.slice(0, 10)}`);
  await appendHeard(ledger, { type: "void", id: decision.id, reason: `reversed by the user: ${decision.answer}`, at });
  context.print(`${decisionLine(decision)}\nHedge wrote the void of the reversal of ${decision.id} for older readers: the ledger did not hold it.`);
  return 0;
}

async function reverse(parsed: Parsed, context: DecisionContext, ledger: Ledger) {
  const [id, ...rest] = parsed.positional;
  if (!id || rest.length) throw new Error("Name one decision id. Run hedge decision --help");
  const words = required(parsed, "--words");
  const thread = parsed.options.get("--thread");
  if (thread === undefined) throw new Error("Pass --thread with the T3 thread where the user reversed it. Run hedge decision --help");
  const events = await ledger.read();
  const decision = fold(events).find((candidate) => candidate.id === id);
  if (!decision) throw new Error(`No decision ${id} in the ledger. Run hedge decision list`);
  if (decision.reversed) return repairVoid(decision, decision.reversed.at, events, context, ledger);
  if (decision.voided) throw new Error(`Decision ${id} is voided: ${decision.voided.reason}. It counts no more, so there is nothing to reverse`);
  refuseKeptOwed(decision);
  if (mergeCardHead({ class: decision.class, prs: [], kinds: decision.scope.kinds, condition: decision.scope.condition })) throw new Error(`Decision ${id} is a merge card, and a merge card is never reversed: ask the user on a new merge card at the head, with the options "${mergeCardChoice}" and "${keepOpenChoice}", and record their answer with --mark 👤`);
  const word = await heardInThread(thread, words, parsed.options.get("--message"), context);
  const heard = { thread: word.thread, message: word.id, at: answeredAt(word) };
  if (Date.parse(heard.at) < Date.parse(decision.at)) throw new Error(`The user wrote that on ${heard.at.slice(0, 10)}, before decision ${id} was recorded on ${decision.at.slice(0, 10)}. Only their words after it reverse it`);
  const event: Reversal = { type: "reverse", id, words, ...heard, machine: thisMachine(context.env) };
  const answer = `${heard.thread}/${heard.message}`;
  const earlier = answerUse(events, answer);
  if (earlier) throw alreadyUsed(earlier);
  const after = await appendHeard(ledger, event);
  const use = answerUse(after, answer);
  if (!use && fold(after).find((candidate) => candidate.id === id)?.voided) throw new Error(`Not reversed: decision ${id} was voided first, so it counts no more`);
  if (!use || !("reversal" in use) || use.reversal !== id) throw new Error(`Not reversed: ${use ? alreadyUsed(use).message : `another reversal of decision ${id} came first`}`);
  await appendHeard(ledger, { type: "void", id, reason: `reversed by the user: ${words}`, at: event.at });
  context.print(decisionLine(fold([...events, event]).find((candidate) => candidate.id === id)!));
  return 0;
}

async function report(parsed: Parsed, context: DecisionContext, ledger: Ledger) {
  const prs = prsOf(parsed);
  if (!prs.length) throw new Error("--pr is required: name each PR of the lane. Run hedge decision --help");
  const events = await ledger.read();
  const read: Ledger = { read: async () => events, append: (...added) => ledger.append(...added) };
  const lane = parsed.options.get("--lane");
  context.print(await renderReport({ prs, thread: parsed.options.get("--thread") ?? context.env.T3CODE_THREAD_ID, ...lane === undefined ? {} : { lane } }, read, fold(events), { ...context, laneSecrets: (key: string) => laneSecretLines(context, key) }));
  return 0;
}

async function list(parsed: Parsed, context: DecisionContext, ledger: Ledger) {
  const ref = parsed.options.has("--pr") ? prRef(parsed.options.get("--pr")!) : undefined;
  const decisionClass = parsed.options.has("--class") ? askClass(parsed.options.get("--class")!) : undefined;
  const shown = fold(await ledger.read()).filter((decision) =>
    (!ref || covers(decision, ref)) && (!decisionClass || decision.class === decisionClass) && (!parsed.flags.has("--live") || live(decision)));
  if (!shown.length) context.print("No decisions.");
  for (const decision of shown) context.print(decisionLine(decision));
  return 0;
}

const gateLine = ({ at, repository, pr, commit, passed, landed, machine }: GateResult) =>
  `${at} ${repository}#${pr} ${commit} ${passed ? "passed" : "failed"} landed=${landed ?? "unset"} ${machine}`;

function sinceTime(value: string | undefined) {
  if (value === undefined) return -Infinity;
  const time = Date.parse(value);
  const exact = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::\d{2}(?:\.\d{1,3})?)?(?:Z|\+00:00)$/.exec(value);
  if (!exact || Number.isNaN(time) || !new Date(time).toISOString().startsWith(exact[1]!)) throw new Error("--since takes a UTC time with at most three digits after the seconds, such as 2026-12-01T18:24:00Z. Run hedge decision --help");
  return time;
}

async function gates(parsed: Parsed, context: DecisionContext, ledger: Ledger) {
  if (parsed.positional.length) throw new Error(`Unexpected argument ${parsed.positional[0]}. Run hedge decision --help`);
  const since = sinceTime(parsed.options.get("--since"));
  const shown = (await ledger.read()).filter((event): event is GateResult => event.type === "gate" && Date.parse(event.at) >= since);
  if (!shown.length && !parsed.flags.has("--json")) context.print("No gate rows.");
  for (const row of shown) context.print(parsed.flags.has("--json") ? JSON.stringify(row) : gateLine(row));
  return 0;
}

async function migrateArgs(args: string[], context: DecisionContext) {
  if (args.length === 1 && args[0] === "--check") return await ledgerMigrated(context) ? 0 : 1;
  if (args.length) throw new Error(`Unexpected argument ${args[0]}. Run hedge decision --help`);
  return migrateLedger({ ...context, machine: thisMachine(context.env), sleep: context.sleep ?? Bun.sleep });
}

export const ledgerOf = (context: Pick<DecisionContext, "home" | "env" | "warn">) => decisionLedger(context.home, context.env, context.warn);

async function sync(args: string[], context: DecisionContext) {
  if (args.length) throw new Error(`Unexpected argument ${args[0]}. Run hedge decision --help`);
  const ledger = ledgerOf(context);
  if (!ledger.sync) return 0;
  const outcome = await ledger.sync();
  if (outcome.shared) return 0;
  context.print(`The decision ledger is not shared yet: ${outcome.why}.`);
  return 1;
}

const pullBody = async (ref: PrRef, { cwd, env }: DecisionContext) => readPullRequest({ ...ref, commit: "" }, runIn(cwd, env)).body;

export async function decisionCommand(args: string[], context: DecisionContext): Promise<number> {
  const name = args.shift();
  if (name === undefined || ["help", "--help", "-h"].includes(name) || args.includes("--help")) { context.print(usage); return name === undefined ? 1 : 0; }
  if (name === "migrate") return migrateArgs(args, context);
  if (name === "sync") return sync(args, context);
  const ledger = ledgerOf(context);
  if (name === "record") return record(parse(args, ["--mark", "--words", "--message", "--thread", "--class", "--condition", "--question", "--answer", "--rejected", "--reason", "--link"], ["--pr", "--kind"], ["--keep-owed"]), context, ledger);
  if (name === "list") return list(parse(args, ["--pr", "--class"], [], ["--live"]), context, ledger);
  if (name === "gates") return gates(parse(args, ["--since"], [], ["--json"]), context, ledger);
  if (name === "void") return voidDecision(parse(args, ["--reason"], [], []), context, ledger);
  if (name === "reverse") return reverse(parse(args, ["--words", "--thread", "--message"], [], []), context, ledger);
  if (name === "report") return report(parse(args, ["--thread", "--lane"], ["--pr"], []), context, ledger);
  throw new Error(`Unknown command ${name}. Run hedge decision --help`);
}

const acceptsGap = (words: string) => /^(accept|yes)\b/.test(normalized(words));
