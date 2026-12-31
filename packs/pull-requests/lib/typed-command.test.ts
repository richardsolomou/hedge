import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { mergeGate, type Where } from "../../guards/hooks/merge-gate.ts";
import { recordSlackStart } from "../../base/lib/slack-started.ts";
import { readThreadWords, type TurnItem } from "../../../src/integrations/t3/index.ts";
import { startT3Stub } from "../../../src/integrations/t3/testing.ts";
import { asksRound, decisionCommand } from "./decision-cli.ts";
import { ledgerPath, type Decision, type LedgerEvent } from "./decision-ledger.ts";
import { githubGateIO, type Pull } from "./merge-card-question.ts";
import { modeCommand } from "./mode-cli.ts";
import { checkout, cleanFixtures, graded, inMode, ledgerDecisions, reviewHead, type Checkout } from "./proof-testing.ts";
import { readPullStates } from "./pr-ci.ts";
import { meantPrs, pullKey, typedMerge, typedMode, type PullState, type ReadPulls, type TypedMerge } from "./typed-command.ts";

afterEach(cleanFixtures);

const ref = "example/product#42";
const url = "https://github.com/example/product/pull/42";
const head = "a".repeat(40);
const nextHead = "b".repeat(40);
type Item = TurnItem["item"];
type Run = { userMessageId: string; requestedAt: string };
const at = (minute: number) => new Date(Date.UTC(2026, 9, 25, 10, minute)).toISOString();
const said = (text: string, minute = 1, fields: Partial<Item> = {}): TurnItem => ({ visibility: "local", item: { type: "assistant_message", text, startedAt: at(minute), completedAt: at(minute), updatedAt: at(minute), ...fields } });
const typed = (text: string, fields: Partial<Item> = {}, minute = 5, visibility = "local"): TurnItem => ({
  visibility, item: { id: `item-${minute}`, messageId: `m-${minute}`, type: "user_message", createdBy: "user", creationSource: "web", inputIntent: "turn_start", text, attachments: [], startedAt: at(minute), updatedAt: at(minute), ...fields },
});
const thread = { id: "mcp:thread-1" };

// Hedge's own T3 reader over a T3-shaped thread, as both commands read it.
function hear(pr: Checkout, items: TurnItem[], projection: object = thread, runs: Run[] = []) {
  const client = {
    getShell: async () => ({ projects: [], threads: [thread] }), call: async () => ({ projects: [], threads: [] }),
    get: async () => ({ projection: { visibleTurnItems: items, thread: projection, runs }, historyCursor: null, hasMoreHistory: false }),
  };
  const state = join(pr.home, "state.sqlite");
  const db = new Database(state); db.run("create table if not exists orchestration_events (sequence integer, aggregate_kind text, stream_id text, event_type text, command_id text, payload_json text)");
  for (const { item } of items) if (item.requestId) db.run("insert into orchestration_events values (1, 'thread', ?, 'runtime-request.updated', '00000000-0000-4000-8000-000000000001', ?)", [thread.id, JSON.stringify({ id: item.requestId, status: "resolved", answers: item.questionAnswer!.answers })]);
  db.close();
  pr.reader.words = () => readThreadWords(client as never, "thread-1", state, false, asksRound);
}

// GitHub's answer for the numbers a message names: open unless listed. An issue, a merged PR and an unreadable one are the interesting ones.
const github = (states: Record<string, Partial<Exclude<PullState, "none">> | "none" | "unreadable"> = {}): ReadPulls => async (refs) => new Map(refs.flatMap((one) => {
  const state = states[pullKey(one)] ?? states[`#${one.pr}`] ?? {};
  return state === "unreadable" ? [] : [[pullKey(one), state === "none" ? state : { createdAt: at(0), head, ...state }]];
}));
const card = (text: string, minute: number, question = "Which colour?"): TurnItem => ({ visibility: "local", item: { id: `card-${minute}`, type: "user_input_request", requestId: `r-${minute}`, startedAt: at(minute), updatedAt: at(minute), questionAnswer: { questionTextById: { q: question }, answers: { q: text } } } });
const settle = (run: Promise<unknown>) => run.then(() => "ok", (error: Error) => error.message);
const quote = (text: string) => `2026-10-25 "${text}"`;
const recordMerge = (pr: Checkout & { pulls?: ReadPulls }, words: string, ...more: string[]) => settle(decisionCommand(["record", "--mark", "👤", "--class", "merge", ...more.includes("--pr") ? [] : ["--pr", ref], "--words", quote(words), ...more],
  { home: pr.home, cwd: pr.repository, env: pr.env, print: () => {}, now: () => pr.clock.now, threads: () => pr.t3.threads(), threadWords: pr.reader.words, pulls: pr.pulls ?? github() }));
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

