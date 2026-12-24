import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { recordSlackStart } from "../../base/lib/slack-started.ts";
import type { ShellThread } from "../../base/lib/t3/index.ts";
import { startT3Stub } from "../../../src/integrations/t3/testing.ts";
import { mergeGate } from "../../guards/hooks/merge-gate.ts";
import { fold, ledgerPath, localLedger, sameThread, type LedgerEvent, type ModeGrant, type RepoGrant } from "./decision-ledger.ts";
import { modeCommand } from "./mode-cli.ts";
import { modeQuestion, type Mode } from "./mode.ts";
import type { ThreadWord } from "./proof-answers.ts";
import { typeTheAnswer } from "./proof.ts";
import { checkout, cleanFixtures, graded, heldText, layer, missingAt, settings, type Checkout, type Target } from "./proof-testing.ts";

afterEach(cleanFixtures);

const at = "2026-10-25T08:00:00.000Z";
const grant = (mode: Mode, target = "thread-1", by = target, when = at): ModeGrant => ({ type: "mode", mode, for: target, words: `2026-10-25 "mode ${mode}"`, thread: by, message: `m-${mode}-${target}-${when}`, machine: "box", at: when });
const card = (mode: Mode, target = "thread-1", by = target, when = at): ThreadWord => ({ thread: by, id: `m-${mode}-${target}-${when}`, text: `mode ${mode}`, answered: modeQuestion(target), at: when, source: "question" });
const heard = (mode: Mode, target = "thread-1", by = target, when = at) => ({ grants: [grant(mode, target, by, when)], cards: [card(mode, target, by, when)] });
const thread = (id: string, parent?: string): ShellThread => ({ id, title: id, projectId: "product", status: "idle", ...parent ? { lineage: { parentThreadId: parent } } : {} });

const product: Target = { repository: "example/product", pr: 42 };
const tools: Target = { repository: "other/tools", pr: 7 };

type Machine = {
  session?: Record<string, unknown> | "unset";
  applied?: Record<string, unknown> | "never";
  thread?: string | null;
  threads?: ShellThread[] | "unreadable";
  cards?: ThreadWord[] | "unreadable";
  grants?: ModeGrant[];
  ledger?: "unreadable";
  passes?: Target[];
  events?: LedgerEvent[];
  slackStarted?: string[];
};

const agentGap = ({ repository, pr }: Target): LedgerEvent => ({
  type: "decide", decision: {
    id: `d-agent-${pr}`, at, class: "proof-gap", mark: "🤖", question: `Accept the live-run gap? ${repository}#${pr}: no sandbox`, answer: "Accept the gap", rejected: "Keep the gap open", reason: "x",
    scope: { prs: [`${repository}#${pr}`], kinds: ["live-run"] }, effect: "accept", where: { thread: "thread-1", machine: "box" },
  },
});
const onEndPass = ({ repository, pr }: Target, commit: string): LedgerEvent => ({ type: "gate", engineVersion: "gate-v1", base: "main", repository, pr, commit, passed: true, machine: "box", at, onEnd: true, agentGaps: [`d-agent-${pr}`], seenGaps: [`d-agent-${pr}`] });

async function spendToCeiling(pr: Checkout, targets: Target[], commits: string[]) {
  if (!targets.length) return;
  pr.pullRequestState({ body: graded("non-critical", "low") });
  pr.env.HEDGE_SETTINGS = JSON.stringify(settings);
  pr.env.T3CODE_THREAD_ID = "seed";
  mkdirSync(join(pr.home, ".local/state/hedge"), { recursive: true });
  writeFileSync(ledgerPath(pr.home), `${JSON.stringify(grant("auto", "seed"))}\n`);
  const cleanFile = join(pr.home, "clean.md");
  writeFileSync(cleanFile, "FINDINGS:\n(none)\nCOVERED: feature.txt\n");
  const remoteRef = (await pr.git("rev-parse", "refs/remotes/origin/main")).trim();
  for (const target of targets) {
    const extra = target.repository.toLowerCase() !== product.repository;
    if (extra) {
      await pr.git("remote", "add", "seed", `https://github.com/${target.repository}.git`);
      await pr.git("update-ref", "refs/remotes/seed/main", remoteRef);
    }
    const named = ["--repo", target.repository, "--pr", String(target.pr)];
    await pr.hedge("review-start", ...named, "--commit", commits[0]!, "--scope", "full");
    await pr.hedge("review-finish", ...named, "--commit", commits[0]!, "--round", "1", "--reviewer", "gpt-6.2-sol", cleanFile);
    await pr.hedge("review-start", ...named, "--commit", commits[1]!, "--scope", "final", "--base", commits[0]!);
    await pr.hedge("review-finish", ...named, "--commit", commits[1]!, "--round", "final-1", "--reviewer", "gpt-6.2-sol", cleanFile);
    if (extra) await pr.git("remote", "remove", "seed");
  }
}

