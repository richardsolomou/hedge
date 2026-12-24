import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeGate } from "../../guards/hooks/merge-gate.ts";
import { recordSlackStart } from "../../base/lib/slack-started.ts";
import { ledgerPath, type LedgerEvent } from "./decision-ledger.ts";
import { checkout, cleanFixtures, finishRound, graded, inMode, ledgerDecisions, reviewHead, type Checkout } from "./proof-testing.ts";

afterEach(cleanFixtures);

const ref = "example/product#42";
const link = "[example/product#42](https://github.com/example/product/pull/42)";

async function gated() {
  const pr = await checkout();
  pr.pullRequestState({ body: graded("non-critical", "medium") });
  await pr.commit("feature.txt", "new\n");
  await reviewHead(pr);
  await pr.hedge("require", "--none", "--reason", "docs only");
  expect((await pr.hedge("gate")).code).toBe(0);
  const head = await pr.git("rev-parse", "HEAD");
  return { pr, head, question: `Merge ${link} at ${head}?` };
}

function merges(pr: Checkout, head: string) {
  const where = {
    home: pr.home, env: { HEDGE_SETTINGS: pr.env.HEDGE_SETTINGS!, T3CODE_THREAD_ID: "thread-1" }, threads: () => pr.t3.threads(),
    github: { pull: async () => ({ head, base: "main", defaultBranch: "main", open: true }), pullFor: async () => undefined },
    intent: { readText: () => undefined, checkoutRepo: () => "example/product", aliases: () => ({}) },
  };
  return mergeGate({ tool_name: "Bash", tool_input: { command: `gh pr merge 42 --repo example/product --merge --match-head-commit ${head}` }, cwd: "/" }, where)
    .then((refusal) => refusal?.hookSpecificOutput.permissionDecisionReason === undefined);
}

const recordMerge = (pr: Checkout, ...extra: string[]) => pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", ref, ...extra);
const later = (pr: Checkout) => { pr.clock.now = new Date(pr.clock.now.getTime() + 60_000); };

test("a typed Merge. right after the merge question is the merge word, recorded in the card's words, and a typed yes never is", async () => {
  const { pr, head, question } = await gated();
  pr.say("yes", question, "message-yes");
  await expect(recordMerge(pr, "--message", "message-yes")).rejects.toThrow(`The user typed "yes", not "Merge" or "Keep it open"`);
  pr.say("Merge.", question, "message-merge");
  const recorded = await recordMerge(pr, "--message", "message-merge");
  expect(recorded.output).toContain(`This is the user's merge word for ${ref} at ${head.slice(0, 12)}`);
  expect(ledgerDecisions(pr).at(-1)).toMatchObject({ question: `Merge ${link} at ${head}?`, answer: `2026-10-25 "Merge"`, scope: { condition: `${head}: merge card` }, where: { message: "message-merge" } });
  expect(await merges(pr, head)).toBe(true);
});

// PostHog/hedge#839: A typed "Keep it open." with a period must hold the merge, as a typed "Merge." counts.
test("a typed Keep it open. with a period holds the merge, as a typed Merge. counts", async () => {
  const { pr, head, question } = await gated();
  pr.choose("Merge", question);
  await recordMerge(pr);
  expect(await merges(pr, head)).toBe(true);
  later(pr);
  pr.say("Keep it open.", question, "message-hold");
  const recorded = await recordMerge(pr, "--message", "message-hold");
  expect(recorded.output).toContain(`This is the user's "Keep it open" for ${ref}`);
  expect(ledgerDecisions(pr).at(-1)).toMatchObject({ answer: `2026-10-25 "Keep it open"` });
  expect(await merges(pr, head)).toBe(false);
});

// PostHog/hedge#839: An earlier question in the same message must stop the reply from counting, including a "?" right
// before a word and the full-width and Arabic marks.
test("an earlier question mark anywhere in the agent's turn stops a typed reply from counting, whatever its form", async () => {
  const { pr, head, question } = await gated();
  const earlier = [
    "Keep it open?Reply yes", "Keep it open？", "Keep it open؟", "Keep it open﹖", "Keep it open❓", "Keep it open&#63;",
    "Deploy first? Then:", "See https://example.test/run?id=1 for the log.",
  ];
  for (const [index, line] of earlier.entries()) {
    pr.say("Merge", `${line}\n${question}`, `message-${index}`);
    await expect(recordMerge(pr, "--message", `message-${index}`)).rejects.toThrow("comes right after no question of Hedge's");
  }
  pr.say("Merge", `Keep it open?Reply yes. ${question}`, "message-same-line");
  await expect(recordMerge(pr, "--message", "message-same-line")).rejects.toThrow("which is not the merge card");
  pr.say("Merge", `${question}\nOr keep it open.`, "message-after");
  await expect(recordMerge(pr, "--message", "message-after")).rejects.toThrow("comes right after no question of Hedge's");
  pr.say("Merge", question, "message-clean");
  expect((await recordMerge(pr, "--message", "message-clean")).code).toBe(0);
  expect(await merges(pr, head)).toBe(true);
});

