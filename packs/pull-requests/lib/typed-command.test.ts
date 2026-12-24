import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mergeGate, type Where } from "../../guards/hooks/merge-gate.ts";
import { recordSlackStart } from "../../base/lib/slack-started.ts";
import { readThreadWords, type TurnItem } from "../../../src/integrations/t3/index.ts";
import { startT3Stub } from "../../../src/integrations/t3/testing.ts";
import { asksRound } from "./decision-cli.ts";
import { ledgerPath, type Decision, type LedgerEvent } from "./decision-ledger.ts";
import { githubGateIO, type Pull } from "./merge-card-question.ts";
import { modeCommand } from "./mode-cli.ts";
import { checkout, cleanFixtures, inMode, ledgerDecisions, type Checkout } from "./proof-testing.ts";
import { onlyPrShown, typedMerge, typedMode } from "./typed-command.ts";

afterEach(cleanFixtures);

const ref = "example/product#42";
const url = "https://github.com/example/product/pull/42";
const head = "a".repeat(40);
const nextHead = "b".repeat(40);
type Item = TurnItem["item"];
const at = (minute: number) => new Date(Date.UTC(2026, 9, 25, 10, minute)).toISOString();
const said = (text: string, minute = 1, fields: Partial<Item> = {}): TurnItem => ({ visibility: "local", item: { type: "assistant_message", text, startedAt: at(minute), completedAt: at(minute), updatedAt: at(minute), ...fields } });
const typed = (text: string, fields: Partial<Item> = {}, minute = 5, visibility = "local"): TurnItem => ({
  visibility, item: { id: `item-${minute}`, messageId: `m-${minute}`, type: "user_message", createdBy: "user", creationSource: "web", inputIntent: "turn_start", text, attachments: [], startedAt: at(minute), updatedAt: at(minute), ...fields },
});
const thread = { id: "mcp:thread-1" };

// Hedge's own T3 reader over a T3-shaped thread, as both commands read it.
function hear(pr: Checkout, items: TurnItem[], projection: object = thread) {
  const client = {
    getShell: async () => ({ projects: [], threads: [thread] }), call: async () => ({ projects: [], threads: [] }),
    get: async () => ({ projection: { visibleTurnItems: items, thread: projection }, historyCursor: null, hasMoreHistory: false }),
  };
  const state = join(pr.home, "state.sqlite");
  const db = new Database(state); db.run("create table if not exists orchestration_events (sequence integer, aggregate_kind text, stream_id text, event_type text, command_id text, payload_json text)"); db.close();
  pr.reader.words = () => readThreadWords(client as never, "thread-1", state, false, asksRound);
}

const settle = (run: Promise<unknown>) => run.then(() => "ok", (error: Error) => error.message);
const quote = (text: string) => `2026-10-25 "${text}"`;
const recordMerge = (pr: Checkout, words: string, ...more: string[]) => settle(pr.decide("record", "--mark", "👤", "--class", "merge", ...more.includes("--pr") ? [] : ["--pr", ref], "--words", quote(words), ...more));
const setMode = (pr: Checkout, mode: string, words: string, ...more: string[]) => settle(modeCommand(["set", mode, "--thread", "thread-1", "--words", quote(words), ...more], { home: pr.home, cwd: pr.repository, env: pr.env, print: () => {}, threads: () => pr.t3.threads(), threadWords: pr.reader.words }));
async function shownMode(pr: Checkout, of = "thread-1") {
  const lines: string[] = [];
  await modeCommand(["show", "--thread", of], { home: pr.home, cwd: pr.repository, env: pr.env, print: (text) => lines.push(text), threads: () => pr.t3.threads() });
  return lines[0]!.split("\n")[0];
}

const append = (pr: Checkout, event: LedgerEvent) => { mkdirSync(dirname(ledgerPath(pr.home)), { recursive: true }); appendFileSync(ledgerPath(pr.home), `${JSON.stringify(event)}\n`); };
const passAt = (pr: Checkout, commit: string, more: object = {}) => append(pr, { type: "gate", engineVersion: "gate-v1", repository: "example/product", pr: 42, commit, base: "main", passed: true, machine: "box", at: at(30), ...more });
const decided = (pr: Checkout, decision: Partial<Decision> & Pick<Decision, "id" | "at">) => append(pr, { type: "decide", decision: { class: "merge", mark: "👤", question: "q", answer: "a", scope: { prs: [ref] }, where: { thread: "thread-1", machine: "box" }, ...decision } });