type Github = { head?: string; pull?: Partial<Pull>; closed?: string | Error; thread?: string; number?: number; exempt?: boolean };
// The real merge hook on gh pr merge; only GitHub's answers are given. Undefined means that the merge goes out.
async function merging(pr: Checkout, { head: current = head, pull = {}, closed, thread: from = "thread-1", number = 42, exempt = false }: Github = {}) {
  mkdirSync(join(pr.home, ".local/state/hedge"), { recursive: true });
  writeFileSync(join(pr.home, ".local/state/hedge/settings.json"), JSON.stringify(exempt ? { "guards.merge-gate-exempt": "example/product" } : {}));
  const where: Where = {
    home: pr.home, env: { HEDGE_SETTINGS: pr.env.HEDGE_SETTINGS!, T3CODE_THREAD_ID: from }, threads: () => pr.t3.threads(),
    github: {
      pull: async () => ({ head: current, base: "main", defaultBranch: "main", open: true, author: "robin", createdAt: at(0), ...pull }), pullFor: async () => undefined,
      closedAt: async () => { if (closed instanceof Error) throw closed; return closed === undefined ? undefined : Date.parse(closed); }, login: async () => "robin",
    },
    intent: { readText: () => undefined, checkoutRepo: () => "example/product", aliases: () => ({}) },
  };
  return (await mergeGate({ tool_name: "Bash", tool_input: { command: `gh pr merge ${number} --repo example/product --squash --match-head-commit ${current}` }, cwd: "/" }, where))?.hookSpecificOutput.permissionDecisionReason;
}

const strangers: [string, TurnItem[], object?][] = [["agent", { createdBy: "agent", creationSource: "mcp" }], ["relay", { creationSource: "server" }], ["scheduled task", { scheduledTaskId: "task-1" }], ["relayed card answer", { messageId: "async-answer:r-1" }], ["attachment", { attachments: [{ type: "file", name: "plan.md" }] }], ["attached context", { context: { records: [] } }]]
  .map(([label, fields]) => [label as string, [typed("§", fields as Partial<Item>)]]);
strangers.push(["delegated or inherited item", [typed("§", {}, 5, "inherited")]], ["thread moved from another machine", [typed("§")], { ...thread, id: "thread:import:1", linkOrigin: { sessionId: "s" } }]);
const saying = (items: TurnItem[], text: string) => items.map((turn) => ({ ...turn, item: { ...turn.item, text } }));

test("a mode switch is the whole message in the listed forms, and nothing else", () => {
  for (const mode of ["supervised", "auto", "full"] as const) {
    for (const text of [`mode ${mode}`, `${mode} mode`, `$mode-${mode}`, `/mode-${mode}`, `Mode ${mode}.`, `please switch to mode ${mode}`, `switch to ${mode} mode, please.`, ` mode  ${mode}\n`, `switch mode to ${mode}`, `Switch mode ${mode}`, `go mode ${mode}`, `ok, switch to ${mode} mode`, `yes and mode ${mode}`]) expect([text, typedMode(text)]).toEqual([text, mode]);
  }
  for (const text of ["mode full?", "mode full!", "don't mode full", "not mode full", "never switch to mode full", '"mode full"', "`mode full`", "> mode full", "mode full\n> mode auto", "mode full and merge", "what does mode full do", "full", "yes", "mode full (Recommended)", "hedge mode set full", "mоde full", "$mode-full fix the bug", "mode full when happy", "new threads should use mode full", "do it, and switch to mode auto", "switch full"]) expect([text, typedMode(text)]).toEqual([text, undefined]);
});