async function machine(given: Machine, reviewTargets: Target[] = []) {
  const pr = await checkout("hedge-mode-places-");
  const commits: string[] = [];
  if (reviewTargets.length) for (let step = 1; step <= 2; step++) commits.push(await pr.commit("feature.txt", `r${step}\n`));
  const head = await pr.commit("feature.txt", "new\n");
  await spendToCeiling(pr, reviewTargets, commits);
  pr.pullRequestState({ body: graded("critical") });
  const session = given.session === "unset" ? undefined : { ...settings, ...given.session };
  if (session) pr.env.HEDGE_SETTINGS = JSON.stringify(session); else delete pr.env.HEDGE_SETTINGS;
  if (given.thread === null) delete pr.env.T3CODE_THREAD_ID; else pr.env.T3CODE_THREAD_ID = given.thread ?? "thread-1";
  const applied = given.applied === "never" ? undefined : given.applied ? { ...settings, ...given.applied } : session ?? settings;
  mkdirSync(join(pr.home, ".local/state/hedge"), { recursive: true });
  if (applied) writeFileSync(join(pr.home, ".local/state/hedge/settings.json"), JSON.stringify(applied));
  const passes = given.passes ?? [product];
  for (const event of [...passes.flatMap((target) => [agentGap(target), onEndPass(target, head)]), ...given.grants ?? [], ...given.events ?? []]) appendFileSync(ledgerPath(pr.home), `${JSON.stringify(event)}\n`);
  if (given.ledger === "unreadable") { rmSync(ledgerPath(pr.home)); mkdirSync(ledgerPath(pr.home)); }
  for (const started of given.slackStarted ?? []) await recordSlackStart(pr.home, started);
  const reads = { onThreads: async () => {} };
  const threads = async () => {
    await reads.onThreads();
    if (given.threads === "unreadable") throw new Error("T3 is down");
    return given.threads ?? [thread("thread-1")];
  };
  const words = async (id: string) => {
    if (given.cards === "unreadable") throw new Error("T3 cannot read the thread");
    return (given.cards ?? []).filter((one) => sameThread(one.thread, id));
  };
  pr.t3.threads = threads;
  return { pr, head, lastRound: commits[0]!, threads, words, reads };
}

type At = Awaited<ReturnType<typeof machine>>;

const unreadText = (repositories: string, why = "EISDIR: illegal operation on a directory, read") => `Hedge blocked this merge: the decision ledger could not be read (${why}), so no gate pass counts, and the merge gate cannot tell whether an agent accepted a proof gap in ${repositories} itself, and such a gap holds a merge until the person's word. Try again when the ledger can be read.`;

const heldAt = (target: Target, head: string) => heldText(`${layer(target, head)} (🤖 d-agent-${target.pr} for live-run)`);
const merge = (target: Target) => `gh pr comment ${target.pr} --repo ${target.repository} --body '/trunk merge'`;

async function hookSays({ pr, head, threads }: At, command = merge(product)) {
  const github = { pull: async () => ({ head, base: "main", defaultBranch: "main", open: true }), pullFor: async () => undefined };
  const env = { HEDGE_SETTINGS: pr.env.HEDGE_SETTINGS, T3CODE_THREAD_ID: pr.env.T3CODE_THREAD_ID };
  const intent = { readText: () => undefined, checkoutRepo: () => undefined, aliases: () => ({}) };
  const denied = await mergeGate({ tool_name: "Bash", tool_input: { command }, cwd: "/" }, { home: pr.home, env, github, intent, threads, deadline: new Promise(() => {}) });
  return denied?.hookSpecificOutput.permissionDecisionReason;
}

async function hookReads(at: At, target = product) {
  const said = await hookSays(at, merge(target));
  if (said?.includes("Slack started this thread or an ancestor") && said.includes("merge card")) return "card";
  return said === undefined ? "full" : said === heldAt(target, at.head) ? "auto" : said === missingAt(target, at.head) ? "supervised" : said;
}

async function showReads({ pr, threads, words }: At, ...args: string[]) {
  const printed: string[] = [];
  try { await modeCommand(["show", ...args], { home: pr.home, cwd: pr.repository, env: pr.env, print: (text) => printed.push(text), threads, threadWords: words }); }
  catch (error) { return (error as Error).message; }
  const [, name, from, label] = /^Mode: (\w+)\nfrom: (.*)\nrepository: .*\nlabel: mode:(\w+)(?:\napproval: .*)?$/.exec(printed.join("\n")) ?? [];
  return name?.toLowerCase() === label ? [label, from] : printed.join("\n");
}

const reason = "No production read access";
const ceilingPrefix = "The review budget of 2 reads at review level low is spent.";
const ceilingMode = (text: string) => !text.startsWith(ceilingPrefix) ? undefined
  : text.includes("No agent read runs past the cap in mode full (hedge mode show).") ? "full"
  : text.includes("No agent read runs past the cap in mode auto (hedge mode show).") ? "auto"
  : text.includes("Stop here, or ask the user for one --override read") ? "supervised"
  : undefined;
