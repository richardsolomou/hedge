import { afterEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { mergeCardGate, mergeGate } from "../../guards/hooks/merge-gate.ts";
import { ledgerPath, type LedgerEvent } from "./decision-ledger.ts";
import { isRoundCardFor, mergeCardIn } from "./pr-card.ts";
import { checkout, cleanFixtures, graded, hubAt, inMode, reviewHead, type Checkout } from "./proof-testing.ts";
import { levelCardChoice } from "./review-level.ts";

afterEach(cleanFixtures);

const ref = "example/product#42";
const link = "[example/product#42](https://github.com/example/product/pull/42)";

async function reviewed(kinds?: string) {
  const pr = await checkout();
  pr.pullRequestState({ body: graded("non-critical", "medium") });
  await pr.commit("feature.txt", "new\n");
  await reviewHead(pr);
  await pr.hedge("require", ...kinds ? ["--kinds", kinds] : ["--none", "--reason", "docs only"]);
  return { pr, head: await pr.git("rev-parse", "HEAD") };
}

async function gated() {
  const at = await reviewed();
  expect((await at.pr.hedge("gate")).code).toBe(0);
  return at;
}

function hooks(pr: Checkout, head: string, multiSelect = false) {
  const where = {
    home: pr.home, env: { HEDGE_SETTINGS: pr.env.HEDGE_SETTINGS!, T3CODE_THREAD_ID: "thread-1" }, threads: () => pr.t3.threads(),
    github: { pull: async () => ({ head, base: "main", defaultBranch: "main", open: true }), pullFor: async () => undefined },
    intent: { readText: () => undefined, checkoutRepo: () => "example/product", aliases: () => ({}) },
  };
  const asks = async (...questions: string[]) => (await mergeCardGate({ tool_name: "AskUserQuestion", tool_input: { questions: questions.map((question) => ({ question, header: "Merge", options: [{ label: "Merge" }, { label: "Keep it open" }], multiSelect })) } }, where))?.hookSpecificOutput.permissionDecisionReason;
  const refusal = async () => (await mergeGate({ tool_name: "Bash", tool_input: { command: `gh pr merge 42 --repo example/product --merge --match-head-commit ${head}` }, cwd: "/" }, where))?.hookSpecificOutput.permissionDecisionReason;
  return { asks, refusal, merges: async () => await refusal() === undefined };
}

const recordMerge = (pr: Checkout, ...extra: string[]) => pr.decide("record", "--mark", "👤", "--class", "merge", "--pr", ref, ...extra);

test("a merge card that names the PR as a bare owner/repo#n, answered Merge and recorded without --condition, lets the merge through (2026-12-17)", async () => {
  const { pr, head } = await gated();
  const { asks, refusal, merges } = hooks(pr, head);
  const bare = `Merge ${ref} at ${head}?`;
  expect(await asks(bare)).toBeUndefined();
  pr.choose("Merge", bare);
  expect(await refusal()).toContain(`already answered the merge card for ${ref} at ${head} in this thread, record that answer with`);
  const recorded = await recordMerge(pr);
  expect(recorded.output).toContain(`This is the user's merge word for ${ref} at ${head.slice(0, 12)}`);
  expect(await merges()).toBe(true);
});

test("a Merge an older engine recorded without the merge-card condition cannot authorize a merge", async () => {
  const { pr, head } = await gated();
  const legacy = (id: string, question: string, message: string): LedgerEvent => ({ type: "decide", decision: { id, at: "2026-10-25T12:00:00.000Z", class: "merge", mark: "👤", question, answer: `2026-10-25 "Merge"`, scope: { prs: [ref] }, where: { thread: "thread-1", message, machine: "box" } } });
  appendFileSync(ledgerPath(pr.home), `${JSON.stringify(legacy("d-37c68807", `Merge ${ref} at ${"c".repeat(40)}?`, "request-9:0"))}\n`);
  expect(await hooks(pr, head).merges()).toBe(false);
  appendFileSync(ledgerPath(pr.home), `${JSON.stringify(legacy("d-37c68808", `Merge ${ref} at ${head}?`, "request-10:0"))}\n`);
  expect(await hooks(pr, head).merges()).toBe(false);
});

test("the merge card counts with the PR as a Markdown link or its URL, and a card with more in its question is refused before the user sees it", async () => {
  const { pr, head } = await gated();
  const { asks, merges } = hooks(pr, head);
  const url = `Merge https://github.com/example/product/pull/42 at ${head}`;
  expect(await asks(`Merge ${link} at ${head}?`)).toBeUndefined();
  expect(await asks(url)).toBeUndefined();
  expect(await asks(`Merge ${link} at ${head}? CI is green and the review is done.`)).toContain(`its question is not the merge question for ${ref} at its head ${head}`);
  expect(await asks(`Merge ${ref} at ${head}? But only if CI stays green.`)).toContain("is not the merge question");
  expect(await asks(`Merge ${ref} at https://github.com/example/product/commit/${head}?`)).toContain("is not the merge question");
  expect(await asks(`Merge ${ref} at ${"c".repeat(40)}?`)).toContain("is not the merge question");
  expect(await asks(`Merge ${ref} and example/product#43 at ${head}?`)).toContain("names more than one PR");
  pr.choose("Merge (Recommended)", url);
  await recordMerge(pr, "--condition", `${head}: merge card`);
  expect(await merges()).toBe(true);
});

test("a typed yes never counts as the merge word, and a typed Merge counts only right after the merge question", async () => {
  const { pr, head } = await gated();
  const question = `Merge ${link} at ${head}?`;
  pr.say("Merge", `${question}\nCI is green.`);
  await expect(recordMerge(pr, "--words", `2026-10-25 "Merge"`)).rejects.toThrow("comes right after no question of Hedge's");
  pr.say("yes", question);
  await expect(recordMerge(pr, "--words", `2026-10-25 "yes"`)).rejects.toThrow(`The user typed "yes", not "Merge" or "Keep it open"`);
  expect(await hooks(pr, head).merges()).toBe(false);
  pr.say("Merge", question);
  await recordMerge(pr, "--words", `2026-10-25 "Merge"`);
  expect(await hooks(pr, head).merges()).toBe(true);
});

test("the level card counts with a Markdown link, not with context in its question, and a typed level only right after the level question", async () => {
  const pr = await checkout();
  inMode(pr, "supervised");
  pr.pullRequestState({ body: graded("non-critical", "low") });
  await pr.commit("feature.ts", "greet\n");
  await pr.hedge("require", "--none", "--reason", "fixture");
  pr.choose("medium", `What review level should ${link} get? It touches the merge gate.`);
  await expect(pr.hedge("level", "set", "medium", "--message", "request-1:0")).rejects.toThrow("not the level card");
  pr.choose("medium", `What review level should ${link} get?`);
  expect((await pr.hedge("level", "set", "medium", "--message", "request-2:0")).output).toContain("Review level: medium (set by 👤");
  pr.say("high", `Which review level does ${link} get? It touches the merge gate.`, "message-2");
  await expect(pr.hedge("level", "set", "high", "--message", "message-2")).rejects.toThrow("not the level card");
  pr.say("high", `It touches the merge gate.\nWhich review level does ${ref} get?`, "message-3");
  await expect(pr.hedge("level", "set", "high", "--message", "message-3")).rejects.toThrow("not the level card");
  pr.say("high", `Which review level does ${link} get?`, "message-4");
  await expect(pr.hedge("level", "set", "high", "--message", "message-4")).rejects.toThrow(`A typed level counts only right after your message that is "Which review level does ${ref} get?" alone`);
  pr.say("High.", `Which review level does ${ref} get?`, "message-5");
  expect((await pr.hedge("level", "set", "high", "--message", "message-5")).output).toContain("Review level: high (set by 👤");
});

function printedCard(output: string) {
  const question = output.match(/^merge question with the gaps \(thread thread-1\): (.+)$/m)?.[1];
  expect(question).toBeDefined();
  return question!;
}

test("when the user's gaps are all that hold the gate, it prints one card whose Merge accepts the gaps at that head and gives the merge word", async () => {
  const { pr, head } = await reviewed("prod-shape");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "No production read access");
  const held = await pr.hedge("gate").catch((error: Error) => ({ code: 1, output: error.message }));
  const card = printedCard(held.output);
  expect(held.output.trimEnd().split("\n").at(-1)).toStartWith("gate: fail (exit 3):");
  expect(held.output).toContain("gaps the card accepts: prod-shape: No production read access");
  expect(card).toStartWith(`Merge ${link} at ${head}? It accepts the prod-shape `);
  pr.clock.now = new Date("2026-10-25T12:05:00Z");
  const { asks, merges, refusal } = hooks(pr, head);
  expect(await asks(card)).toBeUndefined();
  expect(await hooks(pr, head, true).asks(card)).toContain(`Ask exactly the question "${card}"`);
  pr.choose("Merge", card);
  const recorded = await recordMerge(pr);
  expect(recorded.output).toContain("names the prod-shape gap");
  expect((await pr.hedge("gate")).code).toBe(0);
  expect(await refusal()).toBeUndefined();
  expect(await merges()).toBe(true);
});