async function supervised() {
  const pr = await checkout(); inMode(pr, "supervised"); passAt(pr, head);
  return pr;
}

type Github = { head?: string; pull?: Partial<Pull>; closed?: string; thread?: string; number?: number };
// The real merge hook on gh pr merge; only GitHub's answers are given. Undefined means that the merge goes out.
async function merging(pr: Checkout, { head: current = head, pull = {}, closed, thread: from = "thread-1", number = 42 }: Github = {}) {
  const where: Where = {
    home: pr.home, env: { HEDGE_SETTINGS: pr.env.HEDGE_SETTINGS!, T3CODE_THREAD_ID: from }, threads: () => pr.t3.threads(),
    github: {
      pull: async () => ({ head: current, base: "main", defaultBranch: "main", open: true, author: "robin", createdAt: at(0), ...pull }), pullFor: async () => undefined,
      closedAt: async () => closed === undefined ? undefined : Date.parse(closed), login: async () => "robin",
    },
    intent: { readText: () => undefined, checkoutRepo: () => "example/product", aliases: () => ({}) },
  };
  return (await mergeGate({ tool_name: "Bash", tool_input: { command: `gh pr merge ${number} --repo example/product --squash --match-head-commit ${current}` }, cwd: "/" }, where))?.hookSpecificOutput.permissionDecisionReason;
}

const strangers: [string, TurnItem[], object?][] = [["agent", { createdBy: "agent", creationSource: "mcp" }], ["relay", { creationSource: "server" }], ["scheduled task", { scheduledTaskId: "task-1" }], ["relayed card answer", { messageId: "async-answer:r-1" }], ["attachment", { attachments: [{ type: "file", name: "plan.md" }] }], ["attached context", { context: { records: [] } }]]
  .map(([label, fields]) => [label as string, [typed("§", fields as Partial<Item>)]]);
strangers.push(["delegated or inherited item", [typed("§", {}, 5, "inherited")]], ["thread moved from another machine", [typed("§")], { ...thread, linkOrigin: { sessionId: "s" } }]);
const saying = (items: TurnItem[], text: string) => items.map((turn) => ({ ...turn, item: { ...turn.item, text } }));

test("a mode switch is the whole message in the listed forms, and nothing else", () => {
  for (const mode of ["supervised", "auto", "full"] as const) {
    for (const text of [`mode ${mode}`, `${mode} mode`, `$mode-${mode}`, `/mode-${mode}`, `Mode ${mode}.`, `please switch to mode ${mode}`, `switch to ${mode} mode, please.`, ` mode  ${mode}\n`]) expect([text, typedMode(text)]).toEqual([text, mode]);
  }
  for (const text of ["mode full?", "mode full!", "don't mode full", "not mode full", "never switch to mode full", '"mode full"', "`mode full`", "> mode full", "mode full\n> mode auto", "mode full and merge", "what does mode full do", "full", "yes", "mode full (Recommended)", "hedge mode set full", "mоde full", "$mode-full fix the bug"]) expect([text, typedMode(text)]).toEqual([text, undefined]);
});

test("a merge command is the whole message in the listed forms, and nothing else", () => {
  const pr = { repository: "example/product", pr: 42 };
  for (const text of ["merge", "Merge it.", "ship it", "please merge", "ship it please"]) expect([text, typedMerge(text)]).toEqual([text, []]);
  for (const text of [`merge ${ref}`, `ship ${ref}.`, `merge ${url}`, `please merge ${url}.`, `merge [${ref}](${url})`]) expect([text, typedMerge(text)]).toEqual([text, [pr]]);
  for (const text of [`merge #12, ${ref}, and #13`, `merge #12 and ${url} #13`, `merge #12,[${ref}](${url}),#13.`]) expect([text, typedMerge(text)]).toEqual([text, [{ pr: 12 }, pr, { pr: 13 }]]);
  for (const text of [
    "merge?", "merge #12?", "don't merge", "do not merge #12", "merge #12 not #13", "merge #12 but wait for CI", "merge #12 when green", '"merge #12"', "`merge #12`", "> merge #12", "merge main", "merge 12", "merge product#12", "merge #012",
    "ship", "yes", "ok", "go ahead", "merge what's ready", "merge both", "gh pr merge 12", `${url}`, ref, `merge [example/product#13](${url})`, `merge [other/product#42](${url})`, `merge ${url}/files`, "merge https://example.com/example/product/pull/42", "merge #12 or #13", "merge it?\nno",
  ]) expect([text, typedMerge(text)]).toEqual([text, undefined]);
});