const gapQuestion = ({ repository, pr }: Target) => `Accept the prod-shape gap? ${repository}#${pr}: ${reason}`;
const decideGap = (target: Target) => `Decide the gap yourself: run hedge decision record --mark 🤖 --class proof-gap --kind prod-shape --pr ${target.repository}#${target.pr} --question '${gapQuestion(target)}' --answer 'Accept the gap' --rejected 'Keep the gap open' --reason '<your reason>'. Keep the gap open while the proof can still run. It lands in the ledger as a 🤖 proof-gap decision, and the user reads it in hedge decision report, under Decisions.`;
const supervisedRefused = ({ repository, pr }: Target) => `${repository}#${pr}: the thread runs in mode supervised (hedge mode show), where an agent decides nothing alone. Ask the user with your question tool`;
const askGap = (target: Target) => `Ask the user with your question tool. Question: "${gapQuestion(target)}" Options: "Accept the gap", "Keep the gap open". When they choose "Accept the gap", run hedge decision record --mark 👤 --class proof-gap --kind prod-shape --pr ${target.repository}#${target.pr}. ${typeTheAnswer}`;

const recordedIn = async (home: string, target: Target) => fold(await localLedger(home).read()).some((decision) => !decision.voided && decision.mark === "🤖" && decision.effect === "accept" && decision.question === gapQuestion(target) && decision.scope.prs.includes(`${target.repository}#${target.pr}`) && decision.scope.kinds?.includes("prod-shape")) ? "recorded" : "exit 0 without an accepted gap in the ledger";

async function commandsRead({ pr, lastRound }: At, target = product) {
  const named = ["--repo", target.repository, "--pr", String(target.pr)];
  const failed = (error: Error) => error.message;
  const ceiling = await pr.hedge("review-start", ...named, "--scope", "fixes", "--base", lastRound).then(() => "started", failed);
  const gap = await pr.hedge("gap", ...named, "--kind", "prod-shape", "--reason", reason).then(({ output }) => output.split("\n").at(-1)!, failed);
  const decision = await pr.decide("record", "--mark", "🤖", "--class", "proof-gap", "--kind", "prod-shape", "--pr", `${target.repository}#${target.pr}`, "--question", gapQuestion(target), "--answer", "Accept the gap", "--rejected", "Keep the gap open", "--reason", "The change reads no stored rows").then(({ code, output }) => code === 0 ? recordedIn(pr.home, target) : output, failed);
  const reviewMode = ceilingMode(ceiling);
  const mode = reviewMode === "full" && gap === decideGap(target) ? "full"
    : reviewMode === "auto" && gap === decideGap(target) ? "auto"
    : reviewMode === "supervised" && gap === askGap(target) ? "supervised"
    : undefined;
  if (mode === undefined) return ceiling === gap && gap === decision ? ceiling : `${ceiling} | ${gap} | ${decision}`;
  return decision === (mode === "supervised" ? supervisedRefused(target) : "recorded") ? mode : `${mode} | ${decision}`;
}

async function threePlaces(given: Machine, target = product) {
  const at = await machine(given, [target]);
  const hook = await hookReads(at, target);
  const show = await showReads(at, ...target === product ? [] : ["--repo", target.repository]);
  return { show, commands: await commandsRead(at, target), hook };
}

const auto = { "pull-requests.mode": "auto" };
const full = { "pull-requests.mode": "full" };
const everyFull = { ...full, "pull-requests.repoModes": "example/product=full, other/*=full", "pull-requests.autonomy": "end", "pull-requests.threadMode": "full" };
const noGrant = "no grant for this thread or its repository";
const granted = (thread = "thread-1") => `granted 2026-10-25 in thread ${thread}`;
const launcherOnly = "run this command as hedge <command>, so it gets your settings";
const noMode = (source: string, problem: string) => `No mode: ${source} could not be read (${problem}). Hedge gives no lower or higher mode in its place. Run the same command again once; when it fails again, stop and ask the user`;
const noLedger = noMode("the decision ledger", "EISDIR: illegal operation on a directory, read");
const noLineage = (problem: string) => noMode("the T3 lineage of thread thread-1", problem);
const hookStops = (text: string) => `Hedge blocked this merge: ${text}.`;