test("the card with the gaps accepts no gap on Keep it open, none recorded after the answer, and none at another head", async () => {
  const { pr, head } = await reviewed("prod-shape");
  const gate = async () => (await pr.hedge("gate").catch((error: Error) => ({ code: 1, output: error.message }))).code;
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "No production read access");
  const earlier = printedCard(await gateOutput(pr));
  pr.choose("Merge", earlier);
  await recordMerge(pr);
  pr.clock.now = new Date("2026-10-25T12:05:00Z");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "No production read access");
  const card = printedCard(await gateOutput(pr));
  expect(card).not.toBe(earlier);
  const other = "c".repeat(40);
  pr.choose("Merge", card.replace(head, other));
  await recordMerge(pr, "--condition", `${other}: merge card`);
  expect(await gate()).not.toBe(0);
  pr.choose("Keep it open", card);
  await recordMerge(pr);
  expect(await gate()).not.toBe(0);
  pr.clock.now = new Date("2026-10-25T12:06:00Z");
  pr.choose("Merge", card);
  await recordMerge(pr);
  expect(await gate()).toBe(0);
});

test("two combined cards at one head each keep the gaps they accepted", async () => {
  const { pr } = await reviewed("live-run,prod-shape");
  await pr.hedge("gap", "--kind", "live-run", "--reason", "No sandbox");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "No production read access");
  const first = printedCard(await gateOutput(pr));
  pr.clock.now = new Date("2026-10-25T12:01:00Z");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "New reason");
  pr.choose("Merge", first);
  await recordMerge(pr);
  const second = printedCard(await gateOutput(pr));
  expect(second).toContain("prod-shape");
  expect(second).not.toContain("live-run");
  pr.choose("Merge", second);
  await recordMerge(pr);
  expect((await pr.hedge("gate")).code).toBe(0);
});