test("a message shows one PR only when a visible name is the only one, also among link targets", () => {
  const shown = (text: string) => onlyPrShown(text, "example/product") ?? "none";
  for (const text of [`${ref} is ready.`, `[${ref}](${url}) is green. ${url}`, "**#42** passed its gate.", `Ready: [PR #42](${url}).`, `Merge [${ref}](${url}) at ${head}?`]) expect([text, shown(text)]).toEqual([text, ref]);
  for (const text of [
    "Everything is green.", "#42 and #43 are ready.", `${ref} closes #9.`, `[the fix](${url}) is ready.`, `${ref} is ready <!-- draft -->`, `[#42](https://github.com/other/product/pull/42) is ready.`, `${ref} is ready, PR 43 is not.`, "product#42 is ready.",
    `${ref} is ready[^1]`, `![${ref}](x.png)`, `[a]: ${url}`, "other/x\\#42 is ready.", "&#35;42 is ready", `[${ref}](https://github.com/example/product/pull/43)`,
  ]) expect([text, shown(text)]).toEqual([text, "none"]);
  expect(onlyPrShown("#42 is ready.", undefined)).toBeUndefined();
});

test("a typed switch sets the mode of its thread and the lanes it started, in each form, without a card", async () => {
  for (const [text, mode] of [["mode full", "full"], ["$mode-full", "full"], ["please switch to auto mode.", "auto"], ["/mode-supervised", "supervised"]] as const) {
    const pr = await checkout();
    pr.t3.threads = async () => [thread, { id: "lane", lineage: { parentThreadId: thread.id } }].map((one) => ({ title: "t", projectId: "p", status: "idle", ...one }));
    hear(pr, [typed(text)]);
    expect([text, await setMode(pr, mode, text)]).toEqual([text, "ok"]);
    const line = `Mode: ${mode[0]!.toUpperCase()}${mode.slice(1)}`;
    expect([await shownMode(pr), await shownMode(pr, "lane")]).toEqual([line, line]);
  }
});

test("no agent, relay, scheduled, delegated, inherited, moved or attached text switches a mode", async () => {
  const pr = await checkout();
  for (const [label, items, projection] of strangers) {
    hear(pr, saying(items, "mode full"), projection);
    expect([label, await setMode(pr, "full", "mode full")]).not.toEqual([label, "ok"]);
  }
  expect(await shownMode(pr)).toBe("Mode: Supervised");
});

test("a quoted, negated or asked switch, another mode, --for and --repo switch nothing, and the refusal names the card", async () => {
  const pr = await checkout();
  for (const text of ["`mode full`", "don't use mode full", "mode full?"]) {
    hear(pr, [typed(text)]);
    expect(await setMode(pr, "full", text)).toContain('ask them with your question tool: "Which mode should thread thread-1 run in?"');
  }
  hear(pr, [typed('"mode full"')]);
  expect(await setMode(pr, "full", "mode full")).toContain("only when the whole message is the switch");
  hear(pr, [typed("mode full")]);
  expect(await setMode(pr, "auto", "mode full")).toContain('not "mode auto"');
  expect(await setMode(pr, "full", "mode full", "--for", "thread-1")).toContain("never with --for or --repo");
  expect(await setMode(pr, "full", "mode full", "--repo", "example/product")).toContain("never with --for or --repo");
  expect(await shownMode(pr)).toBe("Mode: Supervised");
});

test("an older switch gives way to a later message and to a newer grant, and a later merge command leaves it", async () => {
  const pr = await checkout();
  for (const later of ["wait, ask me first", "mode supervised"]) {
    hear(pr, [typed("mode full"), typed(later, {}, 6)]);
    expect(await setMode(pr, "full", "mode full")).toContain(`The user typed "${later}" after "mode full"`);
  }
  append(pr, { type: "mode", mode: "supervised", for: "thread-1", words: quote("mode supervised"), thread: "thread-1", message: "card:0", machine: "box", at: at(20) });
  hear(pr, [typed("mode full"), typed("merge", {}, 6)]);
  expect(await setMode(pr, "full", "mode full")).toContain("newer than this one");
  hear(pr, [typed("mode full", {}, 25), typed("merge", {}, 26)]);
  expect(await setMode(pr, "full", "mode full")).toBe("ok");
});