describe("the mode that hedge mode show, the proof and decision commands, and the merge hook resolve", () => {
  test.each<[string, Machine, { show: string | string[]; commands: string; hook: string }]>([
    ["every mode setting at full and no grant: all three run in mode supervised", { session: everyFull }, { show: ["supervised", noGrant], commands: "supervised", hook: "supervised" }],
    ["settings at auto, in the environment and applied, and no grant: all three run in mode supervised", { session: auto, applied: auto }, { show: ["supervised", noGrant], commands: "supervised", hook: "supervised" }],
    ["a heard own grant", { ...heard("full") }, { show: ["full", granted()], commands: "full", hook: "full" }],
    ["a full grant whose card answer T3 no longer holds counts in all three", { grants: [grant("full")] }, { show: ["full", granted()], commands: "full", hook: "full" }],
    ["an unheard auto grant counts in all three", { grants: [grant("auto")] }, { show: ["auto", granted()], commands: "auto", hook: "auto" }],
    ["an inherited grant", { threads: [thread("conductor"), thread("thread-1", "conductor")], ...heard("full", "conductor") }, { show: ["full", "inherited from thread conductor, granted 2026-10-25 in thread conductor"], commands: "full", hook: "full" }],
    ["an incomplete lineage without a grant of its own gives no mode", { threads: [thread("thread-1", "gone")], ...heard("full", "gone") }, { show: noLineage("T3 does not list thread gone, which started thread thread-1"), commands: noLineage("T3 does not list thread gone, which started thread thread-1"), hook: hookStops(noLineage("T3 does not list thread gone, which started thread thread-1")) }],
    ["an incomplete lineage with the thread's own heard grant", { threads: [thread("thread-1", "gone")], ...heard("full") }, { show: ["full", granted()], commands: "full", hook: hookStops(noLineage("T3 does not list thread gone, which started thread thread-1")) }],
    ["the thread's own older grant and a parent's newer grant: the own grant counts, in either ledger order and with T3 down", { threads: "unreadable", grants: [grant("supervised", "conductor", "conductor", "2026-10-25T09:00:00.000Z"), grant("full")] }, { show: ["full", granted()], commands: "full", hook: hookStops(noLineage("T3 is down")) }],
    ["the thread's own grant first and the parent's newer grant after it: the own grant counts, also with T3 down", { threads: "unreadable", grants: [grant("full"), grant("supervised", "conductor", "conductor", "2026-10-25T09:00:00.000Z")] }, { show: ["full", granted()], commands: "full", hook: hookStops(noLineage("T3 is down")) }],
    ["the thread's newest own answer counts over its older one, whatever grant of another thread lies between", { threads: "unreadable", grants: [grant("full"), grant("auto", "other", "other", "2026-10-25T10:00:00.000Z"), grant("supervised", "thread-1", "thread-1", "2026-10-25T09:00:00.000Z")] }, { show: ["supervised", granted()], commands: "supervised", hook: "supervised" }],
    ["the thread's own answers at one instant written two ways: the stricter counts", { threads: "unreadable", grants: [grant("supervised", "thread-1", "thread-1", "2026-10-25T08:00:00Z"), grant("full")] }, { show: ["supervised", granted()], commands: "supervised", hook: "supervised" }],
    ["the thread's own stricter grant at the same time before its own wider grant: the stricter counts, also with T3 down", { threads: "unreadable", grants: [grant("supervised"), grant("full")] }, { show: ["supervised", granted()], commands: "supervised", hook: "supervised" }],
    ["a lane's newest answer recorded after a parent's newer grant: the lane's newest answer counts, never its older Full", { threads: [thread("conductor"), thread("thread-1", "conductor")], grants: [grant("full", "thread-1", "thread-1", "2026-10-25T01:00:00.000Z"), grant("supervised", "conductor", "conductor", "2026-10-25T03:00:00.000Z"), grant("supervised", "thread-1", "thread-1", "2026-10-25T02:00:00.000Z")] }, { show: ["supervised", granted()], commands: "supervised", hook: "supervised" }],
    ["a lane's Supervised answers with a parent's newer Full between them: the lane stays Supervised, also with T3 down", { threads: "unreadable", grants: [grant("supervised"), grant("full", "conductor", "conductor", "2026-10-25T10:00:00.000Z"), grant("supervised", "thread-1", "thread-1", "2026-10-25T09:00:00.000Z")] }, { show: ["supervised", granted()], commands: "supervised", hook: "supervised" }],
    ["an unread ledger gives no mode", { ...heard("full"), ledger: "unreadable" }, { show: noLedger, commands: noLedger, hook: unreadText("example/product") }],
    ["unread T3 with the thread's own full grant: all three count it", { threads: "unreadable", cards: "unreadable", grants: [grant("full")] }, { show: ["full", granted()], commands: "full", hook: hookStops(noLineage("T3 is down")) }],
    ["unread T3 without a grant gives no mode", { threads: "unreadable" }, { show: noLineage("T3 is down"), commands: noLineage("T3 is down"), hook: hookStops(noLineage("T3 is down")) }],
    ["the thread words fail to read while the lineage reads: all three count the full grant", { grants: [grant("full")], cards: "unreadable" }, { show: ["full", granted()], commands: "full", hook: "full" }],
    ["HEDGE_SETTINGS unset: show and the commands refuse to run, the hook reads the applied settings and the ledger", { session: "unset", applied: auto, ...heard("full") }, { show: launcherOnly, commands: launcherOnly, hook: "full" }],
    ["no applied settings file, with the thread's own heard full grant", { applied: "never", ...heard("full") }, { show: ["full", granted()], commands: "full", hook: "full" }],
    ["no thread id and no grant, with every mode setting at full", { session: everyFull, thread: null }, { show: ["supervised", noGrant], commands: "supervised", hook: "supervised" }],
  ])("%s", async (_name, given, expected) => {
    expect(await threePlaces(given)).toEqual(expected);
  });
});

const later = "2026-10-26T08:00:00.000Z";
const repoGrant = (mode: Mode, repo: string, when = at): RepoGrant => ({ type: "mode", mode, repo, words: `2026-10-25 "mode ${mode}"`, thread: "conductor", message: `r-${mode}-${repo}-${when}`, machine: "box", at: when });
const forRepo = (scope: string, when = at) => `the repository grant for ${scope} of ${when.slice(0, 10)} in thread conductor`;
const noThread = "An agent decision needs this lane's T3 thread: T3CODE_THREAD_ID is unset, so Hedge cannot tell whose mode lets the agent decide. Run it in the lane's T3 thread";