const gateOutput = async (pr: Checkout) => (await pr.hedge("gate").catch((error: Error) => ({ code: 1, output: error.message }))).output;

test("the gate withholds the combined card until it can share the gap records", async () => {
  const { pr } = await reviewed("prod-shape");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "No production sample");
  const hub = hubAt(pr, "refuses pushes");
  const gate = await pr.hedge("gate");
  expect(gate.output).toContain("may not have taken the failure");
  expect(gate.output).not.toContain("merge question with the gaps");
  hub.state.hub = "up";
  expect(await gateOutput(pr)).toContain("merge question with the gaps");
});

test("a changed reason while the card is open needs a new answer", async () => {
  const { pr } = await reviewed("prod-shape");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "No production sample");
  const first = await pr.hedge("gate");
  expect(first.output).toContain("No production sample");
  const question = printedCard(first.output);
  pr.clock.now = new Date("2026-10-25T12:04:00Z");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "Sample is missing recent records");
  pr.clock.now = new Date("2026-10-25T12:05:00Z");
  pr.choose("Merge", question);
  await recordMerge(pr);
  const updated = await pr.hedge("gate");
  expect(updated.output).toContain("Sample is missing recent records");
  expect(updated.code).toBe(3);
  const replacement = printedCard(updated.output);
  expect(replacement).not.toBe(question);
  pr.choose("Merge", replacement);
  await recordMerge(pr);
  expect((await pr.hedge("gate")).code).toBe(0);
});