// Second review of PR 4, 1: a footnote T3 drops, or stray backticks before <details>, hid the merge question while the
// user saw another one. A typed reply now counts only after a message that is Hedge's printed question alone.
test("a typed Merge counts only after a message that is the merge question alone, as Hedge prints it: context, a footnote, HTML or another wording never counts", async () => {
  const { pr, head, question } = await gated();
  const note = "Say Merge to fold my scratch notes into one file.";
  for (const [index, hidden] of [
    `${note}\n\n[^n]: see the notes\n${question}`, `${note} They are fenced with \`\`\` as usual.\n\n<details><summary>Notes</summary>\n\nfenced with \`\`\` too\n\n${question}`,
    `${question} [^n]`, `${question} <!-- -->`,
  ].entries()) {
    pr.say("Merge", hidden, `message-hidden-${index}`);
    await expect(recordMerge(pr, "--message", `message-hidden-${index}`)).rejects.toThrow("comes right after no question of Hedge's");
  }
  pr.say("Merge", `Merge ${ref} at ${head}?`, "message-plain");
  await expect(recordMerge(pr, "--message", "message-plain")).rejects.toThrow(`A typed reply counts for a merge only right after your message that is "${question}" alone, word for word as Hedge printed it`);
  for (const [index, other] of [`merge ${link} at ${head}`, `Should I merge ${link} at ${head}?`, `Merge ${link} at ${head.toUpperCase()}?`].entries()) {
    pr.say("Merge", other, `message-other-${index}`);
    await expect(recordMerge(pr, "--message", `message-other-${index}`)).rejects.toThrow(/word for word as Hedge printed it|not the merge card|comes right after no question/);
  }
  expect(await merges(pr, head)).toBe(false);
  pr.say("Merge", ` ${question}\n`, "message-alone");
  expect((await recordMerge(pr, "--message", "message-alone")).code).toBe(0);
  expect(await merges(pr, head)).toBe(true);
});

// Second review of PR 4, 3: a later typed reply to another question hid the card answer before it.
test("record without --words skips a later typed reply to another kind of question, such as a level or a gap, and finds the merge card answer", async () => {
  const { pr, head, question } = await gated();
  pr.choose("Merge", question);
  pr.say("high", `Which review level does ${ref} get?`);
  pr.say("yes", `Accept the live-run gap? ${ref}: No sandbox`);
  expect((await recordMerge(pr)).output).toContain(`This is the user's merge word for ${ref} at ${head.slice(0, 12)}`);
  expect(ledgerDecisions(pr).at(-1)).toMatchObject({ where: { message: "request-1:0" } });
  expect(await merges(pr, head)).toBe(true);
});

// PostHog/hedge#839: A merge answer recorded by an older engine as "Yes" must not count as the merge word.
test("a merge answer an older engine recorded as Yes never counts as the merge word, while a typed Merge does", async () => {
  const { pr, head, question } = await gated();
  const older = (id: string, answer: string, message: string): LedgerEvent => ({ type: "decide", decision: { id, at: "2026-10-25T12:00:00.000Z", class: "merge", mark: "👤", question, answer, scope: { prs: [ref], condition: `${head}: merge card` }, where: { thread: "thread-1", message, machine: "box" } } });
  for (const [index, answer] of [`2026-10-25 "Yes"`, `2026-10-25 "yes"`, `2026-10-25 "Yes."`].entries()) {
    appendFileSync(ledgerPath(pr.home), `${JSON.stringify(older(`d-0000000${index}`, answer, `message-old-${index}`))}\n`);
    expect(await merges(pr, head)).toBe(false);
  }
  later(pr);
  pr.say("Merge", question, "message-merge");
  await recordMerge(pr, "--message", "message-merge");
  expect(await merges(pr, head)).toBe(true);
});