test("a merge command is the whole message in the listed forms, and nothing else", () => {
  const pr = { repository: "example/product", pr: 42 };
  const reads = (text: string, merge: TypedMerge | undefined) => expect([text, typedMerge(text) ?? null]).toEqual([text, merge ?? null]);
  for (const text of ["merge", "Merge it.", "ship it", "please merge", "ship it please", "merge when happy", "ship when happy", "Ship it when rdy", "merge, once green", "ship it when done.", "merge if ur happy", "ship it if you're happy with it", "ok merge", "lgtm, ship it", "looks good ship it", "yes and ship it", "yeah, great, merge when ready"]) reads(text, { prs: [] });
  for (const text of ["ship em", "Ship them", "merge all", "ok ship em when green"]) reads(text, { prs: [], many: "all" });
  for (const text of ["merge both", "ship both when happy"]) reads(text, { prs: [], many: "both" });
  for (const text of [`merge ${ref}`, `ship ${ref}.`, `merge ${url}`, `please merge ${url}.`, `merge [${ref}](${url})`, `ok, merge ${ref} when green`]) reads(text, { prs: [pr] });
  for (const text of ["merge #338", "merge 338", "ship 338 when happy"]) reads(text, { prs: [{ pr: 338 }] });
  for (const text of [`merge #12, ${ref}, and #13`, `merge 12 and ${url} 13`, `merge #12,[${ref}](${url}),#13.`]) reads(text, { prs: [{ pr: 12 }, pr, { pr: 13 }] });
  for (const text of [
    "merge?", "merge #12?", "don't merge", "do not merge #12", "ok don't merge", "merge #12 not #13", "merge #12 but wait for CI", "merge when Robin approves", "ship it if the tests pass", "ship it when done with #13", '"merge #12"', "`merge #12`", "> merge #12", "merge main", "merge product#12", "merge #012", "nah just ship them", "nah, merge",
    "ship", "ship please", "yes", "ok", "lgtm", "looks good", "when happy", "go ahead", "merge what's ready", "gh pr merge 12", `${url}`, ref, `merge [example/product#13](${url})`, `merge [other/product#42](${url})`, `merge ${url}/files`, "merge https://example.com/example/product/pull/42", "merge #12 or #13", "merge it?\nno", "merged", "fix all issues, merge when happy", "should we merge", "merge 2 PRs",
  ]) reads(text, undefined);
});

const typedAt = Date.parse(at(5));
async function means(message: string, states?: Parameters<typeof github>[0], many?: TypedMerge["many"], home: string | undefined = "example/product") {
  const found = await meantPrs(message, many, typedAt, home, github(states));
  return "why" in found ? "refused" : found.prs.join(" ");
}

test("a command without a number means the one PR the message names, by link, number or name", async () => {
  for (const text of [`${ref} is ready.`, `[${ref}](${url}) is green. ${url}`, "**#42** passed its gate.", `Ready: [PR #42](${url}).`, `Merge [${ref}](${url}) at ${head}?`, `[product#42](${url}) and [#42](${url})`, `[the fix](${url}) is ready.`, "product#42 is ready.", `${ref} is ready, record it for pull <n>. \`merge <n>\``, `${ref} drops the \`<!-- note -->\` marker.`, `${ref} is ready.\n\n<details>\n<summary>Log</summary>\n\nAll green.\n\n</details>`, "| PR | CI |\n|--|--|\n| #42 | green |"]) expect([text, await means(text)]).toEqual([text, ref]);
  for (const text of ["Everything is green.", `[#43](${url}) is ready.`, `[other/product#42](${url}) is ready.`, `${ref} <!-- draft -->`, `${ref} is ready[^1]\n\n[^1]: not yet`, `${ref} <span title="no">x</span>`, `${ref} <template>#43</template>`, `<details>\n\n${ref}`, `${ref} is ready.\n\n<details>\n\nBut wait for the review.`, `![${ref}](x.png)`, `<details>\n<summary>PRs</summary>\n\n${ref}\n\n</details>\n\nAll done.`, "\u0001example/product#42\u0002", "elsewhere#42 is ready."]) expect([text, await means(text, { "#1": "none", "#43": text.startsWith("[#43]") ? {} : "none" })]).toEqual([text, "refused"]);
  expect(await means("#42 is ready.", {}, undefined, "")).toBe("refused");
});