test("the help of hedge decision, review and gate says when a typed message counts, and names the card with the gaps", async () => {
  const pr = await checkout();
  const help = async (run: Promise<{ output: string }>) => (await run).output.replace(/\s+/g, " ");
  const decision = await help(pr.decide("--help"));
  expect(decision).toContain("A message the user typed in the T3 app counts only for a merge card, an accepted proof gap, a review round (hedge proof review --help) and a review level, and only when it starts a turn right after your message that is Hedge's question alone: one line, word for word as Hedge printed it, without raw HTML or a footnote. Send any context first, with send_to_user or an earlier message");
  expect(decision).toContain(`"Accept the gap" or "yes" for the question hedge proof gap printed, "Accept the <kind> gap? <owner/repo>#<n>: <reason>", word for word with the gap's current reason`);
  expect(decision).toContain("(#n, repo#n, owner/repo#n, a Markdown link or its URL)");
  expect(decision).toContain("records --condition '<full head sha>: merge card' itself when you leave it out");
  expect(decision).toContain(`When hedge proof gate prints "merge question with the gaps", its card ends with "It accepts the <kind> (<record>) gap."`);
  expect(await help(pr.hedge("review", "--help"))).toContain(`only in a message that started a turn after the PR's last finished round, and only for the repository of this checkout. In mode supervised only, "yes" or "run one more round" typed right after your message`);
  const gate = await help(pr.hedge("gate", "--help"));
  expect(gate).toContain(`"merge question with the gaps (thread <id>): Merge <PR> at <head>? It accepts the <kind> (<record>) gap."`);
  expect(gate).toContain(`"merge question (thread <id>): ...", is a question the merge-card hook takes for its card`);
  expect(gate).toContain("or your own 🤖 decision in mode auto or full. A refusal never accepts it, and a typed message only as hedge decision --help says.");
});

test("the recorder refuses a card with the gaps that names a kind twice or a kind Hedge does not know", async () => {
  const { pr, head } = await gated();
  pr.choose("Merge", `Merge ${link} at ${head}? It accepts the prod-shape (0000000000000001) and prod-shape (0000000000000002) gaps.`);
  await expect(recordMerge(pr)).rejects.toThrow("is not the merge card");
  pr.choose("Merge", `Merge ${link} at ${head}? It accepts the shape (0000000000000001) gap.`);
  await expect(recordMerge(pr)).rejects.toThrow("Unknown gap kind shape");
});

test("with two open gaps the card names both and leaves out a gap the user accepted; Keep it open accepts none; only mode supervised prints it", async () => {
  const { pr, head } = await reviewed("live-run,prod-shape,ui-walk");
  for (const [kind, why] of [["live-run", "No sandbox"], ["prod-shape", "No production read access"], ["ui-walk", "No browser"]] as const) await pr.hedge("gap", "--kind", kind, "--reason", why);
  pr.chooseGap("ui-walk", "No browser");
  await pr.decide("record", "--mark", "👤", "--class", "proof-gap", "--kind", "ui-walk", "--pr", ref);
  const held = await gateOutput(pr);
  const card = printedCard(held);
  expect(card).toStartWith(`Merge ${link} at ${head}? It accepts the live-run `);
  expect(card).toContain(" and prod-shape ");
  expect(card).not.toContain("ui-walk");
  expect(held).toContain(`with the options "Merge" and "Keep it open", and record the answer`);
  expect(held).toContain(`"Merge" accepts the gaps at ${head.slice(0, 12)} and is the merge word for it`);
  pr.clock.now = new Date("2026-10-25T12:05:00Z");
  pr.choose("Keep it open", card);
  expect((await recordMerge(pr)).output).not.toContain("This answer names");
  inMode(pr, "auto");
  expect(await gateOutput(pr)).not.toContain("merge question with the gaps");
});

test("a gate that waits on more than the user's gaps prints no card with the gaps", async () => {
  const { pr } = await reviewed("prod-shape");
  await pr.commit("feature.txt", "newer\n");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "No production read access");
  const held = await gateOutput(pr);
  expect(held).toContain("prod-shape");
  expect(held).not.toContain("merge question with the gaps");
});