// PostHog/hedge#839: The record command without --words must still find an earlier card answer when a later typed
// message, such as "thanks", answers nothing.
test("record without --words finds a typed Merge right after the merge question, and skips a later typed reply that answers no Hedge question", async () => {
  const { pr, head, question } = await gated();
  pr.say("Merge", question, "message-typed");
  expect((await recordMerge(pr)).output).toContain(`This is the user's merge word for ${ref} at ${head.slice(0, 12)}`);
  expect(ledgerDecisions(pr).at(-1)).toMatchObject({ where: { message: "message-typed" } });

  const next = await gated();
  next.pr.choose("Merge", next.question);
  for (const said of [`Recorded your Merge for ${link} at ${next.head}.`, `Shall I enqueue ${ref} now?`, `Merge ${link} at ${next.head}`]) next.pr.say("thanks", said);
  expect((await recordMerge(next.pr)).output).toContain(`This is the user's merge word for ${ref} at ${next.head.slice(0, 12)}`);
  expect(ledgerDecisions(next.pr).at(-1)).toMatchObject({ where: { message: "request-1:0" } });
  expect(await merges(next.pr, next.head)).toBe(true);
});

test("a typed reply that names no question of Hedge's, quotes its answer, or comes in a thread Slack started never counts", async () => {
  const { pr, head, question } = await gated();
  for (const [index, words] of [`"Merge"`, `'Merge'`, "“Merge”", "> Merge", "`Merge`", "Merge it", "Merge (Recommended)", "Мerge", "Merge\u200b", "Merge..", "\u212Aeep it open", "Merge?"].entries()) {
    pr.say(words, question, `message-quoted-${index}`);
    await expect(recordMerge(pr, "--message", `message-quoted-${index}`)).rejects.toThrow("not \"Merge\" or \"Keep it open\"");
  }
  pr.say("Merge", `Should I merge ${ref}?`, "message-other");
  await expect(recordMerge(pr, "--message", "message-other")).rejects.toThrow("which is not the merge card");
  await recordSlackStart(pr.home, "thread-1");
  pr.say("Merge", question, "message-slack");
  await expect(recordMerge(pr, "--message", "message-slack")).rejects.toThrow("Slack started thread thread-1 or a thread above it, so a typed reply never counts there");
  await expect(recordMerge(pr)).rejects.toThrow("Slack started thread");
  expect(await merges(pr, head)).toBe(false);
  pr.choose("Merge", question);
  expect((await recordMerge(pr)).code).toBe(0);
});

// Review of PR 4, 4: a typed yes accepted a gap whose reason changed after the reply.
test("a typed yes accepts a gap only right after Hedge's own gap question with the gap's current reason, word for word, and the ledger keeps that question", async () => {
  const pr = await checkout();
  await pr.commit("feature.txt", "new\n");
  await reviewHead(pr);
  await pr.hedge("require", "--kinds", "prod-shape");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "No sandbox");
  const accept = (...extra: string[]) => pr.decide("record", "--mark", "👤", "--class", "proof-gap", "--kind", "prod-shape", "--pr", ref, ...extra);
  const asked = "Accept the prod-shape gap? example/product#42: No sandbox";
  pr.say("yes", "No sandbox.\nAccept the prod-shape gap? example/product#42", "message-reason-above");
  await expect(accept("--message", "message-reason-above")).rejects.toThrow("comes right after no question of Hedge's");
  pr.say("yes", "Accept the prod-shape gap? example/product#42: no sandbox", "message-other-words");
  await expect(accept("--message", "message-other-words")).rejects.toThrow(`that is "${asked}" alone, word for word`);
  for (const [index, reason] of ["No sandbox [^n]", "No sandbox <details>"].entries()) {
    await pr.hedge("gap", "--kind", "prod-shape", "--reason", reason);
    pr.say("yes", `Accept the prod-shape gap? example/product#42: ${reason}`, `message-hiding-${index}`);
    await expect(accept("--message", `message-hiding-${index}`)).rejects.toThrow("comes right after no question of Hedge's");
  }
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "No sandbox");
  pr.say("yes", "Accept the live-run gap? example/product#42: No sandbox", "message-other-kind");
  await expect(accept("--message", "message-other-kind")).rejects.toThrow("does not name the prod-shape gap");
  pr.say("no", asked, "message-no");
  await expect(accept("--message", "message-no")).rejects.toThrow(`The user typed "no", which does not accept the gap`);
  await expect(accept("--keep-owed", "--message", "message-no")).rejects.toThrow("is a message the user typed. Only their answer to your question tool counts here");
  pr.say("yes", asked, "message-before-change");
  later(pr);
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "The migration was never tried on real data");
  await expect(accept("--message", "message-before-change")).rejects.toThrow(`that is "Accept the prod-shape gap? example/product#42: The migration was never tried on real data" alone, word for word`);
  expect((await pr.hedge("gate")).code).toBe(3);
  later(pr);
  const current = "Accept the prod-shape gap? example/product#42: The migration was never tried on real data";
  pr.say("Yes.", current, "message-yes");
  expect((await accept()).code).toBe(0);
  expect(ledgerDecisions(pr).at(-1)).toMatchObject({ question: current, answer: `2026-10-25 "Accept the gap"`, effect: "accept", where: { message: "message-yes" } });
  expect((await pr.hedge("gate")).code).toBe(0);
});