const slackSelf = "Slack started this thread";
const slackFrom = (thread: string) => `Slack started thread ${thread}, which started this thread`;
const mergeCard = (from: string) => `approval: ${from}, so each merge waits on the user's merge card, also in mode full`;
const noLineageCard = `approval: hedge cannot tell whether Slack started this thread, as ${noLineage("T3 is down")}`;
const slackLane = [thread("conductor"), thread("thread-1", "conductor")];

async function showText({ pr, threads, words }: At) {
  const printed: string[] = [];
  try { await modeCommand(["show"], { home: pr.home, cwd: pr.repository, env: pr.env, print: (text) => printed.push(text), threads, threadWords: words }); }
  catch (error) { return (error as Error).message; }
  const [first, from, , label, ...rest] = printed.join("\n").split("\n");
  return [`${first} ${label}`, from!.replace(/^from: /, ""), ...rest];
}

async function slackPlaces(given: Machine) {
  const at = await machine(given, [product]);
  const hook = await hookReads(at);
  return { show: await showText(at), commands: await commandsRead(at), hook };
}

const shown = (mode: Mode, from: string, ...rest: string[]) => [`Mode: ${mode[0]!.toUpperCase()}${mode.slice(1)} label: mode:${mode}`, from, ...rest];

describe("a thread that Slack started, and each thread it started, run in mode auto at most until the user's answer", () => {
  test.each<[string, Machine, { show: string | string[]; commands: string; hook: string }]>([
    ["over a full grant for its repository", { slackStarted: ["thread-1"], events: [repoGrant("full", "example/product")] }, { show: shown("auto", slackSelf, mergeCard(slackSelf)), commands: "auto", hook: "auto" }],
    ["a supervised grant for its repository stays supervised", { slackStarted: ["thread-1"], events: [repoGrant("supervised", "example/product")] }, { show: shown("supervised", forRepo("example/product"), mergeCard(slackSelf)), commands: "supervised", hook: "supervised" }],
    ["an auto grant for its repository keeps its own source", { slackStarted: ["thread-1"], events: [repoGrant("auto", "example/product")] }, { show: shown("auto", forRepo("example/product"), mergeCard(slackSelf)), commands: "auto", hook: "auto" }],
    ["without any grant it stays supervised, so a forged start raises nothing", { slackStarted: ["thread-1"] }, { show: shown("supervised", "no grant for this thread or its repository", mergeCard(slackSelf)), commands: "supervised", hook: "supervised" }],
    ["a lane it started stays supervised without any grant", { slackStarted: ["conductor"], threads: slackLane }, { show: shown("supervised", "no grant for this thread or its repository", mergeCard(slackFrom("conductor"))), commands: "supervised", hook: "supervised" }],
    ["over a full grant for its repository, also while T3 is down", { slackStarted: ["thread-1"], threads: "unreadable", events: [repoGrant("full", "example/product")] }, { show: shown("auto", slackSelf, mergeCard(slackSelf)), commands: "auto", hook: "auto" }],
    ["a lane it started, over a full grant for the repository", { slackStarted: ["conductor"], threads: slackLane, events: [repoGrant("full", "example/product")] }, { show: shown("auto", slackFrom("conductor"), mergeCard(slackFrom("conductor"))), commands: "auto", hook: "auto" }],
    ["its own full answer counts", { slackStarted: ["thread-1"], ...heard("full") }, { show: shown("full", granted(), mergeCard(slackSelf)), commands: "full", hook: "card" }],
    ["its own full answer counts while T3 is down", { slackStarted: ["thread-1"], threads: "unreadable", cards: "unreadable", grants: [grant("full")] }, { show: shown("full", granted(), mergeCard(slackSelf)), commands: "full", hook: "card" }],
    ["its own supervised answer counts over a full grant for the repository", { slackStarted: ["thread-1"], grants: [grant("supervised")], events: [repoGrant("full", "example/product")] }, { show: shown("supervised", granted(), mergeCard(slackSelf)), commands: "supervised", hook: "supervised" }],
    ["a lane inherits its full answer", { slackStarted: ["conductor"], threads: slackLane, ...heard("full", "conductor") }, { show: shown("full", "inherited from thread conductor, granted 2026-10-25 in thread conductor", mergeCard(slackFrom("conductor"))), commands: "full", hook: "card" }],
    ["a lane's own full answer counts while T3 is down, and show says it cannot tell the origin", { slackStarted: ["conductor"], threads: "unreadable", grants: [grant("full")] }, { show: shown("full", granted(), noLineageCard), commands: "full", hook: hookStops(noLineage("T3 is down")) }],
    ["a lane without a grant gives no mode while T3 is down", { slackStarted: ["conductor"], threads: "unreadable", events: [repoGrant("full", "example/product")] }, { show: noLineage("T3 is down"), commands: noLineage("T3 is down"), hook: hookStops(noLineage("T3 is down")) }],
    ["a thread the user started keeps the repository grant while Slack started another thread", { slackStarted: ["other"], events: [repoGrant("full", "example/product")] }, { show: shown("full", forRepo("example/product")), commands: "full", hook: "full" }],
  ])("%s", async (_name, given, expected) => {
    expect(await slackPlaces(given)).toEqual(expected);
  });

  test("set records the user's full or supervised answer for it and for a lane it started, and reminds of the merge card", async () => {
    const at = await machine({ slackStarted: ["conductor"], threads: slackLane, cards: [card("full", "conductor"), card("supervised", "thread-1", "conductor", later)] });
    const printed: string[] = [];
    const set = (mode: Mode, ...args: string[]) => modeCommand(["set", mode, ...args], { home: at.pr.home, cwd: at.pr.repository, env: at.pr.env, print: (text) => printed.push(text), threads: at.threads, threadWords: at.words });
    expect(await set("full", "--thread", "conductor", "--words", '2026-10-25 "mode full"')).toBe(0);
    expect(await set("supervised", "--thread", "conductor", "--for", "thread-1", "--words", '2026-10-26 "mode supervised"')).toBe(0);
    expect(printed).toEqual([
      `Mode: Full for thread conductor\nlabel: mode:full. Put it on the thread's tracking issue in place of the other mode labels.\n${mergeCard(slackSelf)}`,
      `Mode: Supervised for thread thread-1\nlabel: mode:supervised. Put it on the thread's tracking issue in place of the other mode labels.\n${mergeCard(slackFrom("conductor"))}`,
    ]);
    expect(await showText(at)).toEqual(shown("supervised", "granted 2026-10-26 in thread conductor", mergeCard(slackFrom("conductor"))));
  });
});