test("a voided Merge on the card with the gaps, or an agent's Merge on it, accepts no gap", async () => {
  const { pr, head } = await reviewed("prod-shape");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "No production read access");
  const card = printedCard(await gateOutput(pr));
  pr.clock.now = new Date("2026-10-25T12:05:00Z");
  const agents: LedgerEvent = { type: "decide", decision: { id: "d-4e5f6a7b", at: "2026-10-25T12:05:00.000Z", class: "merge", mark: "🤖", question: card, answer: "Merge", rejected: "Keep it open", reason: "the gaps are small", scope: { prs: [ref], condition: `${head}: merge card` }, where: { thread: "thread-1", machine: "box" } } };
  appendFileSync(ledgerPath(pr.home), `${JSON.stringify(agents)}\n`);
  expect((await pr.hedge("gate").catch((error: Error) => ({ code: 1, output: error.message }))).code).not.toBe(0);
  pr.choose("Merge", card);
  const id = /\[(d-[0-9a-f]+)\]/.exec((await recordMerge(pr)).output)?.[1];
  expect((await pr.hedge("gate")).code).toBe(0);
  await pr.decide("void", id!, "--reason", "asked before the last push");
  expect((await pr.hedge("gate").catch((error: Error) => ({ code: 1, output: error.message }))).code).not.toBe(0);
});

test("a card for a PR number below 1, a repository path that climbs, or with a character outside printable ASCII is no card", () => {
  const head = "a".repeat(40);
  const product = { repository: "example/product", pr: 42 };
  expect(mergeCardIn(`Merge example/product#42 at ${head}?`, product)?.head).toBe(head);
  expect(mergeCardIn(`Merge example/product#0 at ${head}?`, { ...product, pr: 0 })).toBeUndefined();
  expect(mergeCardIn(`Merge ../product#42 at ${head}?`, { ...product, repository: "../product" })).toBeUndefined();
  expect(mergeCardIn(`Merge\u00a0example/product#42 at ${head}?`, product)).toBeUndefined();
});

test("a round card whose reason names another PR, even one whose name ends like this one, is no card for this PR, and the level refusal names the forms a PR may take", () => {
  const product = { repository: "example/product", pr: 42 };
  expect(isRoundCardFor("Run one more review round? example/product#42: the fixes need a read.", product)).toBe(true);
  expect(isRoundCardFor("Run one more review round? example/product#42: see my-example/product#42 too.", product)).toBe(false);
  expect(() => levelCardChoice("Which color?", "medium", product)).toThrow("with the PR as owner/repo#n, a Markdown link or its URL");
});

test("the card with the gaps names the agent's gaps the merge hook still holds, so the hook takes it and its Merge lifts them", async () => {
  const { pr, head } = await reviewed("live-run,prod-shape");
  await pr.hedge("gap", "--kind", "live-run", "--reason", "No sandbox");
  const gapId = "d-0a1b2c3d";
  const gap: LedgerEvent = { type: "decide", decision: { id: gapId, at: "2026-10-25T11:00:00.000Z", class: "proof-gap", mark: "🤖", question: "Accept the live-run gap?", answer: "no sandbox", effect: "accept", scope: { prs: [ref], kinds: ["live-run"] }, where: { thread: "thread-1", message: "m-gap", machine: "box" } } };
  appendFileSync(ledgerPath(pr.home), `${JSON.stringify(gap)}\n`);
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "No production read access");
  const card = printedCard(await gateOutput(pr));
  expect(card).toStartWith(`Merge ${link} at ${head}? An agent accepted ${gapId} for live-run. It accepts the prod-shape `);
  pr.clock.now = new Date("2026-10-25T12:05:00Z");
  const { asks, merges } = hooks(pr, head);
  expect(await asks(card)).toBeUndefined();
  pr.choose("Merge", card);
  await recordMerge(pr);
  expect((await pr.hedge("gate")).code).toBe(0);
  expect(await merges()).toBe(true);
});