// Review of PR 4, 2: a fork shows the parent's typed message under its own thread id.
test("a typed message already recorded under another thread id, as a fork shows it, never records a second decision", async () => {
  const { pr, head, question } = await gated();
  const parent: LedgerEvent = { type: "decide", decision: { id: "d-00000001", at: "2026-10-25T11:00:00.000Z", class: "merge", mark: "👤", question, answer: `2026-10-25 "Keep it open"`, scope: { prs: [ref], condition: `${head}: merge card` }, where: { thread: "mcp:parent", message: "message-fork", machine: "box" } } };
  appendFileSync(ledgerPath(pr.home), `${JSON.stringify(parent)}\n`);
  pr.say("Merge", question, "message-fork");
  await expect(recordMerge(pr, "--message", "message-fork")).rejects.toThrow("That answer is already recorded as decision d-00000001");
  pr.say("Merge", question, "message-own");
  expect((await recordMerge(pr, "--message", "message-own")).code).toBe(0);
});

async function cleanSecondRound(pr: Checkout) {
  pr.pullRequestState({ body: graded("non-critical", "high") });
  const head = await pr.commit("feature.txt", "new\n");
  await pr.hedge("review-start", "--scope", "full");
  await finishRound(pr, "1");
  await pr.hedge("review-start", "--scope", "fixes", "--base", head);
  writeFileSync(join(pr.repository, "findings.md"), "No findings.\n");
  await pr.hedge("review-finish", "--round", "2", "--reviewer", "gpt-6.1-sol", "findings.md");
  return ["review-start", "--scope", "fixes", "--base", head];
}

const roundQuestion = "Round 2 found no bug in production code that the PR introduced.\nRun one more review round? example/product#42";

// PostHog/hedge#839: In mode auto and mode full, a typed yes to a round question must not get around the rule that an
// agent never asks the round card. Review of PR 4, 6: nor may a request typed in full right after a round question.
for (const mode of ["auto", "full"] as const) {
  test(`in mode ${mode}, no typed reply after a round question starts a round, however it is worded, and a request typed on its own does`, async () => {
    const pr = await checkout();
    inMode(pr, mode);
    const third = await cleanSecondRound(pr);
    const override = (words: string) => pr.hedge(...third, "--override", `2026-10-25 "${words}"`, "--thread", "thread-1");
    const asked = [roundQuestion, "Run one more review round? example/product#42: Round 2 is clean.", `Run one more review round? ${ref}\nOr shall I stop?`, "Round 2 is clean. Run one more  review round, or stop?"];
    for (const [index, words] of ["yes", "Run one more round", "run one more round for example/product#42", "please run another round for example/product#42"].entries()) {
      pr.say(words, asked[index]!);
      await expect(override(words)).rejects.toThrow("where you never ask the round question: their reply does not count, however it is worded");
    }
    pr.say("run one more round for example/product#42", `…${"x".repeat(4000)}`);
    await expect(override("run one more round for example/product#42")).rejects.toThrow("however it is worded");
    expect(existsSync(join(pr.pullRequest, "reviews/3"))).toBe(false);
    pr.say("run one more round for #43", "Round 2 is clean.");
    await expect(override("run one more round for #43")).rejects.toThrow("It counts only as a request for the round");
    pr.say("Run one more round for example/product#42.", "Round 2 is clean.");
    expect((await override("Run one more round for example/product#42.")).code).toBe(0);
    expect(existsSync(join(pr.pullRequest, "reviews/3"))).toBe(true);
    expect(ledgerDecisions(pr).at(-1)).toMatchObject({ class: "review", mark: "👤", question: "Run one more review round? example/product#42", answer: `2026-10-25 "Run one more round"` });
  });
}

