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
  pr.say("yes", `CI is green.\n${question}`, "message-yes");
  await expect(recordMerge(pr, "--message", "message-yes")).rejects.toThrow(`The user typed "yes", not "Merge" or "Keep it open"`);
  pr.say("Merge.", `CI is green.\n${question}`, "message-merge");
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
  await expect(recordMerge(pr, "--message", "message-same-line")).rejects.toThrow("comes right after no question of Hedge's");
  pr.say("Merge", `${question}\nOr keep it open.`, "message-after");
  await expect(recordMerge(pr, "--message", "message-after")).rejects.toThrow("comes right after no question of Hedge's");
  pr.say("Merge", `CI is green: https://example.test/run/1.\n${question}`, "message-clean");
  expect((await recordMerge(pr, "--message", "message-clean")).code).toBe(0);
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

test("a typed yes accepts a gap only right after the line Accept the <kind> gap? <PR>, with the reason above it", async () => {
  const pr = await checkout();
  await pr.commit("feature.txt", "new\n");
  await reviewHead(pr);
  await pr.hedge("require", "--kinds", "prod-shape");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "No sandbox");
  const accept = (...extra: string[]) => pr.decide("record", "--mark", "👤", "--class", "proof-gap", "--kind", "prod-shape", "--pr", ref, ...extra);
  pr.say("yes", "Accept the prod-shape gap? example/product#42: No sandbox", "message-card-form");
  await expect(accept("--message", "message-card-form")).rejects.toThrow("A typed reply accepts a gap only right after your message whose last line is \"Accept the prod-shape gap? <owner/repo>#<n>\"");
  pr.say("yes", "No sandbox.\nAccept the live-run gap? example/product#42", "message-other-kind");
  await expect(accept("--message", "message-other-kind")).rejects.toThrow("does not name the prod-shape gap");
  pr.say("no", "No sandbox.\nAccept the prod-shape gap? example/product#42", "message-no");
  await expect(accept("--message", "message-no")).rejects.toThrow(`The user typed "no", which does not accept the gap`);
  await expect(accept("--keep-owed", "--message", "message-no")).rejects.toThrow("is a message the user typed. Only their answer to your question tool counts here");
  expect((await pr.hedge("gate")).code).toBe(3);
  later(pr);
  pr.say("Yes.", "No sandbox.\nAccept the prod-shape gap? example/product#42", "message-yes");
  expect((await accept()).code).toBe(0);
  expect(ledgerDecisions(pr).at(-1)).toMatchObject({ question: "Accept the prod-shape gap? example/product#42", answer: `2026-10-25 "Accept the gap"`, effect: "accept", where: { message: "message-yes" } });
  expect((await pr.hedge("gate")).code).toBe(0);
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
// agent never asks the round card.
for (const mode of ["auto", "full"] as const) {
  test(`in mode ${mode}, a typed yes to a round question never starts a round, and a typed request that names the round and the PR in full does`, async () => {
    const pr = await checkout();
    inMode(pr, mode);
    const third = await cleanSecondRound(pr);
    const override = (words: string) => pr.hedge(...third, "--override", `2026-10-25 "${words}"`, "--thread", "thread-1");
    for (const words of ["yes", "Run one more round", "run one more round for example/product#42"]) {
      pr.say(words, roundQuestion);
      await expect(override(words)).rejects.toThrow(`where you never ask the round question: their reply does not count`);
    }
    expect(existsSync(join(pr.pullRequest, "reviews/3"))).toBe(false);
    pr.say("run one more round for #43", "Round 2 is clean.");
    await expect(override("run one more round for #43")).rejects.toThrow("It counts only as a request that names the action and the PR in full");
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
  pr.say("no", roundQuestion);
  await expect(override("no")).rejects.toThrow(`The user typed "no", not "Run one more round"`);
  pr.say("yes", `${roundQuestion}: Round 2 is clean.`);
  await expect(override("yes")).rejects.toThrow("It counts only as a request that names the action and the PR in full");
  pr.say("yes", roundQuestion);
  expect((await override("yes")).code).toBe(0);
  expect(existsSync(join(pr.pullRequest, "reviews/3"))).toBe(true);
  expect(ledgerDecisions(pr).at(-1)).toMatchObject({ question: "Run one more review round? example/product#42", answer: `2026-10-25 "Run one more round"` });
});