describe("a repository grant gives the same mode in show, the commands and the hook", () => {
  test.each<[string, Machine, { show: string[]; commands: string; hook: string }]>([
    ["a grant for the repository counts", { events: [repoGrant("full", "example/product")] }, { show: ["full", forRepo("example/product")], commands: "full", hook: "full" }],
    ["a grant for the owner's repositories counts", { events: [repoGrant("auto", "example/*")] }, { show: ["auto", forRepo("example/*")], commands: "auto", hook: "auto" }],
    ["a grant for every repository counts", { events: [repoGrant("auto", "*")] }, { show: ["auto", forRepo("*")], commands: "auto", hook: "auto" }],
    ["a grant for another repository or owner gives none", { events: [repoGrant("full", "example/other"), repoGrant("full", "other/*")] }, { show: ["supervised", noGrant], commands: "supervised", hook: "supervised" }],
    ["a wider scope gives no authority over the repository's own grant, even when newer", { events: [repoGrant("supervised", "example/product"), repoGrant("full", "example/*", later), repoGrant("full", "*", later)] }, { show: ["supervised", forRepo("example/product")], commands: "supervised", hook: "supervised" }],
    ["two grants for the scope at the same time give the stricter one, Supervised appended first", { events: [repoGrant("supervised", "example/product"), repoGrant("full", "example/product")] }, { show: ["supervised", forRepo("example/product")], commands: "supervised", hook: "supervised" }],
    ["two grants for the scope at the same time give the stricter one, Full appended first", { events: [repoGrant("full", "example/product"), repoGrant("supervised", "example/product")] }, { show: ["supervised", forRepo("example/product")], commands: "supervised", hook: "supervised" }],
    ["an older grant for the same scope gives no authority under a newer one", { events: [repoGrant("full", "example/product"), repoGrant("supervised", "example/product", later)] }, { show: ["supervised", forRepo("example/product", later)], commands: "supervised", hook: "supervised" }],
    ["the thread's own grant comes before the repository's", { grants: [grant("auto")], events: [repoGrant("full", "example/product", later)] }, { show: ["auto", granted()], commands: "auto", hook: "auto" }],
    ["without a thread id, the repository's grant counts and an agent decides nothing", { thread: null, events: [repoGrant("auto", "example/product")] }, { show: ["auto", forRepo("example/product")], commands: `auto | ${noThread}`, hook: "auto" }],
  ])("%s", async (_name, given, expected) => {
    expect((await threePlaces(given))).toEqual(expected);
  });

  test("show names the repository it answered for", async () => {
    const at = await machine({ events: [repoGrant("full", "other/*")] });
    const printed: string[] = [];
    await modeCommand(["show", "--repo", "other/tools"], { home: at.pr.home, cwd: at.pr.repository, env: at.pr.env, print: (text) => printed.push(text), threads: at.threads, threadWords: at.words });
    expect(printed).toEqual([`Mode: Full\nfrom: ${forRepo("other/*")}\nrepository: other/tools\nlabel: mode:full`]);
  });
});