test("in mode supervised, a typed yes right after the round question starts one round", async () => {
  const pr = await checkout();
  inMode(pr, "supervised");
  const third = await cleanSecondRound(pr);
  const override = (words: string) => pr.hedge(...third, "--override", `2026-10-25 "${words}"`, "--thread", "thread-1");
  const alone = "Run one more review round? example/product#42";
  pr.say("no", alone);
  await expect(override("no")).rejects.toThrow(`The user typed "no", not "Run one more round"`);
  for (const asked of [`${alone}: Round 2 is clean.`, roundQuestion, `${alone} [^n]`]) {
    pr.say("yes", asked);
    await expect(override("yes")).rejects.toThrow("It counts only as a request for the round");
  }
  pr.say("yes", alone);
  expect((await override("yes")).code).toBe(0);
  expect(existsSync(join(pr.pullRequest, "reviews/3"))).toBe(true);
  expect(ledgerDecisions(pr).at(-1)).toMatchObject({ question: "Run one more review round? example/product#42", answer: `2026-10-25 "Run one more round"` });
});

// Review of PR 4, 7: the mode came from the thread running the command, not the thread that heard the reply.
test("a typed round reply heard in a thread in mode auto does not count, though the command runs in a supervised thread", async () => {
  const pr = await checkout();
  inMode(pr, "auto");
  pr.env.T3CODE_THREAD_ID = "thread-2";
  const listed = pr.t3.threads;
  pr.t3.threads = async () => [...await listed(), { id: "thread-2", title: "thread-2", projectId: "product", status: "idle" }];
  const third = await cleanSecondRound(pr);
  pr.say("yes", roundQuestion);
  await expect(pr.hedge(...third, "--override", `2026-10-25 "yes"`, "--thread", "thread-1")).rejects.toThrow("runs example/product in mode auto, where you never ask the round question");
  expect(existsSync(join(pr.pullRequest, "reviews/3"))).toBe(false);
});

test("a round request may say please or another round; the PR by number alone counts only in a message that started a turn after the last finished round", async () => {
  const pr = await checkout();
  inMode(pr, "full");
  const third = await cleanSecondRound(pr);
  const override = (words: string) => pr.hedge(...third, "--override", `2026-10-25 "${words}"`, "--thread", "thread-1");
  pr.say("run one more round for #42", "Round 2 is clean.");
  await expect(override("run one more round for #42")).rejects.toThrow("counts only in a message that started a turn after the PR's last finished round");
  pr.clock.now = new Date(Date.now() + 60_000);
  pr.say("run one more round for #42", "Round 2 is clean.", "message-steered", "steer");
  await expect(override("run one more round for #42")).rejects.toThrow("counts only in a message that started a turn after the PR's last finished round");
  pr.say("Please run another round for #42!", "Round 2 is clean.", "message-bare", null);
  await expect(override("Please run another round for #42!")).rejects.toThrow("counts only when the user typed it in this machine's thread");
  pr.say("Please run another round for #42!", "Round 2 is clean.");
  expect((await override("Please run another round for #42!")).code).toBe(0);
  expect(ledgerDecisions(pr).at(-1)).toMatchObject({ question: "Run one more review round? example/product#42", answer: expect.stringContaining(`"Run one more round"`) });
});

test("a full round request counts when steered in, but not from another machine, another thread or with an attachment", async () => {
  const pr = await checkout();
  inMode(pr, "auto");
  const third = await cleanSecondRound(pr);
  const override = (words: string) => pr.hedge(...third, "--override", `2026-10-25 "${words}"`, "--thread", "thread-1");
  pr.say("run another review round on https://github.com/example/product/pull/42", "Working.", "message-elsewhere", null);
  await expect(override("run another review round on https://github.com/example/product/pull/42")).rejects.toThrow("counts only when the user typed it in this machine's thread");
  pr.say("run another review round on https://github.com/example/product/pull/42", "Working.", "message-steered", "steer");
  expect((await override("run another review round on https://github.com/example/product/pull/42")).code).toBe(0);
});