test("PRs that were merged, closed or not open yet when the user typed drop out, and so do issues; an unreadable one stays", async () => {
  const report = `${ref} is ready. #41 merged before it, and it closes #9.`;
  expect(await means(report)).toBe("refused");
  expect(await means(report, { "#41": { closedAt: at(2) }, "#9": "none" })).toBe(ref);
  expect(await means(report, { "#41": { closedAt: at(5) }, "#9": { createdAt: at(6) } })).toBe(ref);
  expect(await means(report, { "#41": { closedAt: at(6) }, "#9": "none" })).toBe("refused");
  expect(await means(report, { "#41": "unreadable", "#9": "none" })).toBe("refused");
  expect(await means(`${ref} is ready.`, { "#42": "unreadable" })).toBe(ref);
  expect(await means(`${ref} is ready.`, { "#42": { closedAt: at(2) } })).toBe("refused");
});

test("a number that could be a PR counts against the message only when it is an open PR, however it is written", async () => {
  for (const other of ["43 is ready to merge, it replaces it.", "PR **43** is ready.", "PR-43 is ready.", "PR number 43 waits.", "[Next](https://app.graphite.dev/github/pr/example/product/43)", "![#43](x.png)", "<details>\n<summary>More</summary>\n\n#43\n\n</details>"]) {
    const text = `${ref} is up.\n\n${other}\n\nAll checks ran.`;
    expect([other, await means(text)]).toEqual([other, "refused"]);
    expect([other, await means(text, { "#43": "none" })]).toEqual([other, ref]);
  }
});

test("a singular command falls back to the last line when it names one of the open PRs alone; a plural one covers all of them", async () => {
  const both = `${ref} and #43 are ready.`;
  expect(await means(both)).toBe("refused");
  expect(await means(`${both}\n\nSay "ship it" to merge #42.\n`)).toBe(ref);
  expect(await means(`${both}\n\nSay "ship it" for #42 or 43.`)).toBe("refused");
  expect(await means(`${both}\n\nWaiting on CI.`)).toBe("refused");
  for (const [first, next] of [["", ""], ["- ", "  "], ["1. ", "   "], ["- [ ] ", "  "], ["> ", "> "], ["- Order:\n  - ", "    "], ["**", ""]]) {
    const wrapped = `Two PRs.\n\n${first}Merge ${ref} first, not\n${next}#43.${first === "**" ? "**" : ""}`;
    expect([wrapped, await means(wrapped)]).toEqual([wrapped, "refused"]);
  }
  expect(await means(`Two PRs, ${ref} and #43.\n\n- Wait.\n- Merge ${ref}.`)).toBe(ref);
  expect(await means(`${both}\n\n#42 waits.`, { "#42": { closedAt: at(2) } })).toBe("example/product#43");
  expect(await means(both, {}, "all")).toBe(`${ref} example/product#43`);
  expect(await means(both, {}, "both")).toBe(`${ref} example/product#43`);
  expect(await means(`${both} So is #44.`, {}, "both")).toBe("refused");
  expect(await means(both, { "#43": { closedAt: at(2) } }, "both")).toBe("refused");
  expect(await means(`${both} 44 too.`, {}, "all")).toBe("refused");
});