describe("the repository grants a machine holds, with every mode setting at full or at supervised", () => {
  const recorded = [repoGrant("auto", "*"), repoGrant("full", "robin/*"), repoGrant("full", "PostHog/hedge"), repoGrant("full", "example/notes"), repoGrant("full", "example/engine"), repoGrant("full", "example/packs")];
  const engine: Target = { repository: "posthog/hedge", pr: 9 };
  const app: Target = { repository: "posthog/posthog", pr: 8 };
  const everySupervised = { "pull-requests.mode": "supervised", "pull-requests.repoModes": "posthog/hedge=supervised", "pull-requests.autonomy": "ask", "pull-requests.threadMode": "supervised" };
  test.each<[string, Record<string, unknown>]>([["at full", everyFull], ["at supervised", everySupervised]])("settings %s: the named repository runs in mode full, and a repository without a narrower grant takes auto from *", async (_name, session) => {
    for (const [target, expected] of [[engine, { show: ["full", forRepo("posthog/hedge")], commands: "full", hook: "full" }], [app, { show: ["auto", forRepo("*")], commands: "auto", hook: "auto" }], [tools, { show: ["auto", forRepo("*")], commands: "auto", hook: "auto" }]] satisfies [Target, { show: string[]; commands: string; hook: string }][]) {
      expect([target.repository, await threePlaces({ session, applied: session, events: recorded, passes: [target] }, target)]).toEqual([target.repository, expected]);
    }
  });
});

describe("the merge hook resolves a mode for each repository of one call", () => {
  const both = `${merge(product)} && ${merge(tools)}`;
  const holding = (productMode: Mode, toolsMode: Mode) => ({ events: [repoGrant(productMode, product.repository), repoGrant(toolsMode, tools.repository)], passes: [product, tools] });

  test("one call over two repositories with different grants, each with an onEnd pass, counts each pass by its own repository's mode", async () => {
    const at = await machine(holding("supervised", "full"));
    expect(await hookSays(at, both)).toBe(missingAt(product, at.head));
  });

  test("the repository in mode auto holds its gap while the one in mode full merges its own", async () => {
    const at = await machine(holding("full", "auto"));
    expect(await hookSays(at, both)).toBe(heldAt(tools, at.head));
  });

  test("two repositories in mode auto each hold their gap, in the order the call names them", async () => {
    const at = await machine(holding("auto", "auto"));
    expect(await hookSays(at, `${merge(tools)} && ${merge(product)}`)).toBe(heldText(`${layer(tools, at.head)} (🤖 d-agent-7 for live-run); ${layer(product, at.head)} (🤖 d-agent-42 for live-run)`));
  });

  test("a missing pass in one repository wins over a held gap in the other", async () => {
    const at = await machine(holding("supervised", "auto"));
    expect(await hookSays(at, both)).toBe(missingAt(product, at.head));
  });

  test("the thread's own heard full grant covers both repositories over their grants", async () => {
    const at = await machine({ ...holding("supervised", "supervised"), ...heard("full") });
    expect(await hookSays(at, both)).toBeUndefined();
  });
});

describe("an unread decision ledger in the merge hook", () => {
  test("on the target path, the unread ledger refuses the merge", async () => {
    expect(await hookSays(await machine({ ledger: "unreadable" }))).toBe(unreadText("example/product"));
  });

  test("on the exempt path, the unread ledger refuses the merge", async () => {
    const at = await machine({ session: { "guards.merge-gate-exempt": "example/*" }, ledger: "unreadable" });
    expect(await hookSays(at)).toBe(unreadText("example/product"));
  });

  test("on the target path, mode supervised holds a gap an agent accepted in mode auto", async () => {
    const place = await machine({ passes: [], events: [agentGap(product)] });
    appendFileSync(ledgerPath(place.pr.home), `${JSON.stringify({ type: "gate", engineVersion: "gate-v1", base: "main", repository: product.repository, pr: product.pr, commit: place.head, passed: true, machine: "box", at, agentGaps: ["d-agent-42"], seenGaps: ["d-agent-42"] })}\n`);
    expect(await hookSays(place)).toBe(heldAt(product, place.head));
  });
});