test("after the agent's gap that a pass counted is voided, the card with the gaps names it no more, as the merge hook reads the ledger", async () => {
  const { pr, head } = await reviewed("live-run");
  await pr.hedge("gap", "--kind", "live-run", "--reason", "No sandbox");
  const gapId = "d-0a1b2c3d";
  const gap: LedgerEvent = { type: "decide", decision: { id: gapId, at: "2026-10-25T11:00:00.000Z", class: "proof-gap", mark: "🤖", question: "Accept the live-run gap?", answer: "no sandbox", effect: "accept", scope: { prs: [ref], kinds: ["live-run"] }, where: { thread: "thread-1", message: "m-gap", machine: "box" } } };
  appendFileSync(ledgerPath(pr.home), `${JSON.stringify(gap)}\n`);
  expect((await pr.hedge("gate")).code).toBe(0);
  await pr.decide("void", gapId, "--reason", "the agent had no grant");
  const card = printedCard(await gateOutput(pr));
  expect(card).toStartWith(`Merge ${link} at ${head}? It accepts the live-run `);
  expect(await hooks(pr, head).asks(card)).toBeUndefined();
});

test("the merge hook refuses a card with the gaps when more than those gaps holds the gate, and takes it once only they do", async () => {
  const { pr, head } = await reviewed("live-run,prod-shape");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "No production read access");
  const { asks } = hooks(pr, head);
  expect(await gateOutput(pr)).not.toContain("merge question with the gaps");
  await pr.hedge("save", "--kind", "live-run", "feature.txt");
  const card = printedCard(await gateOutput(pr));
  expect(await asks(card)).toBeUndefined();
  expect(await asks(card.replace("prod-shape", "live-run"))).toContain("latest gate does not confirm");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "New reason");
  const replacement = printedCard(await gateOutput(pr));
  expect(await asks(card)).toContain("latest gate does not confirm");
  expect(await asks(replacement)).toBeUndefined();
  expect(await asks(replacement.replace(/ \([a-f0-9]{16}\)/, ""))).toContain("copy the full question");
  pr.ci([{ name: "test", bucket: "fail" }]);
  expect(await gateOutput(pr)).not.toContain("merge question with the gaps");
  expect(await asks(replacement)).toContain("latest gate does not confirm");
});

test("after a gate pass the merge hook refuses a card that accepts any gap, a gap Hedge does not know too", async () => {
  const { pr, head } = await gated();
  const { asks } = hooks(pr, head);
  expect(await asks(`Merge ${link} at ${head}? It accepts the shape (0000000000000001) gap.`)).toContain("accepts gaps");
  expect(await asks(`Merge ${link} at ${head}? It accepts the live-run (0000000000000001) gap.`)).toContain("accepts gaps");
  expect(await asks(`Merge ${link} at ${head}?`)).toBeUndefined();
});

test("a landed gate prints no card with the gaps for a merged PR whose post-deploy-watch gap is open", async () => {
  const pr = await checkout();
  await pr.commit("feature.txt", "greet new members\n");
  pr.pullRequestState({ body: graded("non-critical", "medium"), merged: true });
  await reviewHead(pr);
  await pr.hedge("require", "--kinds", "post-deploy-watch");
  await pr.hedge("gap", "--kind", "post-deploy-watch", "--reason", "No production read access");
  const landed = (await pr.hedge("gate", "--landed").catch((error: Error) => ({ code: 1, output: error.message }))).output;
  expect(landed).toContain("post-deploy-watch");
  expect(landed).not.toContain("merge question with the gaps");
});

test("a later Keep it open withdraws the gaps of an earlier Merge on the card with the gaps, whichever the agent records first", async () => {
  const { pr, head } = await reviewed("prod-shape");
  await pr.hedge("gap", "--kind", "prod-shape", "--reason", "No production read access");
  const card = printedCard(await gateOutput(pr));
  pr.clock.now = new Date("2026-10-25T12:05:00Z");
  pr.choose("Merge", card);
  pr.clock.now = new Date("2026-10-25T12:06:00Z");
  pr.choose("Keep it open", card);
  const hold = /\[(d-[0-9a-f]+)\]/.exec((await recordMerge(pr)).output)?.[1];
  await recordMerge(pr, "--message", "request-1:0");
  expect((await pr.hedge("gate").catch((error: Error) => ({ code: 1, output: error.message }))).code).not.toBe(0);
  const voided: LedgerEvent = { type: "void", id: hold!, at: "2026-10-25T12:07:00Z", reason: "older engine" };
  appendFileSync(ledgerPath(pr.home), `${JSON.stringify(voided)}\n`);
  expect(printedCard(await gateOutput(pr))).toBe(card);
});