test("GitHub's answer for many numbers separates a PR, an issue, a missing number and a repository it cannot show", async () => {
  // Captured from gh api graphql, with the names and shas replaced. gh exits 1 on the missing ones and still prints the rest.
  const stdout = JSON.stringify({ data: { r0: { it: { __typename: "PullRequest", createdAt: at(0), closedAt: null, headRefOid: head } }, r1: { it: { __typename: "PullRequest", createdAt: at(0), closedAt: at(3), headRefOid: nextHead } }, r2: { it: { __typename: "Issue" } }, r3: { it: null }, r4: null, r5: { it: null } }, errors: [{ type: "FORBIDDEN", path: ["r5", "it"] }, { type: "NOT_FOUND", path: ["r3", "it"] }, { type: "NOT_FOUND", path: ["r4"] }] });
  const refs = [42, 41, 9, 999, 1, 77].map((pr) => ({ repository: pr === 1 ? "example/secret" : "example/product", pr }));
  const asked: string[][] = [];
  const read = await readPullStates(refs, (command) => { asked.push(command); return { code: 1, stdout, stderr: "gh: Could not resolve" }; });
  expect(Object.fromEntries(read)).toEqual({ [ref]: { createdAt: at(0), head }, "example/product#41": { createdAt: at(0), closedAt: at(3), head: nextHead }, "example/product#9": "none", "example/product#999": "none" });
  expect(asked[0]!.at(-1)).toContain('r3: repository(owner: "example", name: "product") { it: issueOrPullRequest(number: 999)');
  expect(await readPullStates(refs, () => ({ code: 1, stdout: "", stderr: "HTTP 502" }))).toEqual(new Map());
  const many = Array.from({ length: 101 }, (_, index) => ({ repository: "example/product", pr: index + 1 }));
  let calls = 0;
  await readPullStates(many, () => { calls++; return { code: 0, stdout: "{}", stderr: "" }; });
  expect(calls).toBe(2);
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
    expect(await setMode(pr, "full", "mode full")).toContain(`The user said "${later}" after "mode full"`);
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
  const printed = await pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", ref, "--words", quote("merge #42"));
  expect(printed.output).toContain("typed in thread mcp:thread-1: ask no card.");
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
    ["two PRs, one past 1000 characters", [said(`${ref} is ready. ${"x ".repeat(600)} So is #43.`), typed("merge")]],
    ["an older message", [ready, said("All green.", 2), typed("merge")]],
    ["the user's own message in between", [ready, typed("and #43?", {}, 3), typed("merge")]],
    ["a relay in between", [ready, typed("#43 is ready", { createdBy: "agent", creationSource: "mcp" }, 3), typed("merge")]],
    ["a card in between", [ready, card("Blue", 3), typed("merge")]],
    ["shown text in between", [ready, { visibility: "local", item: { type: "dynamic_tool", toolName: "mcp__t3-code__send_to_user", startedAt: at(3) } }, typed("merge")]],
    ["queued, with no time from T3", [ready, typed("merge", { inputIntent: "queued_turn" })]],
    ["promoted from the queue", [ready, typed("merge", { inputIntent: "promoted_queued_to_steer" })]],
    ["no intent", [ready, typed("merge", { inputIntent: undefined })]],
    ["typed before the message ended", [said(`${ref} is ready.`, 1, { completedAt: at(6) }), typed("merge")]],
    ["a message still running", [said(`${ref} is ready.`, 1, { completedAt: null }), typed("merge")]],
  ];
  for (const [label, items] of refused) {
    hear(pr, items);
    expect([label, await recordMerge(pr, "merge")]).toEqual([label, expect.stringContaining("Ask the user which PR to merge")]);
  }
  hear(pr, [said("#43 is ready."), typed("merge")]);
  expect(await recordMerge(pr, "merge")).toContain(`means example/product#43, not ${ref}`);
  hear(pr, [ready, typed("merge")]);
  expect(await recordMerge(pr, "merge", "--pr", ref, "--pr", "example/product#43")).toContain(`means ${ref}, not example/product#43`);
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

test("ship em covers the PRs that the message left open, together, and no other", async () => {
  const pr = await supervised(); passAt(pr, head, { pr: 43 });
  hear(pr, [said(`${ref} and #43 are ready, after #41.`), typed("Ship em when green")]);
  (pr as { pulls?: ReadPulls }).pulls = github({ "#41": { closedAt: at(0) } });
  expect(await recordMerge(pr, "Ship em when green", "--pr", ref, "--pr", "example/product#41")).toContain("not example/product#41");
  expect(await recordMerge(pr, "Ship em when green", "--pr", ref, "--pr", "example/product#43")).toBe("ok");
  expect([await merging(pr), await merging(pr, { number: 43 })]).toEqual([undefined, undefined]);
  expect(await merging(pr, { number: 41 })).toBeDefined();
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
  expect(await recordMerge(pr, "merge #42")).toContain('said "hold on, look at this" after "merge #42"');
  hear(pr, [typed("merge #42"), typed("no", { messageId: "m-same" }, 5)]);
  expect(await recordMerge(pr, "merge #42")).toContain('said "no" after "merge #42"');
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
  const refusal = await merging(pr);
  expect(refusal).toContain('chose "Keep it open"');
  expect(refusal).toContain("or a newer merge command they typed here lifts that. If the person who runs this machine typed a merge command");
});

test("a typed word counts for a dream PR as the card does, while a grant from another thread does not", async () => {
  const dream = { pull: { branch: "dream/2026-10-25" } };
  const pr = await spoken("merge when happy", [said(`${ref} is ready.`)]);
  expect(await merging(pr, dream)).toBeUndefined();
  const lane = await supervised();
  lane.t3.threads = async () => [thread, { id: "mcp:lane", lineage: { parentThreadId: thread.id } }].map((one) => ({ title: "t", projectId: "p", status: "idle", ...one }));
  inMode(lane, "full");
  expect(await merging(lane, { ...dream, thread: "mcp:lane" })).toContain("is a dream PR");
  expect(await merging(lane, { thread: "mcp:lane" })).toBeUndefined();
});

test("a PR another login opened needs its name in the message", async () => {
  expect(await merging(await spoken(), { pull: { author: "renovate[bot]" } })).toBeUndefined();
  const bare = await spoken("ship it", [said(`${ref} is ready.`)]);
  expect(await merging(bare)).toBeUndefined();
  for (const author of ["renovate[bot]", undefined]) expect(await merging(bare, { pull: { author } })).toContain("needs the person who runs this machine's word");
});

test("in a repository that skips the gate, a later head needs a PR of this machine's login; for another login's PR the word covers the head it was recorded at", async () => {
  const pr = await spoken();
  expect(ledgerDecisions(pr).at(-1)!.where.heads).toEqual({ [ref]: head });
  const other = { author: "renovate[bot]" };
  expect(await merging(pr, { exempt: true, pull: other })).toBeUndefined();
  expect(await merging(pr, { exempt: true, head: nextHead })).toBeUndefined();
  expect(await merging(pr, { exempt: true, head: nextHead, pull: other })).toContain("needs the person who runs this machine's word");
  const unread: Checkout & { pulls?: ReadPulls } = await supervised();
  unread.pulls = github({ "#42": "unreadable" });
  hear(unread, [typed("merge #42")]);
  expect(await recordMerge(unread, "merge #42")).toBe("ok");
  expect(await merging(unread, { exempt: true, pull: other })).toBeDefined();
});

test("an unreadable close time makes the word not count and the refusal names the card; a grant that allows the merge never reads it", async () => {
  const pr = await spoken();
  const closed = new Error("HTTP 502");
  expect(await merging(pr, { closed })).toContain("Otherwise ask them on a merge card");
  inMode(pr, "full");
  expect(await merging(pr, { closed })).toBeUndefined();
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

test("the gate's GitHub reader asks for the last close only, and refuses when it cannot read it", async () => {
  // Captured from gh api graphql on a merged PR and on an open one.
  const answer = (nodes: object[]) => ({ data: { repository: { pullRequest: { timelineItems: { nodes } } } } });
  const io = (reply: unknown, calls: string[][] = []) => githubGateIO({}, async () => [], async (...call) => { calls.push(call); return reply; }, async () => [], "/nonexistent");
  const calls: string[][] = [];
  expect(await io(answer([{ createdAt: at(3) }]), calls).closedAt!("example/product", 42)).toBe(Date.parse(at(3)));
  expect(calls[0]!.join(" ")).toMatch(/^graphql .*timelineItems\(last: 1, itemTypes: \[CLOSED_EVENT\]\).* owner=example -f name=product -F number=42$/);
  expect(await io(answer([])).closedAt!("example/product", 42)).toBeUndefined();
  const pull = { head: { sha: head, ref: "fix" }, base: { ref: "main", repo: { default_branch: "main" } }, state: "open", created_at: at(0) };
  expect(await io(pull).pull("example/product", 42)).toMatchObject({ head, open: true, createdAt: at(0) });
  for (const unreadable of [undefined, { data: { repository: null } }]) await expect(io(unreadable).closedAt!("example/product", 42)).rejects.toThrow("cannot read when");
});

const queued = (text: string, ran: number, fields: Partial<Item> = {}) => typed(text, { inputIntent: "queued_turn", runId: "run-2", ...fields }, ran);
const ranAt = (minute: number, requested: number) => [{ userMessageId: `m-${minute}`, requestedAt: at(requested) }];
const working = [typed("fix it", { runId: "run-1" }, 1), said(`${ref} is ready.`, 2, { runId: "run-1" })];

test("a queued command counts from the time the user typed it, so a later steer or card answer still beats it", async () => {
  for (const text of ["merge #42", "merge when happy"]) {
    const pr = await supervised();
    hear(pr, [...working, said("#43 is up.", 6, { runId: "run-1" }), queued(text, 9)], thread, ranAt(9, 4));
    expect([text, await recordMerge(pr, text)]).toEqual([text, "ok"]);
    expect(ledgerDecisions(pr).at(-1)!.at).toBe(at(4));
    expect(await merging(pr)).toBeUndefined();
    const beaten = await supervised();
    for (const later of [typed("wait, don't", { inputIntent: "steer", runId: "run-1" }, 6), card("Keep it open", 6, `Merge ${ref} at ${head}?`)]) {
      hear(beaten, [...working, later, queued(text, 9)], thread, ranAt(9, 4));
      expect([text, await recordMerge(beaten, text)]).toEqual([text, expect.stringContaining("so the older message merges nothing now")]);
    }
  }
  const held = await supervised();
  decided(held, { id: "d-held", at: at(6), answer: quote("Keep it open"), where: { thread: "thread-2", message: "card:1", machine: "box" } });
  hear(held, [...working, queued("merge #42", 9)], thread, ranAt(9, 4));
  expect(await recordMerge(held, "merge #42")).toBe("ok");
  expect(await merging(held)).toContain('chose "Keep it open"');
});

test("a queued switch counts from the time the user typed it too", async () => {
  const pr = await checkout();
  append(pr, { type: "mode", mode: "supervised", for: "thread-1", words: quote("mode supervised"), thread: "thread-1", message: "card:0", machine: "box", at: at(6) });
  hear(pr, [...working, queued("$mode-full", 9)], thread, ranAt(9, 4));
  expect(await setMode(pr, "full", "$mode-full")).toContain("newer than this one");
  hear(pr, [...working, queued("$mode-full", 9)], thread, ranAt(9, 7));
  expect(await setMode(pr, "full", "$mode-full")).toBe("ok");
});

test("a queued command without its time counts only when the user said nothing else since the turn it waited behind began, and never by a message on screen", async () => {
  for (const intent of ["queued_turn", "promoted_queued_to_steer"] as const) {
    const waiting = (text: string) => queued(text, 9, intent === "queued_turn" ? {} : { inputIntent: intent, runId: "run-1" });
    const pr = await supervised();
    for (const between of [typed("and the docs", { inputIntent: "steer", runId: "run-1" }, 3), card("Blue", 3)]) {
      hear(pr, [...working, between, waiting("merge #42")]);
      expect([intent, await recordMerge(pr, "merge #42")]).toEqual([intent, expect.stringContaining("so the older message merges nothing now")]);
    }
    hear(pr, [...working, waiting("merge when happy")]);
    expect(await recordMerge(pr, "merge when happy")).toContain("no finished message of yours was on screen");
    decided(pr, { id: "d-held", at: at(3), answer: quote("Keep it open"), where: { thread: "thread-2", message: "card:1", machine: "box" } });
    hear(pr, [...working, waiting("merge #42")]);
    expect(await recordMerge(pr, "merge #42")).toBe("ok");
    expect(ledgerDecisions(pr).at(-1)!.at).toBe(at(1));
    expect(await merging(pr)).toContain('chose "Keep it open"');
    hear(pr, [...working, waiting("mode full")]);
    expect(await setMode(pr, "full", "mode full")).toBe("ok");
  }
  // Two messages queued in one turn: the second is no newer than a card answer given in that turn, however it ran.
  for (const fields of [{ runId: "run-3" }, { runId: "run-2", inputIntent: "promoted_queued_to_steer" }]) {
    const pr = await supervised();
    decided(pr, { id: "d-held", at: at(4), answer: quote("Keep it open"), where: { thread: "thread-2", message: "card:1", machine: "box" } });
    hear(pr, [...working, queued("$mode-full", 6), queued("merge #42", 9, fields)]);
    expect([fields, await recordMerge(pr, "merge #42")]).toEqual([fields, "ok"]);
    expect(await merging(pr)).toContain('chose "Keep it open"');
  }
  const late = await supervised();
  hear(late, [...working, queued("merge #42", 9)], thread, ranAt(9, 11));
  expect(await recordMerge(late, "merge #42")).toBe("ok");
  expect(ledgerDecisions(late).at(-1)!.at).toBe(at(1));
});

test("a steer mid-turn is taken back by a message queued after it, though T3 gives no time for that one", async () => {
  const pr = await supervised();
  hear(pr, [...working, typed("merge #42", { inputIntent: "steer", runId: "run-1" }, 5), queued("no, wait", 9, { inputIntent: "promoted_queued_to_steer", runId: "run-1" })]);
  expect(await recordMerge(pr, "merge #42")).toContain('said "no, wait" after');
});

test("a bare command answers the last thing said before it was typed, also when that was a queued message", async () => {
  const pr = await supervised();
  hear(pr, [...working, queued("and #43?", 4, { inputIntent: "promoted_queued_to_steer", runId: "run-1" }), typed("merge", { inputIntent: "steer", runId: "run-1" }, 5)]);
  expect(await recordMerge(pr, "merge")).toContain("no finished message of yours was on screen");
});

test("a later card answer ends an unrecorded command, unless it is the same choice; T3's relay of a card answer is no word of its own", async () => {
  const pr = await supervised();
  for (const answer of ["Wait", "Keep it open"]) {
    hear(pr, [typed("merge #42"), card(answer, 6)]);
    expect(await recordMerge(pr, "merge #42")).toContain(`said "${answer}" after "merge #42"`);
  }
  hear(pr, [typed("mode full"), card("mode auto", 6)]);
  expect(await setMode(pr, "full", "mode full")).toContain('said "mode auto" after');
  hear(pr, [typed("mode full"), card("mode full (Recommended)", 6), typed("Which mode? mode full", { messageId: "async-answer:r-6" }, 7)]);
  expect(await setMode(pr, "full", "mode full")).toBe("ok");
  hear(pr, [typed("merge #42"), card("Merge (Recommended)", 6)]);
  expect(await recordMerge(pr, "merge #42")).toBe("ok");
});

test("--message names the typed switch among the user's other messages", async () => {
  const pr = await checkout();
  hear(pr, [typed("mode auto", {}, 2), typed("mode full", {}, 5)]);
  expect(await setMode(pr, "full", "mode full", "--message", "m-5")).toBe("ok");
  expect(await shownMode(pr)).toBe("Mode: Full");
});

test("a typed switch is stored in the form every engine reads, with the user's own text beside it", async () => {
  const pr = await checkout();
  hear(pr, [typed("switch mode to supervised")]);
  expect(await setMode(pr, "supervised", "switch mode to supervised")).toBe("ok");
  expect(JSON.parse(readFileSync(ledgerPath(pr.home), "utf8").trim())).toMatchObject({ type: "mode", mode: "supervised", words: quote("mode supervised"), typed: "switch mode to supervised" });
});

test("after a typed merge is recorded, hedge proof gate prints no merge question", async () => {
  const pr = await checkout(); inMode(pr, "supervised");
  pr.pullRequestState({ body: graded("non-critical", "medium"), author: "the-user" });
  writeFileSync(join(pr.home, "../github/created"), JSON.stringify(at(0)));
  await pr.commit("feature.txt", "new\n");
  await reviewHead(pr);
  await pr.hedge("require", "--none", "--reason", "docs only");
  expect((await pr.hedge("gate")).output).toContain("merge question (thread thread-1)");
  hear(pr, [typed("merge #42")]);
  expect(await recordMerge(pr, "merge #42")).toBe("ok");
  const gate = await pr.hedge("gate");
  expect([gate.code, gate.output.includes("merge question"), gate.output.includes("typed merge:")]).toEqual([0, false, false]);
  // The gate has checked this head, so the word reaches another login's PR too, whatever head it was recorded at.
  pr.pullRequestState({ body: graded("non-critical", "medium"), author: "robin" });
  const theirs = await pr.hedge("gate");
  expect([theirs.code, theirs.output.includes("merge question")]).toEqual([0, false]);
}, 60_000);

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
