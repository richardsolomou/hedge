import { afterEach, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { recordSlackStart } from "../../base/lib/slack-started.ts";
import { readThreadWords, type TurnItem } from "../../../src/integrations/t3/index.ts";
import { startT3Stub } from "../../../src/integrations/t3/testing.ts";
import { asksRound } from "./decision-cli.ts";
import { modeCommand } from "./mode-cli.ts";
import { checkout, cleanFixtures, finishRound, graded, inMode, ledgerDecisions, type Checkout } from "./proof-testing.ts";
import { roundRequestFor } from "./proof.ts";

afterEach(cleanFixtures);

const ref = "example/product#42";
const request = `run one more round for ${ref}`;
type Item = TurnItem["item"];
const at = (offset: number) => new Date(Date.now() + offset).toISOString();
const said = (text: string, when = at(60_000)): TurnItem => ({ visibility: "local", item: { type: "assistant_message", text, startedAt: when, updatedAt: when } });
const typed = (text: string, fields: Partial<Item> = {}, visibility: string | null = "local", when = at(60_000)): TurnItem => ({
  ...visibility === null ? {} : { visibility },
  item: { id: "item-m", messageId: "m", type: "user_message", createdBy: "user", creationSource: "web", text, attachments: [], startedAt: when, updatedAt: when, ...fields },
});
const thread = { id: "mcp:thread-1" };

// Hedge's own T3 reader over a T3-shaped bounded thread, as hedge proof review reads it.
function hear(pr: Checkout, items: TurnItem[], projectionThread: object | null = thread, id = "thread-1") {
  const client = {
    getShell: async () => ({ projects: [], threads: [thread, { id: "mcp:thread-2" }] }), call: async () => ({ projects: [], threads: [] }),
    get: async () => ({ projection: { visibleTurnItems: items, ...projectionThread ? { thread: projectionThread } : {} }, historyCursor: null, hasMoreHistory: false }),
  };
  pr.reader.words = () => readThreadWords(client as never, id, join(pr.home, "no-state.sqlite"), false, asksRound);
}

// A PR at its cap: review level low allows two reads, and both finished.
async function atCap(mode: "supervised" | "auto" | "full" = "supervised") {
  const pr = await checkout(); inMode(pr, mode);
  pr.pullRequestState({ body: graded("non-critical", "low") });
  const head = await pr.commit("feature.txt", "new\n");
  await pr.hedge("review-start", "--scope", "full"); await finishRound(pr, "1");
  await pr.hedge("review-start", "--scope", "fixes", "--base", head);
  writeFileSync(join(pr.repository, "findings.md"), "No findings.\n");
  await pr.hedge("review-finish", "--round", "2", "--reviewer", "gpt-6.1-sol", "findings.md");
  return { pr, head };
}
// A refusal throws; read it as exit 1 with its message.
const settle = (run: Promise<{ code: number; output: string }>) => run.catch((error: Error) => ({ code: 1, output: error.message }));
const override = (pr: Checkout, head: string, words: string, ...more: string[]) => settle(pr.hedge("review-start", "--scope", "fixes", "--base", head, "--override", `2026-10-25 "${words}"`, ...more));
const started = (pr: Checkout) => existsSync(join(pr.pullRequest, "reviews/3"));

test("the request is the whole message: please, another, review and on are allowed, with the PR as owner/repo#n, its URL or #n and an optional full stop", () => {
  const pr = { repository: "example/product", pr: 42 };
  const read = (words: string) => roundRequestFor(words, pr) ?? "none";
  expect(["run one more round for example/product#42", "Please run another review round on https://github.com/example/product/pull/42.", "Run one more round for  Example/Product#42"].map(read)).toEqual(["full", "full", "full"]);
  expect(["run one more round for #42", "run another round on #42."].map(read)).toEqual(["bare", "bare"]);
  expect([
    "run one more round for #42 please", "don't run one more round for #42", "> run one more round for #42", "run one more round for 42",
    "run one more round for product#42", "run one more round for [example/product#42](https://github.com/example/product/pull/42)",
    "run one more round for #43", "run one more round for other/product#42", "run one more round for #42\nnot yet", "rսn one more round for #42", "yes",
  ].map(read)).toEqual(Array(11).fill("none"));
});

test("the user's own request starts one round past the cap in every mode, needs no question before it, and is stored as a 👤 review decision", async () => {
  for (const mode of ["supervised", "auto", "full"] as const) {
    const { pr, head } = await atCap(mode);
    const cap = await settle(pr.hedge("review-start", "--scope", "fixes", "--base", head));
    expect(cap.code).not.toBe(0);
    expect(cap.output).toContain(`When the user already typed "run one more round for ${ref}", run this command again at once with --override '<date> "<their words>"' and ask no card.`);
    hear(pr, [said("Round 2 is clean."), typed(request)]);
    expect((await override(pr, head, request)).code).toBe(0);
    expect(started(pr)).toBe(true);
    expect(ledgerDecisions(pr).at(-1)).toMatchObject({ class: "review", mark: "👤", question: `The user's typed request for one more review round of ${ref}`, where: { thread: "mcp:thread-1", message: "m" } });
  }
}, 120_000);

test("only a message the user typed in this thread on this machine counts: never an agent's, relayed, delegated, scheduled, inherited, moved, attached or relayed card answer, nor one with a field missing", async () => {
  const { pr, head } = await atCap();
  const refused: [string, TurnItem[], (object | null)?][] = [
    ["an agent's message", [typed(request, { createdBy: "agent", creationSource: "mcp" })]],
    ["a server relay", [typed(request, { creationSource: "server" })]],
    ["a scheduled task", [typed(request, { scheduledTaskId: "task-1" })]],
    ["an inherited fork item", [typed(request, {}, "inherited")]],
    ["a synthetic item", [typed(request, {}, "synthetic")]],
    ["no visibility", [typed(request, {}, null)]],
    ["an attachment", [typed(request, { attachments: [{ type: "image", name: "a.png" }] })]],
    ["no attachments field", [typed(request, { attachments: undefined })]],
    ["attached context", [typed(request, { context: { records: [{ kind: "response" }] } })]],
    ["a card answer relayed as a message", [typed(request, { messageId: "async-answer:r-1" })]],
    ["no message id", [typed(request, { messageId: undefined })]],
    ["a thread moved here from another machine", [typed(request)], { ...thread, id: "thread:import:1", linkOrigin: { sessionId: "s" } }],
    ["no thread in the projection", [typed(request)], null],
  ];
  for (const [label, items, projectionThread] of refused) {
    hear(pr, items, projectionThread);
    const run = await override(pr, head, request);
    expect([label, run.code, started(pr)]).toEqual([label, 1, false]);
  }
  hear(pr, [typed(request)], { ...thread, linkOrigin: null });
  expect((await override(pr, head, request)).code).toBe(0);
}, 120_000);

test("a thread that Slack started counts no typed request", async () => {
  const { pr, head } = await atCap("full");
  await recordSlackStart(pr.home, "thread-1");
  hear(pr, [typed(request)]);
  const run = await override(pr, head, request);
  expect(run.code).toBe(1);
  expect(run.output).toContain("Slack started thread thread-1");
}, 60_000);

test("a typed request does not count when Hedge cannot read the threads to rule out a Slack start", async () => {
  const { pr, head } = await atCap("full");
  hear(pr, [typed(request)]);
  pr.t3.threads = async () => { throw new Error("T3 is down"); };
  const run = await override(pr, head, request);
  expect(run.code).toBe(1);
  expect(run.output).toContain("Hedge cannot tell whether Slack started thread thread-1 (");
  expect(run.output).toContain("T3 is down");
  expect(started(pr)).toBe(false);
}, 60_000);

test("a card answer that spells the request is still a card answer: it counts only on the round card", async () => {
  const { pr, head } = await atCap();
  pr.choose(request, `Which lane goes next for ${ref}?`);
  const run = await override(pr, head, request);
  expect(run.code).toBe(1);
  expect(run.output).toContain("answers another question");
}, 60_000);

test("#n alone counts only for the checkout's own repository as Git reads it, never as --repo names it, and not when Git cannot read it", async () => {
  const { pr, head } = await atCap();
  hear(pr, [typed("run one more round for #42")]);
  await pr.git("remote", "set-url", "origin", "https://github.com/other/product.git");
  const other = await override(pr, head, "run one more round for #42", "--repo", "example/product", "--pr", "42");
  expect(other.code).toBe(1);
  expect(other.output).toContain("counts only for this checkout's own repository (other/product), not example/product");
  await pr.git("remote", "remove", "origin");
  expect((await override(pr, head, "run one more round for #42", "--repo", "example/product", "--pr", "42")).output).toContain("(unreadable from Git)");
  await pr.git("remote", "add", "origin", "https://github.com/example/product.git");
  expect((await override(pr, head, "run one more round for #42", "--repo", "example/product", "--pr", "42")).code).toBe(0);
  expect(started(pr)).toBe(true);
}, 120_000);

test("a request counts only when typed after the PR's last finished round, and once", async () => {
  const { pr, head } = await atCap();
  hear(pr, [typed(request, {}, "local", at(-3_600_000))]);
  const early = await override(pr, head, request);
  expect(early.code).toBe(1);
  expect(early.output).toContain("after the PR's last finished round");
  hear(pr, [typed(request)]);
  expect((await override(pr, head, request)).code).toBe(0);
  writeFileSync(join(pr.repository, "findings.md"), "No findings.\n");
  await pr.hedge("review-finish", "--round", "3", "--reviewer", "gpt-6.1-sol", "findings.md");
  const again = await override(pr, head, request);
  expect(again.code).toBe(1);
  expect(existsSync(join(pr.pullRequest, "reviews/4"))).toBe(false);
}, 120_000);

const hour = 3_600_000;
const finishedAt = (findings: string, offset: number) => utimesSync(findings, new Date(Date.now() + offset), new Date(Date.now() + offset));

test("a request typed between two finished rounds is older than the last one and does not count", async () => {
  const { pr, head } = await atCap();
  finishedAt(join(pr.pullRequest, "reviews/1/findings.md"), -hour);
  finishedAt(join(pr.pullRequest, "reviews/2/findings.md"), hour);
  hear(pr, [typed(request)]);
  const between = await override(pr, head, request);
  expect(between.code).toBe(1);
  expect(between.output).toContain("after the PR's last finished round");
  expect(started(pr)).toBe(false);
  hear(pr, [typed(request, {}, "local", at(2 * hour))]);
  expect((await override(pr, head, request)).code).toBe(0);
}, 120_000);

test("the last finished round spans every store the read cap counts: a later round under another spelling of the repository makes an older request not count, and an unreadable store refuses", async () => {
  const { pr, head } = await atCap();
  const elsewhere = join(pr.home, ".local/state/hedge/proof/Example/Product/42/reviews/2");
  cpSync(join(pr.pullRequest, "reviews/2"), elsewhere, { recursive: true });
  finishedAt(join(elsewhere, "findings.md"), hour);
  hear(pr, [typed(request)]);
  const older = await override(pr, head, request);
  expect(older.code).toBe(1);
  expect(older.output).toContain("after the PR's last finished round");
  writeFileSync(join(elsewhere, "round.json"), "{");
  hear(pr, [typed(request, {}, "local", at(2 * hour))]);
  expect((await override(pr, head, request)).code).toBe(1);
  expect(started(pr)).toBe(false);
}, 120_000);

const question = `Run one more review round? ${ref}`;
const context = "Here is what the read found. ".repeat(110);

test("in mode auto and mode full the agent's round question blocks the request anywhere in what it wrote since the user's last message, however long; a long message without it does not", async () => {
  for (const mode of ["auto", "full"] as const) {
    const { pr, head } = await atCap(mode);
    for (const items of [[said(`${context}${question}`)], [said(question), said("Waiting for you.")]]) {
      hear(pr, [...items, typed(request)]);
      const run = await override(pr, head, request);
      expect([mode, run.code, started(pr)]).toEqual([mode, 1, false]);
      expect(run.output).toContain(`came after you asked "Run one more review round?" in your messages since the user's previous message typed here, and this thread or the one --thread names runs example/product in mode ${mode}`);
    }
    hear(pr, [said(question), typed("not now", { messageId: "m-0" }), said(context), typed(request)]);
    expect((await override(pr, head, request)).code).toBe(0);
  }
}, 120_000);

test("only a message the user typed here ends what the agent asked: a relayed card answer or a scheduled message in between does not", async () => {
  const { pr, head } = await atCap("full");
  for (const between of [typed("ok", { messageId: "async-answer:r-1" }), typed("ok", { messageId: "m-0", scheduledTaskId: "task-1" })]) {
    hear(pr, [said(question), between, said("Waiting."), typed(request)]);
    const run = await override(pr, head, request);
    expect([run.code, started(pr)]).toEqual([1, false]);
    expect(run.output).toContain("came after you asked");
  }
}, 60_000);

test("hedge proof review reads the agent's round question through its own T3 reader when no reader is given", async () => {
  const { pr, head } = await atCap("full");
  const t3 = await startT3Stub({ shell: { projects: [], threads: [{ ...thread, title: "thread-1", projectId: "product", status: "idle" }] }, projections: { "mcp:thread-1": { thread, visibleTurnItems: [said(question), typed(request)] } } });
  try {
    mkdirSync(join(pr.home, ".t3/userdata"), { recursive: true });
    writeFileSync(join(pr.home, ".t3/userdata/server-runtime.json"), readFileSync(join(t3.home, ".t3/userdata/server-runtime.json")));
    pr.reader.words = undefined;
    const run = await override(pr, head, request);
    expect([run.code, started(pr)]).toEqual([1, false]);
    expect(run.output).toContain("came after you asked");
  } finally { await t3.stop(); }
}, 60_000);

test("the round question check applies when the thread --thread names runs auto or full, and a mode that cannot be read refuses", async () => {
  const both = async () => [{ id: "thread-1", title: "thread-1", projectId: "product", status: "idle" }, { id: "thread-2", title: "thread-2", projectId: "product", status: "idle" }];
  const { pr, head } = await atCap("supervised");
  pr.env.T3CODE_THREAD_ID = "thread-2"; inMode(pr, "full"); pr.env.T3CODE_THREAD_ID = "thread-1";
  pr.t3.threads = both;
  hear(pr, [said(question), typed(request)], thread, "thread-2");
  const asked = await override(pr, head, request, "--thread", "thread-2");
  expect(asked.code).toBe(1);
  expect(asked.output).toContain("in mode full, where you never ask for a round");
  hear(pr, [typed(request)], thread, "thread-2");
  expect((await override(pr, head, request, "--thread", "thread-2")).code).toBe(0);

  const full = await atCap("full");
  full.pr.env.T3CODE_THREAD_ID = "thread-2"; inMode(full.pr, "supervised"); full.pr.env.T3CODE_THREAD_ID = "thread-1";
  full.pr.t3.threads = both;
  hear(full.pr, [said(question), typed(request)], thread, "thread-2");
  expect((await override(full.pr, full.head, request, "--thread", "thread-2")).output).toContain("in mode full, where you never ask for a round");

  for (const mode of ["supervised", "full"] as const) {
    const other = await atCap(mode);
    // This thread's mode comes from its own grant; only the mode of thread-2 needs the T3 thread list.
    other.pr.t3.threads = async () => { throw new Error("T3 is down"); };
    hear(other.pr, [typed(request)], thread, "thread-2");
    const unreadable = await override(other.pr, other.head, request, "--thread", "thread-2");
    expect([mode, unreadable.code, started(other.pr)]).toEqual([mode, 1, false]);
    expect(unreadable.output).toStartWith("No mode: the T3 lineage of thread thread-2 could not be read (T3 is down)");
  }
}, 120_000);

test("a typed reply that is not the request does not count, even right after the agent asked the round question in prose", async () => {
  const { pr, head } = await atCap();
  hear(pr, [said(question), typed("yes, go ahead")]);
  const run = await override(pr, head, "yes, go ahead");
  expect([run.code, started(pr)]).toEqual([1, false]);
  expect(run.output).toContain(`"yes, go ahead" is a message the user typed. Only their answer to your question tool counts`);
}, 60_000);

test("the same words never count for a merge, a gap, a level or a mode", async () => {
  const { pr } = await atCap();
  hear(pr, [typed(request)]);
  const words = `2026-10-25 "${request}"`;
  for (const args of [["--class", "merge"], ["--class", "proof-gap", "--kind", "live-run"], ["--class", "review"]]) {
    const run = await settle(pr.decide("record", "--mark", "👤", ...args, "--pr", ref, "--words", words));
    expect([args[1], run.code, run.output]).toEqual([args[1], 1, expect.stringContaining("is a message the user typed")]);
  }
  const fresh = await checkout(); inMode(fresh, "supervised");
  fresh.pullRequestState({ body: graded("non-critical", "low") });
  await fresh.commit("feature.txt", "new\n");
  hear(fresh, [typed(request)]);
  const level = await settle(fresh.hedge("level", "set", "high", "--message", "m"));
  expect(level.code).toBe(1);
  expect(level.output).toContain("is a message the user typed");
  const printed: string[] = [];
  const mode = await modeCommand(["set", "full", "--words", words], { home: pr.home, cwd: pr.repository, env: pr.env, print: (text) => printed.push(text), threads: () => pr.t3.threads(), threadWords: pr.reader.words })
    .then((code) => code, (error: Error) => error.message);
  expect(mode).not.toBe(0);
  expect(ledgerDecisions(pr)).toEqual([]);
}, 120_000);

test("in mode auto and mode full a request right after the agent's round question does not count, as the agent never asks for a round there; in mode supervised it does", async () => {
  for (const [mode, code] of [["auto", 1], ["full", 1], ["supervised", 0]] as const) {
    const { pr, head } = await atCap(mode);
    hear(pr, [said(`Run one more review round? ${ref}`), typed(request)]);
    const run = await override(pr, head, request);
    expect([mode, run.code]).toEqual([mode, code]);
  }
}, 120_000);