test("a thread that Slack started, or one Hedge cannot rule out, counts no typed command", async () => {
  const pr = await supervised();
  hear(pr, [typed(`merge ${ref}`)]);
  pr.t3.threads = async () => { throw new Error("T3 is down"); };
  expect(await recordMerge(pr, `merge ${ref}`)).toContain("cannot tell whether Slack started");
  pr.t3.threads = async () => [{ ...thread, title: "t", projectId: "p", status: "idle" }];
  expect(await recordMerge(pr, `merge ${ref}`)).toBe("ok");
  await recordSlackStart(pr.home, "thread-1");
  expect(await merging(pr)).toContain("Slack started this thread");
  hear(pr, [typed("mode full", {}, 7)]);
  expect(await setMode(pr, "full", "mode full")).toContain("Slack started thread thread-1");
  hear(pr, [typed(`merge ${ref}`, {}, 8)]);
  expect(await recordMerge(pr, `merge ${ref}`)).toContain("Slack started thread thread-1");
});

test("typed merge #n in a supervised thread is recorded and the real hook lets the merge through, also at a later head once its gate passed; with no typed word it refuses and names the command", async () => {
  const pr = await supervised();
  const refusal = await merging(pr);
  expect(refusal).toContain(`needs the person who runs this machine's word`);
  expect(refusal).toContain(`\`hedge decision record --mark 👤 --class merge --pr ${ref} --words '<date> "<their whole message>"'\`, then merge, and ask no card.`);
  hear(pr, [typed("merge #42")]);
  expect(await merging(pr)).toBeDefined();
  expect(await recordMerge(pr, "merge #42")).toBe("ok");
  expect(ledgerDecisions(pr).at(-1)).toMatchObject({ class: "merge", mark: "👤", answer: quote("merge #42"), scope: { prs: [ref] }, where: { thread: "mcp:thread-1", message: "m-5", typed: true } });
  expect(await merging(pr)).toBeUndefined();
  expect(await merging(pr, { head: nextHead })).toContain("`hedge proof gate` has not passed at the head");
  passAt(pr, nextHead);
  expect(await merging(pr, { head: nextHead })).toBeUndefined();
  pr.t3.threads = async () => [thread, { id: "mcp:thread-2" }].map((one) => ({ title: "t", projectId: "p", status: "idle", ...one }));
  expect(await merging(pr)).toBeUndefined();
  expect(await merging(pr, { thread: "thread-2" })).toContain("needs the person who runs this machine's word");
});

test("no agent, relay, scheduled, delegated, inherited, moved or attached text is a merge word", async () => {
  const pr = await supervised();
  for (const [label, items, projection] of strangers) {
    hear(pr, saying(items, "merge #42"), projection);
    expect([label, await recordMerge(pr, "merge #42")]).not.toEqual([label, "ok"]);
  }
  expect(ledgerDecisions(pr)).toEqual([]);
});

test("a quoted, negated or asked merge, a loose yes, another PR, an extra condition and a card answer are no typed merge word", async () => {
  const pr = await supervised();
  for (const text of ["`merge #42`", "don't merge #42", "merge #42?", "yes"]) {
    hear(pr, [said(`Merge ${ref} at ${head}?`), typed(text)]);
    expect(await recordMerge(pr, text)).toContain("is a message the user typed, and it is not only a merge command");
  }
  hear(pr, [typed('"merge #42"')]);
  expect(await recordMerge(pr, "merge #42")).toContain("not only a merge command");
  hear(pr, [typed("merge #43")]);
  expect(await recordMerge(pr, "merge #43")).toContain(`names example/product#43, not ${ref}`);
  hear(pr, [typed("merge #42")]);
  expect(await recordMerge(pr, "merge #42", "--condition", `${head}: merge card`)).toContain("takes no --condition");
  pr.reader.words = async () => [{ thread: "mcp:thread-1", id: "r:0", text: "merge #42", answered: "What next?", at: at(5), source: "question" }];
  expect(await recordMerge(pr, "merge #42")).toContain("does not name");
  expect(ledgerDecisions(pr)).toEqual([]);
});