describe("the proof and decision commands read the grant once a run, at the first call that needs a mode, and the repository grant at each call", () => {
  const later = "2026-10-25T09:00:00.000Z";
  const grantLater = ({ pr }: At, mode: Mode) => appendFileSync(ledgerPath(pr.home), `${JSON.stringify(grant(mode, "thread-1", "thread-1", later))}\n`);

  test("each run of the proof and decision entry files reads the grant once: it inherits the parent's full grant through T3, keeps it when an own supervised grant lands after that read, takes one that landed before it, and the next run takes the new grant", async () => {
    const at = await machine(heard("full", "thread-0"), [product]);
    const stub = await startT3Stub({ shell: { projects: [], threads: [thread("thread-0"), thread("thread-1", "thread-0")] }, turnItems: { "thread-1": [] } });
    try {
      mkdirSync(join(at.pr.home, ".t3/userdata"), { recursive: true });
      copyFileSync(join(stub.home, ".t3/userdata/server-runtime.json"), join(at.pr.home, ".t3/userdata/server-runtime.json"));
      const ledger = ledgerPath(at.pr.home);
      const landing = join(at.pr.home, "landing");
      mkdirSync(landing);
      const landed = join(landing, "landed");
      writeFileSync(join(landing, "grant.jsonl"), `${JSON.stringify(grant("supervised", "thread-1", "thread-1", later))}\n`);
      writeFileSync(join(landing, "gh"), `#!/bin/sh\n[ -f "${landed}" ] || { cat "${join(landing, "grant.jsonl")}" >> "${ledger}"; : > "${landed}"; }\nexec "${join(at.pr.env.PATH!.split(":")[0]!, "gh")}" "$@"\n`, { mode: 0o755 });
      const entry = async (path: string, file: string, ...args: string[]) => {
        const child = Bun.spawn([process.execPath, join(import.meta.dir, "../commands", file), ...args], { cwd: at.pr.repository, env: { ...at.pr.env, HOME: at.pr.home, PATH: path }, stdout: "pipe", stderr: "pipe" });
        const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        return code === 0 ? stdout.trim().split("\n").at(-1) : stderr.trim().replace(/^hedge: /, "");
      };
      const named = ["--repo", product.repository, "--pr", String(product.pr)];
      const calls: [string, ...string[]][] = [
        ["proof.ts", "review-start", ...named, "--scope", "fixes", "--base", at.lastRound],
        ["proof.ts", "gap", ...named, "--kind", "prod-shape", "--reason", reason],
        ["decision.ts", "record", "--mark", "🤖", "--class", "proof-gap", "--kind", "prod-shape", "--pr", "example/product#42", "--question", gapQuestion(product), "--answer", "Accept the gap", "--rejected", "Keep the gap open", "--reason", "The change reads no stored rows"],
      ];
      const run = async (path: string, [file, ...args]: [string, ...string[]]) => {
        const before = readFileSync(ledger, "utf8");
        rmSync(landed, { force: true });
        const raw = await entry(path, file, ...args);
        const answer = args[0] === "review-start" && raw ? ceilingMode(raw) ?? raw : raw;
        const recorded = await recordedIn(at.pr.home, product);
        const grantLanded = existsSync(landed);
        writeFileSync(ledger, before);
        return file === "decision.ts" ? { grantLanded, recorded } : { grantLanded, answer };
      };
      const runs = async (path: string) => {
        const answers = [];
        for (const call of calls) answers.push(await run(path, call));
        return answers;
      };
      expect(await runs(at.pr.env.PATH!)).toEqual([{ grantLanded: false, answer: "full" }, { grantLanded: false, answer: decideGap(product) }, { grantLanded: false, recorded: "recorded" }]);
      expect(await runs(`${landing}:${at.pr.env.PATH}`)).toEqual([{ grantLanded: true, answer: "supervised" }, { grantLanded: true, answer: decideGap(product) }, { grantLanded: true, recorded: "recorded" }]);
      appendFileSync(ledger, readFileSync(join(landing, "grant.jsonl")));
      expect(await runs(at.pr.env.PATH!)).toEqual([{ grantLanded: false, answer: "supervised" }, { grantLanded: false, answer: askGap(product) }, { grantLanded: false, recorded: "exit 0 without an accepted gap in the ledger" }]);
    } finally { await stub.stop(); }
  });

  test("without a thread grant, one startup reads each call's repository grant", async () => {
    const at = await machine({ events: [repoGrant("full", tools.repository)] }, [product, tools]);
    expect(await commandsRead(at, product)).toBe("supervised");
    expect(await commandsRead(at, tools)).toBe("full");
  });

  test("one agent decision over two repositories refuses for the one without a grant, even after the other's full grant", async () => {
    const at = await machine({ events: [repoGrant("full", tools.repository)] });
    const both = (first: Target, second: Target) => at.pr.decide("record", "--mark", "🤖", "--class", "design", "--pr", `${first.repository}#${first.pr}`, "--pr", `${second.repository}#${second.pr}`, "--question", "One call for both?", "--answer", "Yes", "--rejected", "No", "--reason", "Same change").then(({ output }) => output, (error: Error) => error.message);
    expect(await both(tools, product)).toBe(supervisedRefused(product));
    expect(await both(product, tools)).toBe(supervisedRefused(product));
  });

  test("with a thread grant, the startup grant wins over each call's repository grant", async () => {
    const at = await machine({ events: [repoGrant("full", tools.repository)], ...heard("auto") }, [tools]);
    expect(await commandsRead(at, tools)).toBe("auto");
  });
});

describe("the repository each place resolves the grant for", () => {
  test("a PR in another repository than the checkout's origin: show answers for the checkout unless --repo names it, the commands and the hook for the PR's", async () => {
    const given: Machine = { events: [repoGrant("full", tools.repository)], passes: [tools] };
    const at = await machine(given);
    expect(await showReads(at)).toEqual(["supervised", noGrant]);
    expect((await threePlaces(given, tools))).toEqual({ show: ["full", forRepo(tools.repository)], commands: "full", hook: "full" });
  });

  test("with no repository known, show gives no repository grant, not even a full * grant", async () => {
    const at = await machine({ events: [repoGrant("full", "*"), repoGrant("full", product.repository)] });
    expect(await showReads(at)).toEqual(["full", forRepo(product.repository)]);
    const printed: string[] = [];
    await modeCommand(["show"], { home: at.pr.home, cwd: at.pr.home, env: at.pr.env, print: (text) => printed.push(text), threads: at.threads, threadWords: at.words });
    expect(printed).toEqual([`Mode: Supervised\nfrom: ${noGrant}\nrepository: unknown\nlabel: mode:supervised`]);
  });
});