test("a bare merge counts only right after the agent's whole message that names this PR alone, seen before the user typed", async () => {
  const pr = await supervised();
  const ready = said(`${"The gate passed. ".repeat(100)}[${ref}](${url}) is ready.`);
  const refused: [string, TurnItem[]][] = [
    ["no message", [typed("merge")]],
    ["no PR", [said("All green."), typed("merge")]],
    ["another PR", [said("#43 is ready."), typed("merge")]],
    ["two PRs, one past 1000 characters", [said(`${ref} is ready. ${"x ".repeat(600)} So is #43.`), typed("merge")]],
    ["an older message", [ready, said("All green.", 2), typed("merge")]],
    ["the user's own message in between", [ready, typed("and #43?", {}, 3), typed("merge")]],
    ["a relay in between", [ready, typed("#43 is ready", { createdBy: "agent", creationSource: "mcp" }, 3), typed("merge")]],
    ["a card in between", [ready, { visibility: "local", item: { type: "user_input_request", startedAt: at(3) } }, typed("merge")]],
    ["shown text in between", [ready, { visibility: "local", item: { type: "dynamic_tool", toolName: "mcp__t3-code__send_to_user", startedAt: at(3) } }, typed("merge")]],
    ["queued while the agent worked", [ready, typed("merge", { inputIntent: "queued_turn" })]],
    ["promoted from the queue", [ready, typed("merge", { inputIntent: "promoted_queued_to_steer" })]],
    ["no intent", [ready, typed("merge", { inputIntent: undefined })]],
    ["typed before the message ended", [said(`${ref} is ready.`, 1, { completedAt: at(6) }), typed("merge")]],
    ["a message still running", [said(`${ref} is ready.`, 1, { completedAt: null }), typed("merge")]],
  ];
  for (const [label, items] of refused) {
    hear(pr, items);
    expect([label, await recordMerge(pr, "merge")]).toEqual([label, expect.stringContaining("Ask the user which PR to merge")]);
  }
  hear(pr, [ready, typed("merge")]);
  expect(await recordMerge(pr, "merge", "--pr", ref, "--pr", "example/product#43")).toContain("Ask the user which PR to merge");
  expect(await recordMerge(pr, "merge")).toBe("ok");
  expect(await merging(pr)).toBeUndefined();
});

test("a list covers exactly the PRs it names, recorded once, and one message is never spent again", async () => {
  const pr = await supervised(); passAt(pr, head, { pr: 43 });
  const list = "merge #42 and #43";
  hear(pr, [typed(list)]);
  expect(await recordMerge(pr, list)).toContain("record it once, with one --pr for each");
  expect(await recordMerge(pr, list, "--pr", ref, "--pr", "example/product#43", "--pr", "example/product#44")).toContain("names example/product#42, example/product#43, not");
  expect(await recordMerge(pr, list, "--pr", ref, "--pr", "example/product#43")).toBe("ok");
  expect([await merging(pr), await merging(pr, { number: 43 })]).toEqual([undefined, undefined]);
  expect(await merging(pr, { number: 44 })).toBeDefined();
  expect(await recordMerge(pr, list, "--pr", ref, "--pr", "example/product#43")).toContain("already recorded");
});

test("a bare number counts only for the checkout's own repository as Git reads it", async () => {
  const pr = await supervised();
  hear(pr, [typed("merge #42")]);
  await pr.git("remote", "set-url", "origin", "https://github.com/other/product.git");
  expect(await recordMerge(pr, "merge #42")).toContain("names other/product#42, not example/product#42");
  await pr.git("remote", "remove", "origin");
  expect(await recordMerge(pr, "merge #42")).toContain("Git cannot read it here");
});

test("a merge word the user followed with another message before it was recorded is spent; a later command leaves it", async () => {
  const pr = await supervised();
  hear(pr, [typed("merge #42"), typed("hold on, look at this", { attachments: [{ type: "image", name: "a.png" }] }, 6)]);
  expect(await recordMerge(pr, "merge #42")).toContain('typed "hold on, look at this" after "merge #42"');
  hear(pr, [typed("merge #42"), typed("mode supervised", {}, 6)]);
  expect(await recordMerge(pr, "merge #42")).toBe("ok");
});

const spoken = async (text = "merge #42", before: TurnItem[] = []) => {
  const pr = await supervised();
  hear(pr, [...before, typed(text)]);
  expect(await recordMerge(pr, text)).toBe("ok");
  return pr;
};

test("a typed word accepts no gap the agent took, so its merge card stays", async () => {
  const pr = await spoken();
  decided(pr, { id: "d-1a2b3c4d", at: at(10), class: "proof-gap", mark: "🤖", scope: { prs: [ref], kinds: ["live-run"] }, effect: "accept" });
  expect(await merging(pr)).toContain("an agent accepted proof gaps");
});

test("a Keep it open newer than the word holds the merge, and an older one gives way to it", async () => {
  const pr = await spoken();
  decided(pr, { id: "d-old", at: at(2), answer: quote("Keep it open") });
  expect(await merging(pr)).toBeUndefined();
  decided(pr, { id: "d-new", at: at(9), answer: quote("Keep it open"), where: { thread: "thread-1", message: "card:1", machine: "box" } });
  expect(await merging(pr)).toContain('chose "Keep it open"');
});

test("a dream PR keeps its card, and a PR another login opened needs its name in the message", async () => {
  const pr = await spoken();
  expect(await merging(pr, { pull: { branch: "dream/2026-10-25" } })).toContain("is a dream PR");
  expect(await merging(pr, { pull: { author: "renovate[bot]" } })).toBeUndefined();
  const bare = await spoken("ship it", [said(`${ref} is ready.`)]);
  expect(await merging(bare)).toBeUndefined();
  for (const author of ["renovate[bot]", undefined]) expect(await merging(bare, { pull: { author } })).toContain("needs the person who runs this machine's word");
});

test("a word ends when the PR closes, never reaches a PR opened after it, and ends with its void", async () => {
  const pr = await spoken();
  expect(await merging(pr, { closed: at(4) })).toBeUndefined();
  expect(await merging(pr, { closed: at(6) })).toBeDefined();
  for (const createdAt of [at(6), undefined, "unreadable"]) expect(await merging(pr, { pull: { createdAt } })).toBeDefined();
  await pr.decide("void", ledgerDecisions(pr).at(-1)!.id, "--reason", "the user took it back");
  expect(await merging(pr)).toBeDefined();
});

test("a card answer never passes for a typed word, whatever its question says", async () => {
  const pr = await supervised();
  decided(pr, { id: "d-card", at: at(9), question: `The user's typed merge command for ${ref}`, answer: quote("merge #42") });
  expect(await merging(pr)).toBeDefined();
  pr.choose("merge #42", `What is next for ${ref}?`);
  expect(await settle(pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", ref, "--words", quote("merge #42")))).toBe("ok");
  expect(await merging(pr)).toBeDefined();
});

test("the hook reads the PR from the typed message itself, so a row for another PR than the message names merges nothing", async () => {
  const pr = await supervised();
  decided(pr, { id: "d-typed", at: at(9), answer: quote("merge #43"), where: { thread: "thread-1", message: "m-9", machine: "box", typed: true } });
  expect(await merging(pr)).toBeDefined();
});

test("the gate's GitHub reader finds the last close on any page, and refuses when it cannot read one", async () => {
  const page = (events: object[]) => events;
  const pages: Record<string, unknown> = { 1: page([{ event: "closed", created_at: at(1) }, ...Array(99).fill({ event: "labeled", created_at: at(1) })]), 2: page([{ event: "closed", created_at: at(3) }, { event: "reopened", created_at: at(4) }]) };
  const io = (api: (path: string) => Promise<unknown>) => githubGateIO({}, async () => [], api, async () => [], "/nonexistent");
  const seen: string[] = [];
  expect(await io(async (path) => { seen.push(path); return pages[path.split("page=").at(-1)!]; }).closedAt!("example/product", 42)).toBe(Date.parse(at(3)));
  expect(seen).toEqual([1, 2].map((number) => `repos/example/product/issues/42/events?per_page=100&page=${number}`));
  expect(await io(async () => []).closedAt!("example/product", 42)).toBeUndefined();
  await expect(io(async () => undefined).closedAt!("example/product", 42)).rejects.toThrow("cannot read when");
  await expect(io(async () => Array(100).fill({ event: "labeled" })).closedAt!("example/product", 42)).rejects.toThrow("too many events");
});

test("both commands read the typed words through Hedge's own T3 reader when no reader is given", async () => {
  const pr = await supervised();
  const t3 = await startT3Stub({ shell: { projects: [], threads: [{ ...thread, title: "thread-1", projectId: "product", status: "idle" }] }, projections: { "mcp:thread-1": { thread, visibleTurnItems: [said(`${ref} is ready.`), typed("merge"), typed("$mode-auto", {}, 6)] } } });
  try {
    mkdirSync(join(pr.home, ".t3/userdata"), { recursive: true });
    writeFileSync(join(pr.home, ".t3/userdata/server-runtime.json"), readFileSync(join(t3.home, ".t3/userdata/server-runtime.json")));
    pr.reader.words = undefined;
    expect(await recordMerge(pr, "merge")).toBe("ok");
    expect(await merging(pr)).toBeUndefined();
    expect(await setMode(pr, "auto", "$mode-auto")).toBe("ok");
  } finally { await t3.stop(); }
});
